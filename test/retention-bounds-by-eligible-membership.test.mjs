import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateKnownRetainedCountBounds } from "../packages/core/src/score-known-retained-count.ts";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";

function compareIndexes(a, b) {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return a.length - b.length;
}

function scoreSubset(input, eligibleIndexes, retainedIndexes) {
  const retained = new Set(retainedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      eligibleIndexes.has(index)
        ? { ...item, inContext: retained.has(index) }
        : item,
    ),
  });
}

function eligibleAfterExcludingHidden(input) {
  return input.eligibleItemIndexes.filter((index) => {
    const item = input.items[index];
    return !(item.kind === "tool" && item.definitionInContext === false);
  });
}

test("matches exhaustive subsets for every retained count on mixed snapshots", async (t) => {
  const scenarios = [
    {
      name: "equal sizes with mixed skills and tools",
      input: {
        items: [
          { kind: "skill", tokens: 20, loaded: true },
          { kind: "tool", tokens: 10, loaded: false },
          { kind: "skill", tokens: 10, loaded: false },
          { kind: "tool", tokens: 30, loaded: false },
          { kind: "skill", tokens: 30, loaded: false },
          { kind: "tool", tokens: 10, loaded: false },
        ],
        totalContext: 1_000,
        eligibleItemIndexes: [5, 2, 4, 1, 3],
      },
    },
    {
      name: "zero multiplier with equal and distinct sizes",
      input: {
        items: [
          { kind: "tool", tokens: 50, loaded: true },
          { kind: "skill", tokens: 0, loaded: false },
          { kind: "tool", tokens: 15, loaded: false },
          { kind: "skill", tokens: 15, loaded: false },
          { kind: "tool", tokens: 40, loaded: false },
        ],
        totalContext: 500,
        multiplier: 0,
        eligibleItemIndexes: [4, 1, 3, 2],
      },
    },
    {
      name: "hidden tool definitions excluded from eligible membership",
      input: {
        items: [
          {
            kind: "tool",
            tokens: 1,
            loaded: false,
            definitionInContext: false,
          },
          { kind: "skill", tokens: 25, loaded: false },
          {
            kind: "tool",
            tokens: 99,
            loaded: false,
            definitionInContext: false,
          },
          {
            kind: "tool",
            tokens: 25,
            loaded: false,
            definitionInContext: true,
          },
          { kind: "skill", tokens: 5, loaded: false },
          {
            kind: "tool",
            tokens: 10,
            loaded: true,
            definitionInContext: false,
          },
        ],
        totalContext: 2_000,
        eligibleItemIndexes: [0, 1, 2, 3, 4],
      },
    },
    {
      name: "resident growth after a free-space report",
      input: {
        items: [
          {
            kind: "skill",
            tokens: 900,
            loaded: false,
            inContext: true,
            resident: true,
            residentTokens: 250,
          },
          {
            kind: "tool",
            tokens: 600,
            loaded: false,
            inContext: false,
            resident: true,
            residentTokens: 150,
          },
          { kind: "tool", tokens: 100, loaded: false },
          { kind: "skill", tokens: 400, loaded: false },
          { kind: "tool", tokens: 100, loaded: false },
          {
            kind: "tool",
            tokens: 5,
            loaded: false,
            definitionInContext: false,
          },
        ],
        freeContext: 4_000,
        eligibleItemIndexes: [5, 4, 3, 2],
      },
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.name, () => {
      const effectiveEligible = eligibleAfterExcludingHidden(scenario.input);
      const effectiveSet = new Set(effectiveEligible);

      for (
        let retainedCount = 0;
        retainedCount <= effectiveEligible.length;
        retainedCount += 1
      ) {
        const snapshot = structuredClone(scenario.input.items);
        const input = { ...scenario.input, retainedCount };
        const actual = calculateKnownRetainedCountBounds(input);
        assert.deepEqual(input.items, snapshot);

        const subsets = [];
        for (let mask = 0; mask < 1 << effectiveEligible.length; mask += 1) {
          const indexes = effectiveEligible.filter(
            (_, bit) => (mask & (1 << bit)) !== 0,
          );
          if (indexes.length !== retainedCount) continue;
          indexes.sort((a, b) => a - b);
          subsets.push({
            indexes,
            score: scoreSubset(input, effectiveSet, indexes),
          });
        }
        subsets.sort(
          (a, b) =>
            a.score.tokensUsed - b.score.tokensUsed ||
            compareIndexes(a.indexes, b.indexes),
        );

        assert.deepEqual(actual.minimum.itemIndexes, subsets[0].indexes);
        assert.deepEqual(actual.maximum.itemIndexes, subsets.at(-1).indexes);
        assert.deepEqual(actual.minimum.score, subsets[0].score);
        assert.deepEqual(actual.maximum.score, subsets.at(-1).score);

        // Witness tie order matches lowest/highest indexes for equal sizes.
        assert.equal(actual.minimum.itemIndexes.length, retainedCount);
        assert.equal(actual.maximum.itemIndexes.length, retainedCount);
        for (let i = 1; i < actual.minimum.itemIndexes.length; i += 1) {
          assert.ok(
            actual.minimum.itemIndexes[i - 1] < actual.minimum.itemIndexes[i],
          );
          assert.ok(
            actual.maximum.itemIndexes[i - 1] < actual.maximum.itemIndexes[i],
          );
        }
      }
    });
  }
});

test("extreme counts match compareRetentionUncertainty on shared inputs", () => {
  const sharedInputs = [
    {
      items: [
        { kind: "skill", tokens: 300, loaded: true },
        { kind: "tool", tokens: 200, loaded: false },
        { kind: "skill", tokens: 500, loaded: false },
        {
          kind: "tool",
          tokens: 100,
          loaded: false,
          definitionInContext: false,
        },
      ],
      totalContext: 10_000,
      eligibleItemIndexes: [1, 2, 3],
    },
    {
      items: [
        {
          kind: "tool",
          tokens: 800,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 300,
        },
        { kind: "skill", tokens: 400, loaded: false },
        { kind: "tool", tokens: 400, loaded: false },
        { kind: "tool", tokens: 50, loaded: false, definitionInContext: false },
      ],
      freeContext: 5_000,
      eligibleItemIndexes: [1, 2, 3],
    },
  ];

  for (const input of sharedInputs) {
    const effectiveEligible = eligibleAfterExcludingHidden(input).sort(
      (a, b) => a - b,
    );
    const uncertainty = compareRetentionUncertainty({
      items: input.items,
      totalContext: input.totalContext,
      freeContext: input.freeContext,
      uncertainItemIndexes: input.eligibleItemIndexes,
    });

    const zero = calculateKnownRetainedCountBounds({
      ...input,
      retainedCount: 0,
    });
    assert.deepEqual(zero.minimum.itemIndexes, []);
    assert.deepEqual(zero.maximum.itemIndexes, []);
    assert.deepEqual(zero.minimum.score, uncertainty.noneRetained);
    assert.deepEqual(zero.maximum.score, uncertainty.noneRetained);

    const all = calculateKnownRetainedCountBounds({
      ...input,
      retainedCount: effectiveEligible.length,
    });
    assert.deepEqual(all.minimum.itemIndexes, effectiveEligible);
    assert.deepEqual(all.maximum.itemIndexes, effectiveEligible);
    assert.deepEqual(all.minimum.score, uncertainty.allRetained);
    assert.deepEqual(all.maximum.score, uncertainty.allRetained);
  }
});

test("checks displayed half-up boundaries and unknown capacity", () => {
  // 48 loaded zero-token items -> base score is 24.0.
  // Adding 1 item + 18 tokens in 10,000 totalContext adds (1 + 5*0.18)/2 = 0.95 -> 24.95 -> rounds half-up to "25" (warning).
  // Adding 1 item + 17 tokens in 10,000 totalContext adds (1 + 5*0.17)/2 = 0.925 -> 24.925 -> rounds to "24.9" (good).
  const loaded = Array.from({ length: 48 }, () => ({
    kind: "tool",
    tokens: 0,
    loaded: true,
  }));
  const boundary = calculateKnownRetainedCountBounds({
    items: [
      ...loaded,
      { kind: "tool", tokens: 17, loaded: false },
      { kind: "tool", tokens: 18, loaded: false },
    ],
    totalContext: 10_000,
    eligibleItemIndexes: [48, 49],
    retainedCount: 1,
  });
  assert.equal(boundary.minimum.score.display, "24.9");
  assert.equal(boundary.minimum.score.level, "good");
  assert.equal(boundary.maximum.score.display, "25");
  assert.equal(boundary.maximum.score.level, "warning");

  // Exact half-up at .05 boundary: 24 + (1 + 5*0.16)/2 = 24.9, 24 + (1 + 5*0.18)/2 = 24.95 -> "25".
  const unknown = calculateKnownRetainedCountBounds({
    items: [
      { kind: "skill", tokens: 30, loaded: false },
      { kind: "tool", tokens: 10, loaded: false },
      { kind: "tool", tokens: 5, loaded: false, definitionInContext: false },
    ],
    eligibleItemIndexes: [0, 1, 2],
    retainedCount: 1,
  });
  assert.deepEqual(unknown.minimum.itemIndexes, [1]);
  assert.deepEqual(unknown.maximum.itemIndexes, [0]);
  assert.equal(unknown.minimum.score.display, "unknown");
  assert.equal(unknown.minimum.score.level, null);
  assert.equal(unknown.maximum.score.display, "unknown");
  assert.equal(unknown.maximum.score.level, null);
});

test("keeps duplicate validation separate from eligible membership", () => {
  const hiddenTool = {
    kind: "tool",
    tokens: 10,
    loaded: false,
    definitionInContext: false,
  };
  assert.throws(
    () =>
      calculateKnownRetainedCountBounds({
        items: [hiddenTool, { kind: "skill", tokens: 20, loaded: false }],
        totalContext: 1_000,
        eligibleItemIndexes: [0, 0],
        retainedCount: 0,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      calculateKnownRetainedCountBounds({
        items: [hiddenTool],
        totalContext: 1_000,
        eligibleItemIndexes: [0],
        retainedCount: 1,
      }),
    RangeError,
  );
});

test("exercises a large sparse selection without timing assertions", () => {
  const totalItems = 12_000;
  const items = Array.from({ length: totalItems }, (_, index) => ({
    kind: index % 2 === 0 ? "tool" : "skill",
    tokens: (index % 7) + 1,
    loaded: index % 10 !== 0,
    ...(index % 30 === 0 ? { definitionInContext: false } : {}),
  }));
  const eligibleItemIndexes = [];
  for (let index = 0; index < totalItems; index += 10) {
    eligibleItemIndexes.push(index);
  }
  const effectiveEligible = eligibleItemIndexes.filter((index) => {
    const item = items[index];
    return !(item.kind === "tool" && item.definitionInContext === false);
  });

  const retainedCount = 50;
  const result = calculateKnownRetainedCountBounds({
    items,
    totalContext: 1_000_000,
    eligibleItemIndexes,
    retainedCount,
  });

  assert.equal(result.minimum.itemIndexes.length, retainedCount);
  assert.equal(result.maximum.itemIndexes.length, retainedCount);
  assert.ok(result.minimum.score.tokensUsed <= result.maximum.score.tokensUsed);

  const expectedMinTokens = [...effectiveEligible]
    .sort((a, b) => items[a].tokens - items[b].tokens || a - b)
    .slice(0, retainedCount)
    .sort((a, b) => a - b);
  const expectedMaxTokens = [...effectiveEligible]
    .sort((a, b) => items[b].tokens - items[a].tokens || b - a)
    .slice(0, retainedCount)
    .sort((a, b) => a - b);

  assert.deepEqual(result.minimum.itemIndexes, expectedMinTokens);
  assert.deepEqual(result.maximum.itemIndexes, expectedMaxTokens);
});
