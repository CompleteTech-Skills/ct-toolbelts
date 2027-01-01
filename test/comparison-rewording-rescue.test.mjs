import assert from "node:assert/strict";
import test from "node:test";
import {
  compareRewordingRescue,
  rewordingRescueMarkdown,
} from "../experiments/comparison-rewording-rescue.ts";

function fakeSearch(table, calls) {
  return async (query) => {
    if (calls) calls.push(query);
    const answer = table[query];
    assert.ok(answer !== undefined, `unexpected query: ${query}`);
    return answer;
  };
}

test("measures first successes, rescues, persistent misses, and token costs across both wording orders", async () => {
  const pairs = [
    {
      pairId: "first-hit",
      first: {
        id: "first-hit-same",
        query: "q-hit-1",
        rightIds: ["a"],
        wording: "same",
      },
      second: {
        id: "first-hit-diff",
        query: "q-hit-2",
        rightIds: ["a"],
        wording: "different",
      },
    },
    {
      pairId: "rescue-reverse",
      first: {
        id: "rescue-diff",
        query: "q-res-1",
        rightIds: ["b"],
        wording: "different",
      },
      second: {
        id: "rescue-same",
        query: "q-res-2",
        rightIds: ["b"],
        wording: "same",
      },
    },
    {
      pairId: "miss-both",
      first: {
        id: "miss-same",
        query: "q-miss-1",
        rightIds: ["c"],
        wording: "same",
      },
      second: {
        id: "miss-diff",
        query: "q-miss-2",
        rightIds: ["c"],
        wording: "different",
      },
    },
  ];

  // estimateItemSize uses ceil(codePoints / 4):
  // "1234" -> 1, "12345678" -> 2, "123456789012" -> 3, "1234567890123456" -> 4
  const index = fakeSearch({
    "q-hit-1": { ids: ["a"], text: "1234" }, // 1 token, hit
    "q-hit-2": { ids: ["x"], text: "1234567890123456" }, // 4 tokens, ignored
    "q-res-1": { ids: ["x"], text: "12345678" }, // 2 tokens, miss
    "q-res-2": { ids: ["b"], text: "123456789012" }, // 3 tokens, rescue
    "q-miss-1": { ids: ["x"], text: "1234" }, // 1 token, miss
    "q-miss-2": { ids: ["y"], text: "12345678" }, // 2 tokens, persistent miss
  });
  const plain = fakeSearch({
    "q-hit-1": { ids: ["a"], text: "12345678" }, // 2 tokens, hit
    "q-hit-2": { ids: ["a"], text: "1234567890123456" }, // 4 tokens, ignored
    "q-res-1": { ids: ["b"], text: "1234" }, // 1 token, hit
    "q-res-2": { ids: ["x"], text: "1234567890123456" }, // 4 tokens, ignored
    "q-miss-1": { ids: ["c"], text: "12345678" }, // 2 tokens, hit (plain wins)
    "q-miss-2": { ids: ["x"], text: "123456789012" }, // 3 tokens, ignored
  });

  const report = await compareRewordingRescue(pairs, index, plain);

  assert.equal(report.totals.pairs, 3);
  assert.equal(report.comparison.jobs.length, 6);

  const [firstHit, rescueReverse, missBoth] = report.pairs;
  assert.equal(firstHit.order, "same -> different");
  assert.equal(rescueReverse.order, "different -> same");

  // First hit: second response must not be counted.
  assert.deepEqual(firstHit.index, {
    outcome: "first-success",
    firstHit: true,
    secondHit: false,
    secondCounted: false,
    firstTokens: 1,
    secondTokens: 4,
    extraTokens: 0,
    totalTokens: 1,
  });
  assert.equal(firstHit.plainWon, false);

  // Rescue in reverse wording order: index used second wording, plain did not.
  assert.deepEqual(rescueReverse.index, {
    outcome: "rescue",
    firstHit: false,
    secondHit: true,
    secondCounted: true,
    firstTokens: 2,
    secondTokens: 3,
    extraTokens: 3,
    totalTokens: 5,
  });
  assert.deepEqual(rescueReverse.plain, {
    outcome: "first-success",
    firstHit: true,
    secondHit: false,
    secondCounted: false,
    firstTokens: 1,
    secondTokens: 4,
    extraTokens: 0,
    totalTokens: 1,
  });
  assert.equal(rescueReverse.plainWon, true);
  assert.match(rescueReverse.plainWinReason, /more tokens \(5 > 1\)/);

  // Plain hit, index missed both wordings.
  assert.deepEqual(missBoth.index, {
    outcome: "persistent-miss",
    firstHit: false,
    secondHit: false,
    secondCounted: true,
    firstTokens: 1,
    secondTokens: 2,
    extraTokens: 2,
    totalTokens: 3,
  });
  assert.equal(missBoth.plainWon, true);
  assert.equal(missBoth.plainWinReason, "plain hit, index missed");

  assert.deepEqual(report.totals.index, {
    pairs: 3,
    firstSuccesses: 1,
    rescues: 1,
    persistentMisses: 1,
    finalHits: 2,
    firstTokens: 4,
    extraTokens: 5,
    totalTokens: 9,
  });
  assert.deepEqual(report.totals.plain, {
    pairs: 3,
    firstSuccesses: 3,
    rescues: 0,
    persistentMisses: 0,
    finalHits: 3,
    firstTokens: 5,
    extraTokens: 0,
    totalTokens: 5,
  });
  assert.equal(report.totals.plainWins, 2);

  const md = rewordingRescueMarkdown(report);
  assert.match(md, /\| index \| 3 \| 1 \| 1 \| 1 \| 2 \| 4 \| 5 \| 9 \|/);
  assert.match(md, /\| plain \| 3 \| 3 \| 0 \| 0 \| 3 \| 5 \| 0 \| 5 \|/);
  assert.deepEqual(
    md.split("\n").filter((line) => line.startsWith('| `"miss-both"` |')),
    [
      '| `"miss-both"` | same -> different | index | persistent-miss | yes | 1 | 2 | 3 | yes |',
      '| `"miss-both"` | same -> different | plain | first-success | no | 2 | 0 | 2 | yes |',
    ],
  );
  assert.match(md, /`"rescue-reverse"` \(different -> same\): same hit result/);
  assert.match(
    md,
    /`"miss-both"` \(same -> different\): plain hit, index missed/,
  );
  assert.equal(md, rewordingRescueMarkdown(report));
});

test("Markdown distinguishes pair IDs and lists only the newline ID as a plain win", async () => {
  const ids = [
    "pdf table",
    "pdf\ntable",
    "pdf\\ntable",
    "pdf\r\ntable",
    "pdf  table",
    "pdf|`<>&",
  ];
  const pairs = ids.map((pairId, i) => ({
    pairId,
    first: {
      id: `first-${i}`,
      query: `first-${i}`,
      rightIds: ["a"],
      wording: "same",
    },
    second: {
      id: `second-${i}`,
      query: `second-${i}`,
      rightIds: ["a"],
      wording: "different",
    },
  }));
  const miss = { ids: [], text: "" };
  const report = await compareRewordingRescue(
    pairs,
    async () => miss,
    async (query) =>
      query === pairs[1].first.query ? { ids: ["a"], text: "a" } : miss,
  );

  const lines = rewordingRescueMarkdown(report).split("\n");
  const labels = [
    '`"pdf table"`',
    '`"pdf\\ntable"`',
    '`"pdf\\\\ntable"`',
    '`"pdf\\r\\ntable"`',
    '`"pdf\\u0020\\u0020table"`',
    '`"pdf\\u007c\\u0060\\u003c\\u003e\\u0026"`',
  ];
  assert.deepEqual(
    lines
      .filter((line) => line.includes("| same -> different |"))
      .map((line) => line.split("|")[1].trim()),
    labels.flatMap((label) => [label, label]),
  );
  assert.deepEqual(
    lines.filter((line) => line.startsWith("- ")),
    ['- `"pdf\\ntable"` (same -> different): plain hit, index missed'],
  );
});

test("supports several acceptable IDs regardless of order or duplicates and enforces top-five cutoff", async () => {
  const pairs = [
    {
      pairId: "multi",
      first: {
        id: "multi-1",
        query: "m1",
        rightIds: ["id-b", "id-a", "id-b"],
        wording: "same",
      },
      second: {
        id: "multi-2",
        query: "m2",
        rightIds: ["id-a", "id-b"],
        wording: "different",
      },
    },
  ];

  // Index has id-a at position 6 (miss), then rescues with id-b at position 5.
  // Plain hits id-b at position 2 immediately.
  const index = fakeSearch({
    m1: { ids: ["n1", "n2", "n3", "n4", "n5", "id-a"], text: "1234" },
    m2: { ids: ["n1", "n2", "n3", "n4", "id-b"], text: "12345678" },
  });
  const plain = fakeSearch({
    m1: { ids: ["n1", "id-b"], text: "1234" },
    m2: { ids: ["n1"], text: "12345678" },
  });

  const report = await compareRewordingRescue(pairs, index, plain);
  const [row] = report.pairs;

  assert.equal(row.index.outcome, "rescue");
  assert.equal(row.index.firstHit, false);
  assert.equal(row.index.secondHit, true);
  assert.equal(row.index.extraTokens, 2);
  assert.equal(row.index.totalTokens, 3);

  assert.equal(row.plain.outcome, "first-success");
  assert.equal(row.plain.extraTokens, 0);
  assert.equal(row.plainWon, true);
});

test("rejects mismatched or invalid pairs without calling either search", async (t) => {
  const basePair = (overrides = {}) => ({
    pairId: "p1",
    first: {
      id: "j1",
      query: "q1",
      rightIds: ["a", "b"],
      wording: "same",
    },
    second: {
      id: "j2",
      query: "q2",
      rightIds: ["b", "a"],
      wording: "different",
    },
    ...overrides,
  });

  const cases = [
    ["empty pairs", []],
    ["blank pairId", [basePair({ pairId: "   " })]],
    [
      "repeated pairId",
      [
        basePair(),
        basePair({
          first: {
            id: "j3",
            query: "q3",
            rightIds: ["a", "b"],
            wording: "same",
          },
          second: {
            id: "j4",
            query: "q4",
            rightIds: ["a", "b"],
            wording: "different",
          },
        }),
      ],
    ],
    [
      "same job id inside pair",
      [
        basePair({
          second: {
            id: "j1",
            query: "q2",
            rightIds: ["a", "b"],
            wording: "different",
          },
        }),
      ],
    ],
    [
      "same wording on both jobs",
      [
        basePair({
          second: {
            id: "j2",
            query: "q2",
            rightIds: ["a", "b"],
            wording: "same",
          },
        }),
      ],
    ],
    [
      "differing rightIds",
      [
        basePair({
          second: {
            id: "j2",
            query: "q2",
            rightIds: ["a", "c"],
            wording: "different",
          },
        }),
      ],
    ],
    [
      "empty rightIds",
      [
        basePair({
          first: { id: "j1", query: "q1", rightIds: [], wording: "same" },
        }),
      ],
    ],
  ];

  for (const [name, pairs] of cases) {
    await t.test(name, async () => {
      const indexCalls = [];
      const plainCalls = [];
      await assert.rejects(
        compareRewordingRescue(
          pairs,
          fakeSearch({}, indexCalls),
          fakeSearch({}, plainCalls),
        ),
      );
      assert.deepEqual(indexCalls, []);
      assert.deepEqual(plainCalls, []);
    });
  }
});

test("handles empty answers and repeated results", async () => {
  const pairs = [
    {
      pairId: "empty-then-rescue",
      first: { id: "e1", query: "e1", rightIds: ["r1"], wording: "same" },
      second: { id: "e2", query: "e2", rightIds: ["r1"], wording: "different" },
    },
    {
      pairId: "repeated-miss",
      first: { id: "rm1", query: "rm1", rightIds: ["r2"], wording: "same" },
      second: {
        id: "rm2",
        query: "rm2",
        rightIds: ["r2"],
        wording: "different",
      },
    },
    {
      pairId: "repeated-hit",
      first: {
        id: "rh1",
        query: "rh1",
        rightIds: ["r3"],
        wording: "different",
      },
      second: { id: "rh2", query: "rh2", rightIds: ["r3"], wording: "same" },
    },
  ];

  const repeatedMiss = { ids: ["x", "x", "x"], text: "12345678" };
  const repeatedHit = { ids: ["r3", "r3", "y"], text: "1234" };

  const index = fakeSearch({
    e1: { ids: [], text: "" },
    e2: { ids: ["r1"], text: "1234" },
    rm1: repeatedMiss,
    rm2: repeatedMiss,
    rh1: repeatedHit,
    rh2: repeatedHit,
  });
  const plain = fakeSearch({
    e1: { ids: [], text: "" },
    e2: { ids: [], text: "" },
    rm1: repeatedMiss,
    rm2: repeatedMiss,
    rh1: repeatedHit,
    rh2: repeatedHit,
  });

  const report = await compareRewordingRescue(pairs, index, plain);
  const [emptyThenRescue, repeatedMissPair, repeatedHitPair] = report.pairs;

  assert.deepEqual(emptyThenRescue.index, {
    outcome: "rescue",
    firstHit: false,
    secondHit: true,
    secondCounted: true,
    firstTokens: 0,
    secondTokens: 1,
    extraTokens: 1,
    totalTokens: 1,
  });
  assert.deepEqual(emptyThenRescue.plain, {
    outcome: "persistent-miss",
    firstHit: false,
    secondHit: false,
    secondCounted: true,
    firstTokens: 0,
    secondTokens: 0,
    extraTokens: 0,
    totalTokens: 0,
  });
  assert.equal(emptyThenRescue.plainWon, false);

  assert.deepEqual(repeatedMissPair.index, {
    outcome: "persistent-miss",
    firstHit: false,
    secondHit: false,
    secondCounted: true,
    firstTokens: 2,
    secondTokens: 2,
    extraTokens: 2,
    totalTokens: 4,
  });

  assert.deepEqual(repeatedHitPair.index, {
    outcome: "first-success",
    firstHit: true,
    secondHit: true,
    secondCounted: false,
    firstTokens: 1,
    secondTokens: 1,
    extraTokens: 0,
    totalTokens: 1,
  });

  assert.equal(report.totals.plainWins, 0);
  const md = rewordingRescueMarkdown(report);
  assert.match(md, /## Where plain search wins\n\nNone\n$/);
});
