import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function eligibleOrder(input, indexes) {
  const seen = new Set();
  return indexes
    .filter((index) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= input.items.length ||
        seen.has(index)
      ) {
        return false;
      }
      seen.add(index);
      const item = input.items[index];
      return (
        item.loaded &&
        !item.resident &&
        item.inContext === undefined &&
        item.residentTokens === undefined &&
        !(item.kind === "tool" && item.definitionInContext === false)
      );
    })
    .sort((a, b) => input.items[b].tokens - input.items[a].tokens || a - b);
}

function exhaustivePrefixOracle(input, boundary, indexes) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (Number(baseline.display) < boundary) {
    return { status: "target-met", count: 0, projectedScore: baseline.display };
  }
  const order = eligibleOrder(input, indexes);
  let projectedScore = baseline.display;
  for (let count = 1; count <= order.length; count += 1) {
    const removed = new Set(order.slice(0, count));
    projectedScore = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        removed.has(index) ? { ...item, loaded: false } : item,
      ),
    }).display;
    if (Number(projectedScore) < boundary) {
      return { status: "possible", count, projectedScore };
    }
  }
  return { status: "impossible", count: null, projectedScore };
}

test("all five docs/decisions.md examples match exhaustive descending prefixes", async (t) => {
  const examples = [
    {
      label: "20 tools of 900 in 1M",
      input: { items: tools(Array(20).fill(900)), totalContext: 1_000_000 },
      expectedDisplay: "14.5",
      boundaries: [0, 10, 14.5, 14.6, 25],
    },
    {
      label: "20 tools of 300 in 200K",
      input: { items: tools(Array(20).fill(300)), totalContext: 200_000 },
      expectedDisplay: "17.5",
      boundaries: [0, 10, 17.5, 17.6, 25],
    },
    {
      label: "20 tools of 900 in 200K",
      input: { items: tools(Array(20).fill(900)), totalContext: 200_000 },
      expectedDisplay: "32.5",
      boundaries: [0, 25, 32.5, 32.6, 50],
    },
    {
      label: "20 tools of 300 in 32K free",
      input: { items: tools(Array(20).fill(300)), freeContext: 32_000 },
      expectedDisplay: "56.9",
      boundaries: [0, 25, 50, 56.9, 57, 75],
    },
    {
      label: "20 tools of 900 in 60K free",
      input: { items: tools(Array(20).fill(900)), freeContext: 60_000 },
      expectedDisplay: "85",
      boundaries: [0, 25, 50, 75, 85, 85.1],
    },
  ];

  for (const example of examples) {
    await t.test(example.label, () => {
      assert.equal(
        calculateLoadScore(example.input).display,
        example.expectedDisplay,
      );
      const indexes = example.input.items.map((_, index) => index);
      for (const boundary of example.boundaries) {
        assert.deepEqual(
          calculateMinimumReleaseCount(example.input, boundary, indexes),
          exhaustivePrefixOracle(example.input, boundary, indexes),
        );
      }
    });
  }
});

test("20 tools of 300 tokens with 26,000 free score 56.9 listed and summarized", () => {
  const fullyListed = {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
      resident: true,
    })),
    freeContext: 26_000,
  };
  const summarizedAll = {
    items: [],
    freeContext: 26_000,
    residentTokens: 6_000,
    residentCount: 20,
  };
  const summarizedHalf = {
    items: tools(Array(10).fill(300)),
    freeContext: 29_000,
    residentTokens: 3_000,
    residentCount: 10,
  };

  assert.equal(calculateLoadScore(fullyListed).display, "56.9");
  assert.equal(calculateLoadScore(fullyListed).itemCount, 20);
  assert.equal(calculateLoadScore(summarizedAll).display, "56.9");
  assert.equal(calculateLoadScore(summarizedAll).itemCount, 20);
  assert.equal(calculateLoadScore(summarizedHalf).display, "56.9");
  assert.equal(calculateLoadScore(summarizedHalf).itemCount, 20);

  const allListedIndexes = fullyListed.items.map((_, index) => index);
  const summarizedHalfIndexes = summarizedHalf.items.map((_, index) => index);
  for (const boundary of [25, 50, 56.9, 57]) {
    assert.deepEqual(
      calculateMinimumReleaseCount(fullyListed, boundary, allListedIndexes),
      exhaustivePrefixOracle(fullyListed, boundary, allListedIndexes),
    );
    assert.deepEqual(
      calculateMinimumReleaseCount(summarizedAll, boundary, []),
      exhaustivePrefixOracle(summarizedAll, boundary, []),
    );
    assert.deepEqual(
      calculateMinimumReleaseCount(
        summarizedHalf,
        boundary,
        summarizedHalfIndexes,
      ),
      exhaustivePrefixOracle(summarizedHalf, boundary, summarizedHalfIndexes),
    );
  }
  // All 20 listed items are resident, so none can be released.
  assert.deepEqual(
    calculateMinimumReleaseCount(fullyListed, 50, allListedIndexes),
    { status: "impossible", count: null, projectedScore: "56.9" },
  );
  assert.deepEqual(calculateMinimumReleaseCount(summarizedAll, 50, []), {
    status: "impossible",
    count: null,
    projectedScore: "56.9",
  });
  // In the half-summarized form, the 10 new tools can be released while 10 residents remain.
  const summarizedHalfResult = calculateMinimumReleaseCount(
    summarizedHalf,
    50,
    summarizedHalfIndexes,
  );
  assert.equal(summarizedHalfResult.status, "possible");
  assert.equal(Number(summarizedHalfResult.projectedScore) < 50, true);
});

test("matches exhaustive descending prefixes on small cases with mixed eligibility", async (t) => {
  const cases = [
    {
      label: "differing measured and current sizes",
      input: {
        items: [
          {
            kind: "tool",
            tokens: 90,
            loaded: true,
            resident: true,
            residentTokens: 30,
          },
          {
            kind: "skill",
            tokens: 10,
            loaded: false,
            resident: true,
            residentTokens: 50,
          },
          { kind: "tool", tokens: 40, loaded: true },
          { kind: "skill", tokens: 20, loaded: true },
        ],
        freeContext: 200,
        multiplier: 5,
      },
      boundaries: [0, 30, 50, 60, 100],
    },
    {
      label: "retained text and unseen definitions",
      input: {
        items: [
          { kind: "skill", tokens: 25, loaded: false, inContext: true },
          { kind: "tool", tokens: 30, loaded: true, inContext: true },
          { kind: "tool", tokens: 100, loaded: true, inContext: false },
          {
            kind: "tool",
            tokens: 500,
            loaded: true,
            definitionInContext: false,
          },
          { kind: "tool", tokens: 15, loaded: true },
          { kind: "skill", tokens: 10, loaded: true },
        ],
        freeContext: 120,
        multiplier: 5,
      },
      boundaries: [0, 25, 40, 50, 80],
    },
    {
      label: "zero multiplier depends only on count",
      input: {
        items: tools([100, 10, 10, 0, 0]),
        totalContext: 50,
        multiplier: 0,
      },
      boundaries: [0, 0.5, 1, 1.5, 2, 2.5, 2.6],
    },
    {
      label: "decimal token values near half-up boundary",
      input: {
        items: [
          { kind: "tool", tokens: 0.1, loaded: true },
          { kind: "tool", tokens: 0.2, loaded: true },
          { kind: "tool", tokens: 0.3, loaded: true },
          { kind: "tool", tokens: 97.8, loaded: true },
        ],
        totalContext: 1000,
        multiplier: 5,
      },
      boundaries: [24.9, 25, 25.1, 26, 26.5, 27],
    },
    {
      label: "unknown capacity",
      input: {
        items: tools([10, 20]),
        multiplier: 5,
      },
      boundaries: [0, 10],
    },
    {
      label: "zero capacity",
      input: {
        items: tools([10, 20]),
        totalContext: 0,
      },
      boundaries: [0, 10],
    },
    {
      label: "empty eligible list",
      input: {
        items: tools([10, 20]),
        totalContext: 100,
      },
      indexes: [],
      boundaries: [0, 50, 80],
    },
    {
      label: "duplicates, negatives, and out-of-range eligible indexes",
      input: {
        items: tools([30, 10, 30, 5]),
        totalContext: 200,
      },
      indexes: [-1, 0, 0, 1.5, 2, 99, 3, 1],
      boundaries: [0, 10, 20, 35, 50],
    },
    {
      label: "decimal boundary exponent form",
      input: {
        items: tools([1, 2]),
        totalContext: 1_000_000_000,
        multiplier: 5,
      },
      boundaries: [0, 1e-7, 1, 1.1],
    },
  ];

  for (const example of cases) {
    await t.test(example.label, () => {
      const indexes =
        example.indexes ?? example.input.items.map((_, index) => index);
      for (const boundary of example.boundaries) {
        assert.deepEqual(
          calculateMinimumReleaseCount(example.input, boundary, indexes),
          exhaustivePrefixOracle(example.input, boundary, indexes),
        );
      }
    });
  }
});

test("large late crossing prepares measurement once without re-mapping per probe", () => {
  const size = 4096;
  let mapCalls = 0;
  let itemReads = 0;
  const rawItems = Array.from({ length: size }, (_, index) => ({
    kind: "tool",
    tokens: size - index,
    loaded: true,
  }));
  const items = new Proxy(rawItems, {
    get(target, property, receiver) {
      if (property === "map") {
        return (callback, thisArg) => {
          mapCalls += 1;
          return target.map(callback, thisArg);
        };
      }
      if (
        typeof property === "string" &&
        /^(0|[1-9][0-9]*)$/.test(property) &&
        Number(property) < target.length
      ) {
        itemReads += 1;
      }
      return Reflect.get(target, property, receiver);
    },
  });

  const input = { items, totalContext: 1_000_000, multiplier: 5 };
  const indexes = Array.from({ length: size }, (_, index) => index);
  const result = calculateMinimumReleaseCount(input, 50, indexes);

  assert.equal(result.status, "possible");
  assert.equal(Number(result.projectedScore) < 50, true);
  assert.ok(
    result.count > size / 2,
    `expected late crossing, got ${result.count}`,
  );
  // Only the single final canonical projectedScore calculation should call map.
  assert.equal(mapCalls, 1, `expected 1 map call, got ${mapCalls}`);
  // Baseline (2 passes) + single prep pass (1 pass) + final canonical score (2 passes + map read).
  // No per-probe item reads during binary search.
  assert.ok(
    itemReads <= size * 6,
    `expected at most ${size * 6} item reads, got ${itemReads}`,
  );
});
