import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateKnownRetainedCountBounds } from "../packages/core/src/score-known-retained-count.ts";

function compareIndexes(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function enumerateBounds(input) {
  const active = input.eligibleItemIndexes.filter((index) => {
    const item = input.items[index];
    return !(item.kind === "tool" && item.definitionInContext === false);
  });
  const eligible = new Set(active);
  const scored = [];
  const totalMasks = 1 << active.length;
  for (let mask = 0; mask < totalMasks; mask += 1) {
    const selected = [];
    for (let bit = 0; bit < active.length; bit += 1) {
      if (mask & (1 << bit)) selected.push(active[bit]);
    }
    if (selected.length !== input.retainedCount) continue;
    selected.sort((a, b) => a - b);
    const retained = new Set(selected);
    const score = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        eligible.has(index)
          ? { ...item, inContext: retained.has(index) }
          : item,
      ),
    });
    scored.push({ itemIndexes: selected, score });
  }
  assert.ok(scored.length > 0);

  const byMin = [...scored].sort(
    (a, b) =>
      a.score.tokensUsed - b.score.tokensUsed ||
      compareIndexes(a.itemIndexes, b.itemIndexes),
  );
  const byDescSizeThenDescIndex = (x, y) =>
    input.items[y].tokens - input.items[x].tokens || y - x;
  const byMax = [...scored].sort((a, b) => {
    const diff = b.score.tokensUsed - a.score.tokensUsed;
    if (diff !== 0) return diff;
    const sortedA = [...a.itemIndexes].sort(byDescSizeThenDescIndex);
    const sortedB = [...b.itemIndexes].sort(byDescSizeThenDescIndex);
    for (let i = 0; i < sortedA.length; i += 1) {
      const tie = byDescSizeThenDescIndex(sortedA[i], sortedB[i]);
      if (tie !== 0) return tie;
    }
    return 0;
  });

  return { minimum: byMin[0], maximum: byMax[0] };
}

function buildResidentModes({
  unchangedResidents,
  extraItems = [],
  candidates = [],
  candidateOrder,
  retainedCount,
  freeContext,
}) {
  const splitAt = Math.floor(unchangedResidents.length / 2);
  const sumTokens = (slice) =>
    slice.reduce((total, item) => total + item.tokens, 0);

  const modes = [
    {
      name: "listed",
      listed: unchangedResidents,
      summarized: [],
    },
    {
      name: "summarized",
      listed: [],
      summarized: unchangedResidents,
    },
    {
      name: "split",
      listed: unchangedResidents.slice(0, splitAt),
      summarized: unchangedResidents.slice(splitAt),
    },
  ];

  return modes.map(({ name, listed, summarized }) => {
    const prefix = [...listed, ...extraItems];
    const offset = prefix.length;
    const items = [...prefix, ...candidates];
    const eligibleItemIndexes = candidateOrder.map(
      (relative) => offset + relative,
    );
    const input = {
      items,
      freeContext,
      eligibleItemIndexes,
      retainedCount,
      ...(summarized.length > 0
        ? {
            residentCount: summarized.length,
            residentTokens: sumTokens(summarized),
          }
        : {}),
    };
    return { name, offset, input };
  });
}

function residentTools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    resident: true,
  }));
}

test("matches enumeration for shuffled candidates and equal sizes across listed, summarized, and split residents", async (t) => {
  const cases = [
    {
      name: "shuffled sizes with hidden tool",
      unchangedResidents: residentTools(4, 300),
      extraItems: [],
      candidates: [
        { kind: "skill", tokens: 400, loaded: false },
        { kind: "tool", tokens: 100, loaded: false },
        { kind: "tool", tokens: 50, loaded: false, definitionInContext: false },
        { kind: "skill", tokens: 300, loaded: false },
        { kind: "tool", tokens: 0, loaded: false },
        { kind: "skill", tokens: 200, loaded: false },
      ],
      candidateOrder: [3, 0, 2, 5, 1, 4],
      retainedCount: 2,
      freeContext: 26_000,
      expectedMinRelative: [1, 4],
      expectedMaxRelative: [0, 3],
    },
    {
      name: "all equal sizes",
      unchangedResidents: residentTools(4, 250),
      extraItems: [],
      candidates: [
        { kind: "tool", tokens: 150, loaded: false },
        { kind: "skill", tokens: 150, loaded: false },
        { kind: "tool", tokens: 150, loaded: false },
        { kind: "skill", tokens: 150, loaded: false },
        { kind: "tool", tokens: 150, loaded: false },
      ],
      candidateOrder: [2, 4, 0, 3, 1],
      retainedCount: 2,
      freeContext: 20_000,
      expectedMinRelative: [0, 1],
      expectedMaxRelative: [3, 4],
    },
    {
      name: "ties at both cutoffs",
      unchangedResidents: residentTools(6, 300),
      extraItems: [],
      candidates: [
        { kind: "skill", tokens: 200, loaded: false },
        { kind: "tool", tokens: 100, loaded: false },
        { kind: "tool", tokens: 200, loaded: false },
        { kind: "skill", tokens: 100, loaded: false },
        { kind: "tool", tokens: 300, loaded: false },
        { kind: "skill", tokens: 100, loaded: false },
      ],
      candidateOrder: [4, 1, 5, 2, 0, 3],
      retainedCount: 3,
      freeContext: 26_000,
      expectedMinRelative: [1, 3, 5],
      expectedMaxRelative: [0, 2, 4],
    },
  ];

  for (const scenario of cases) {
    const modes = buildResidentModes(scenario);
    let baselineScores = null;

    for (const { name, offset, input } of modes) {
      await t.test(`${scenario.name} (${name})`, () => {
        const snapshot = structuredClone(input);
        const actual = calculateKnownRetainedCountBounds(input);
        const expected = enumerateBounds(input);

        assert.deepEqual(
          actual.minimum.itemIndexes,
          expected.minimum.itemIndexes,
        );
        assert.deepEqual(
          actual.maximum.itemIndexes,
          expected.maximum.itemIndexes,
        );
        assert.deepEqual(actual.minimum.score, expected.minimum.score);
        assert.deepEqual(actual.maximum.score, expected.maximum.score);

        assert.deepEqual(
          actual.minimum.itemIndexes.map((index) => index - offset),
          scenario.expectedMinRelative,
        );
        assert.deepEqual(
          actual.maximum.itemIndexes.map((index) => index - offset),
          scenario.expectedMaxRelative,
        );

        const scores = {
          minimum: actual.minimum.score,
          maximum: actual.maximum.score,
        };
        if (baselineScores === null) {
          baselineScores = scores;
        } else {
          assert.deepEqual(scores, baselineScores);
        }
        assert.deepEqual(input, snapshot);
      });
    }
  }
});

test("handles expanded resident and cleared text contributing to measured capacity across all modes", async (t) => {
  const unchangedResidents = residentTools(6, 300);
  const extraItems = [
    // Expanded resident: measured at 200, currently uses 900.
    {
      kind: "skill",
      tokens: 900,
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 200,
    },
    // Cleared text: no longer in context (uses 0), still measured at 300.
    {
      kind: "tool",
      tokens: 500,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 300,
    },
  ];
  const candidates = [
    { kind: "tool", tokens: 300, loaded: false },
    { kind: "skill", tokens: 100, loaded: false },
    { kind: "tool", tokens: 100, loaded: false },
    { kind: "skill", tokens: 300, loaded: false },
    { kind: "tool", tokens: 400, loaded: false, definitionInContext: false },
  ];
  const modes = buildResidentModes({
    unchangedResidents,
    extraItems,
    candidates,
    candidateOrder: [4, 2, 0, 3, 1],
    retainedCount: 2,
    freeContext: 26_000,
  });

  let baselineScores = null;
  for (const { name, offset, input } of modes) {
    await t.test(name, () => {
      const snapshot = structuredClone(input);
      const actual = calculateKnownRetainedCountBounds(input);
      const expected = enumerateBounds(input);

      assert.deepEqual(
        actual.minimum.itemIndexes,
        expected.minimum.itemIndexes,
      );
      assert.deepEqual(
        actual.maximum.itemIndexes,
        expected.maximum.itemIndexes,
      );
      assert.deepEqual(actual.minimum.score, expected.minimum.score);
      assert.deepEqual(actual.maximum.score, expected.maximum.score);

      // Capacity = 26,000 free + 1,800 unchanged residents + 200 + 300 = 28,300.
      assert.equal(actual.minimum.score.contextCapacity, 28_300);
      assert.equal(actual.maximum.score.contextCapacity, 28_300);
      // Tokens used before candidates = 1,800 unchanged + 900 expanded + 0 cleared = 2,700.
      assert.equal(actual.minimum.score.tokensUsed, 2_900);
      assert.equal(actual.maximum.score.tokensUsed, 3_300);
      assert.equal(actual.minimum.score.itemCount, 9);
      assert.equal(actual.maximum.score.itemCount, 9);
      assert.deepEqual(
        actual.minimum.itemIndexes.map((index) => index - offset),
        [1, 2],
      );
      assert.deepEqual(
        actual.maximum.itemIndexes.map((index) => index - offset),
        [0, 3],
      );

      const scores = {
        minimum: actual.minimum.score,
        maximum: actual.maximum.score,
      };
      if (baselineScores === null) {
        baselineScores = scores;
      } else {
        assert.deepEqual(scores, baselineScores);
      }
      assert.deepEqual(input, snapshot);
    });
  }
});

test("matches the 20 by 300 example at 26,000 free across listed, summarized, and split residents", async (t) => {
  const expectedBaseline = calculateLoadScore({
    items: residentTools(20, 300),
    freeContext: 26_000,
  });
  assert.equal(expectedBaseline.itemCount, 20);
  assert.equal(expectedBaseline.tokensUsed, 6_000);
  assert.equal(expectedBaseline.contextCapacity, 32_000);
  assert.equal(expectedBaseline.display, "56.9");
  assert.equal(expectedBaseline.level, "slow-down");

  const zeroModes = buildResidentModes({
    unchangedResidents: residentTools(20, 300),
    candidates: [{ kind: "tool", tokens: 500, loaded: false }],
    candidateOrder: [0],
    retainedCount: 0,
    freeContext: 26_000,
  });
  for (const { name, input } of zeroModes) {
    await t.test(`retainedCount 0 (${name})`, () => {
      const actual = calculateKnownRetainedCountBounds(input);
      assert.deepEqual(actual.minimum.itemIndexes, []);
      assert.deepEqual(actual.maximum.itemIndexes, []);
      assert.deepEqual(actual.minimum.score, expectedBaseline);
      assert.deepEqual(actual.maximum.score, expectedBaseline);
    });
  }

  const boundedModes = buildResidentModes({
    unchangedResidents: residentTools(20, 300),
    candidates: [
      { kind: "tool", tokens: 300, loaded: false },
      { kind: "skill", tokens: 100, loaded: false },
      { kind: "tool", tokens: 300, loaded: false },
      { kind: "tool", tokens: 100, loaded: false },
    ],
    candidateOrder: [2, 1, 3, 0],
    retainedCount: 2,
    freeContext: 26_000,
  });
  let baselineScores = null;
  for (const { name, offset, input } of boundedModes) {
    await t.test(`retainedCount 2 (${name})`, () => {
      const actual = calculateKnownRetainedCountBounds(input);
      const expected = enumerateBounds(input);
      assert.deepEqual(
        actual.minimum.itemIndexes,
        expected.minimum.itemIndexes,
      );
      assert.deepEqual(
        actual.maximum.itemIndexes,
        expected.maximum.itemIndexes,
      );
      assert.deepEqual(actual.minimum.score, expected.minimum.score);
      assert.deepEqual(actual.maximum.score, expected.maximum.score);
      assert.equal(actual.minimum.score.contextCapacity, 32_000);
      assert.equal(actual.maximum.score.contextCapacity, 32_000);
      assert.equal(actual.minimum.score.itemCount, 22);
      assert.equal(actual.maximum.score.itemCount, 22);
      assert.deepEqual(
        actual.minimum.itemIndexes.map((index) => index - offset),
        [1, 3],
      );
      assert.deepEqual(
        actual.maximum.itemIndexes.map((index) => index - offset),
        [0, 2],
      );
      const scores = {
        minimum: actual.minimum.score,
        maximum: actual.maximum.score,
      };
      if (baselineScores === null) {
        baselineScores = scores;
      } else {
        assert.deepEqual(scores, baselineScores);
      }
    });
  }
});

test("keeps validation separate from eligibility for hidden tool definitions", () => {
  const hidden = {
    kind: "tool",
    tokens: 1,
    loaded: false,
    definitionInContext: false,
  };
  const visible = { kind: "tool", tokens: 20, loaded: false };

  // Duplicate hidden index is still rejected.
  assert.throws(
    () =>
      calculateKnownRetainedCountBounds({
        items: [hidden, visible],
        totalContext: 1_000,
        eligibleItemIndexes: [0, 0, 1],
        retainedCount: 1,
      }),
    RangeError,
  );

  // Hidden tool with resident or loaded state is still rejected.
  for (const badHidden of [
    { ...hidden, loaded: true },
    { ...hidden, inContext: true },
    { ...hidden, resident: true },
    { ...hidden, residentTokens: 1 },
  ]) {
    assert.throws(
      () =>
        calculateKnownRetainedCountBounds({
          items: [badHidden, visible],
          totalContext: 1_000,
          eligibleItemIndexes: [0, 1],
          retainedCount: 0,
        }),
      RangeError,
    );
  }

  // Hidden tool cannot count toward retainedCount.
  assert.throws(
    () =>
      calculateKnownRetainedCountBounds({
        items: [hidden, visible],
        totalContext: 1_000,
        eligibleItemIndexes: [0, 1],
        retainedCount: 2,
      }),
    RangeError,
  );

  const result = calculateKnownRetainedCountBounds({
    items: [hidden, visible],
    totalContext: 1_000,
    eligibleItemIndexes: [0, 1],
    retainedCount: 1,
  });
  assert.deepEqual(result.minimum.itemIndexes, [1]);
  assert.deepEqual(result.maximum.itemIndexes, [1]);
  assert.equal(hidden.inContext, undefined);
});

test("handles a large sparse inventory matching its summarized equivalent", () => {
  const residentCount = 20_000;
  const residentSize = 5;
  const expandedIndex = 3_000;
  const clearedIndex = 8_000;

  // Build listed inventory with scattered unloaded candidates (including a hidden tool)
  // plus one expanded resident and one cleared-text resident.
  const listedItems = [];
  const listedEligible = [];
  const summarizedItems = [];
  const summarizedEligible = [];
  const candidateByOffset = new Map([
    [0, { kind: "tool", tokens: 300, loaded: false }],
    [500, { kind: "skill", tokens: 100, loaded: false }],
    [1_000, { kind: "tool", tokens: 100, loaded: false }],
    [
      2_500,
      { kind: "tool", tokens: 10, loaded: false, definitionInContext: false },
    ],
    [5_000, { kind: "skill", tokens: 300, loaded: false }],
    [7_500, { kind: "tool", tokens: 200, loaded: false }],
    [10_000, { kind: "skill", tokens: 200, loaded: false }],
    [12_500, { kind: "tool", tokens: 100, loaded: false }],
    [15_000, { kind: "skill", tokens: 300, loaded: false }],
    [17_500, { kind: "tool", tokens: 50, loaded: false }],
    [19_999, { kind: "skill", tokens: 50, loaded: false }],
  ]);

  let unchangedCount = 0;
  for (let i = 0; i < residentCount; i += 1) {
    if (i === expandedIndex) {
      const expanded = {
        kind: "skill",
        tokens: 900,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      };
      listedItems.push(expanded);
      summarizedItems.push(expanded);
    } else if (i === clearedIndex) {
      const cleared = {
        kind: "tool",
        tokens: 500,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 300,
      };
      listedItems.push(cleared);
      summarizedItems.push(cleared);
    } else if (candidateByOffset.has(i)) {
      const candidate = candidateByOffset.get(i);
      listedEligible.push(listedItems.length);
      listedItems.push(candidate);
      summarizedEligible.push(summarizedItems.length);
      summarizedItems.push(candidate);
    } else {
      unchangedCount += 1;
      listedItems.push({
        kind: "tool",
        tokens: residentSize,
        loaded: true,
        resident: true,
      });
    }
  }

  // Shuffle eligible indexes deterministically to exercise sorting and tie rules.
  const listedOrder = [...listedEligible].reverse();
  const summarizedOrder = [...summarizedEligible].reverse();

  const listedBounds = calculateKnownRetainedCountBounds({
    items: listedItems,
    freeContext: 100_000,
    eligibleItemIndexes: listedOrder,
    retainedCount: 3,
  });
  const summarizedBounds = calculateKnownRetainedCountBounds({
    items: summarizedItems,
    freeContext: 100_000,
    residentCount: unchangedCount,
    residentTokens: unchangedCount * residentSize,
    eligibleItemIndexes: summarizedOrder,
    retainedCount: 3,
  });

  // Exact minimum: 50 (17500), 50 (19999), 100 (500) -> 200 tokens.
  // Exact maximum: 300 (0), 300 (5000), 300 (15000) -> 900 tokens.
  assert.deepEqual(listedBounds.minimum.itemIndexes, [500, 17_500, 19_999]);
  assert.deepEqual(listedBounds.maximum.itemIndexes, [0, 5_000, 15_000]);
  assert.deepEqual(listedBounds.minimum.score, summarizedBounds.minimum.score);
  assert.deepEqual(listedBounds.maximum.score, summarizedBounds.maximum.score);
  assert.equal(listedBounds.minimum.score.itemCount, unchangedCount + 1 + 3);
  assert.equal(listedBounds.maximum.score.itemCount, unchangedCount + 1 + 3);
  assert.equal(
    listedBounds.minimum.score.contextCapacity,
    100_000 + unchangedCount * residentSize + 200 + 300,
  );
  assert.equal(
    listedBounds.minimum.score.tokensUsed,
    unchangedCount * residentSize + 900 + 200,
  );
  assert.equal(
    listedBounds.maximum.score.tokensUsed,
    unchangedCount * residentSize + 900 + 900,
  );
});
