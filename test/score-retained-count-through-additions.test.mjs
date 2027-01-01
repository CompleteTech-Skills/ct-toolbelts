import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateKnownRetainedCountBounds } from "../packages/core/src/score-known-retained-count.ts";
import { scoreUncertainLoadSequence } from "../packages/core/src/score-uncertain-load-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function compareIndexes(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function enumerateSubsets(items, eligibleItemIndexes, retainedCount) {
  const active = eligibleItemIndexes.filter((index) => {
    const item = items[index];
    return !(item.kind === "tool" && item.definitionInContext === false);
  });
  const subsets = [];
  const totalMasks = 1 << active.length;
  for (let mask = 0; mask < totalMasks; mask += 1) {
    const selected = [];
    for (let bit = 0; bit < active.length; bit += 1) {
      if (mask & (1 << bit)) selected.push(active[bit]);
    }
    if (selected.length === retainedCount) {
      selected.sort((a, b) => a - b);
      subsets.push(selected);
    }
  }
  return subsets;
}

function scoreSubset(input, eligibleItemIndexes, retainedItemIndexes) {
  const eligible = new Set(eligibleItemIndexes);
  const retained = new Set(retainedItemIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) => {
      if (!eligible.has(index)) return item;
      if (item.kind === "tool" && item.definitionInContext === false) {
        return item;
      }
      return { ...item, inContext: retained.has(index) };
    }),
  });
}

function verifyPrefix({
  sequenceComparison,
  prefixInput,
  eligibleItemIndexes,
  retainedCount,
}) {
  const bounds = calculateKnownRetainedCountBounds({
    ...prefixInput,
    eligibleItemIndexes,
    retainedCount,
  });

  const subsets = enumerateSubsets(
    prefixInput.items,
    eligibleItemIndexes,
    retainedCount,
  );
  assert.ok(subsets.length > 0);

  const scored = subsets.map((indexes) => ({
    indexes,
    score: scoreSubset(prefixInput, eligibleItemIndexes, indexes),
  }));

  scored.sort(
    (a, b) =>
      a.score.tokensUsed - b.score.tokensUsed ||
      compareIndexes(a.indexes, b.indexes),
  );
  const expectedMin = scored[0];

  const maxOrder = [...scored].sort((a, b) => {
    const tokensDiff = b.score.tokensUsed - a.score.tokensUsed;
    if (tokensDiff !== 0) return tokensDiff;
    const byDescSizeThenDescIndex = (x, y) =>
      prefixInput.items[y].tokens - prefixInput.items[x].tokens || y - x;
    const sortedA = [...a.indexes].sort(byDescSizeThenDescIndex);
    const sortedB = [...b.indexes].sort(byDescSizeThenDescIndex);
    for (let i = 0; i < sortedA.length; i += 1) {
      const diff = byDescSizeThenDescIndex(sortedA[i], sortedB[i]);
      if (diff !== 0) return diff;
    }
    return 0;
  });
  const expectedMax = maxOrder[0];

  assert.deepEqual(bounds.minimum.itemIndexes, expectedMin.indexes);
  assert.deepEqual(bounds.maximum.itemIndexes, expectedMax.indexes);
  assert.deepEqual(bounds.minimum.score, expectedMin.score);
  assert.deepEqual(bounds.maximum.score, expectedMax.score);

  if (sequenceComparison.outcome === "unknown-context") {
    assert.equal(bounds.minimum.score.display, "unknown");
    assert.equal(bounds.maximum.score.display, "unknown");
    assert.equal(bounds.minimum.score.level, null);
    assert.equal(bounds.maximum.score.level, null);
    assert.equal(bounds.minimum.score.rawScore, null);
    assert.equal(bounds.maximum.score.rawScore, null);
  } else {
    assert.ok(
      sequenceComparison.noneRetained.rawScore <= bounds.minimum.score.rawScore,
    );
    assert.ok(bounds.minimum.score.rawScore <= bounds.maximum.score.rawScore);
    assert.ok(
      bounds.maximum.score.rawScore <= sequenceComparison.allRetained.rawScore,
    );
    for (const entry of scored) {
      assert.ok(entry.score.rawScore >= bounds.minimum.score.rawScore);
      assert.ok(entry.score.rawScore <= bounds.maximum.score.rawScore);
    }
  }

  return { bounds, scored };
}

function walkSequence(initial, groups, retainedCount) {
  const sequence = scoreUncertainLoadSequence({ initial, groups });
  const eligibleItemIndexes = initial.uncertainItemIndexes ?? [];

  const initialItems = [...initial.items];
  const results = [
    {
      step: 0,
      comparison: sequence.initial,
      ...verifyPrefix({
        sequenceComparison: sequence.initial,
        prefixInput: { ...initial, items: initialItems },
        eligibleItemIndexes,
        retainedCount,
      }),
    },
  ];

  const prefixItems = [...initialItems];
  for (let i = 0; i < groups.length; i += 1) {
    for (const item of groups[i]) {
      prefixItems.push({ ...item, resident: false });
    }
    results.push({
      step: i + 1,
      comparison: sequence.steps[i].comparison,
      ...verifyPrefix({
        sequenceComparison: sequence.steps[i].comparison,
        prefixInput: { ...initial, items: [...prefixItems] },
        eligibleItemIndexes,
        retainedCount,
      }),
    });
  }

  return { sequence, results };
}

test("narrows an initial disagreement to one level before a later addition splits the known-count subsets", () => {
  // With totalContext = 100_000 and default multiplier = 5:
  // score = (count + tokens / 200) / 2.
  const initial = {
    items: [
      tool(8_600),
      skill(0, { loaded: false }),
      tool(100, { loaded: false }),
      skill(300, { loaded: false }),
      tool(400, { loaded: false }),
    ],
    totalContext: 100_000,
    uncertainItemIndexes: [1, 2, 3, 4],
  };
  const groups = [[tool(200)], [tool(1_000)]];

  const { sequence, results } = walkSequence(initial, groups, 2);

  assert.equal(sequence.firstDisagreementStep, 0);
  assert.equal(sequence.hasUnknownContext, false);

  // Step 0: unconstrained disagrees (good vs warning), every 2-item subset is good.
  assert.equal(results[0].comparison.outcome, "disagree");
  assert.equal(results[0].comparison.noneRetained.display, "22");
  assert.equal(results[0].comparison.noneRetained.level, "good");
  assert.equal(results[0].comparison.allRetained.display, "26");
  assert.equal(results[0].comparison.allRetained.level, "warning");
  assert.equal(results[0].scored.length, 6);
  assert.deepEqual(results[0].bounds.minimum.itemIndexes, [1, 2]);
  assert.deepEqual(results[0].bounds.maximum.itemIndexes, [3, 4]);
  assert.equal(results[0].bounds.minimum.score.display, "23.3");
  assert.equal(results[0].bounds.maximum.score.display, "24.8");
  assert.ok(results[0].scored.every((entry) => entry.score.level === "good"));

  // Step 1: adding tool(200) splits the 2-item subsets across good and warning.
  assert.equal(results[1].comparison.outcome, "disagree");
  assert.equal(results[1].bounds.minimum.score.display, "24.3");
  assert.equal(results[1].bounds.minimum.score.level, "good");
  assert.equal(results[1].bounds.maximum.score.display, "25.8");
  assert.equal(results[1].bounds.maximum.score.level, "warning");
  assert.ok(results[1].scored.some((entry) => entry.score.level === "good"));
  assert.ok(results[1].scored.some((entry) => entry.score.level === "warning"));

  // Step 2: adding tool(1_000) moves every endpoint and subset into warning.
  assert.equal(results[2].comparison.outcome, "agree");
  assert.equal(results[2].bounds.minimum.score.level, "warning");
  assert.equal(results[2].bounds.maximum.score.level, "warning");
  assert.ok(
    results[2].scored.every((entry) => entry.score.level === "warning"),
  );
});

test("matches exhaustive subsets across additions with ties, zero-sized entries, hidden definitions, and a fixed freeContext measurement", () => {
  const initial = {
    items: [
      skill(600, {
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      }),
      tool(500, {
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 300,
      }),
      skill(0, { loaded: false }),
      tool(0, { loaded: false }),
      skill(200, { loaded: false }),
      tool(200, { loaded: false }),
      skill(400, { loaded: false }),
      tool(900, { loaded: false, definitionInContext: false }),
    ],
    freeContext: 4_000,
    uncertainItemIndexes: [2, 3, 4, 5, 6, 7],
  };
  const groups = [
    [],
    [tool(300, { resident: true }), tool(700, { definitionInContext: false })],
    [skill(0), tool(400)],
  ];
  const initialSnapshot = structuredClone(initial);
  const groupsSnapshot = structuredClone(groups);

  const { sequence, results } = walkSequence(initial, groups, 2);

  assert.equal(sequence.hasUnknownContext, false);
  for (const stepResult of results) {
    // Fixed measurement capacity stays 4_000 + 200 + 300 = 4_500.
    assert.equal(stepResult.bounds.minimum.score.contextCapacity, 4_500);
    assert.equal(stepResult.bounds.maximum.score.contextCapacity, 4_500);
    assert.equal(stepResult.comparison.noneRetained.contextCapacity, 4_500);
    assert.equal(stepResult.comparison.allRetained.contextCapacity, 4_500);
    // 5 non-hidden candidates choose 2 = 10 subsets.
    assert.equal(stepResult.scored.length, 10);
    // Ties and zero-sized entries match bySize(a, b) for minimum and bySize(b, a) for maximum.
    assert.deepEqual(stepResult.bounds.minimum.itemIndexes, [2, 3]);
    assert.deepEqual(stepResult.bounds.maximum.itemIndexes, [5, 6]);
  }

  assert.deepEqual(initial, initialSnapshot);
  assert.deepEqual(groups, groupsSnapshot);
});

test("preserves exact half-up rounding boundaries at warning, slow-down, and strong-warning thresholds", () => {
  // With totalContext = 100_000 and multiplier = 5:
  // Step 1: 24.45 -> "24.5" (good) vs 24.95 -> "25" (warning)
  // Step 2: 49.45 -> "49.5" (warning) vs 49.95 -> "50" (slow-down)
  // Step 3: 74.45 -> "74.5" (slow-down) vs 74.95 -> "75" (strong-warning)
  const initial = {
    items: [
      tool(8_980),
      tool(0, { loaded: false }),
      tool(100, { loaded: false }),
      tool(200, { loaded: false }),
    ],
    totalContext: 100_000,
    uncertainItemIndexes: [1, 2, 3],
  };
  const groups = [[tool(200)], [tool(9_800)], [tool(9_800)]];

  const { results } = walkSequence(initial, groups, 1);

  assert.equal(results[0].bounds.minimum.score.display, "23.5");
  assert.equal(results[0].bounds.minimum.score.level, "good");
  assert.equal(results[0].bounds.maximum.score.display, "24");
  assert.equal(results[0].bounds.maximum.score.level, "good");

  assert.equal(results[1].bounds.minimum.score.display, "24.5");
  assert.equal(results[1].bounds.minimum.score.level, "good");
  assert.equal(results[1].bounds.maximum.score.display, "25");
  assert.equal(results[1].bounds.maximum.score.level, "warning");

  assert.equal(results[2].bounds.minimum.score.display, "49.5");
  assert.equal(results[2].bounds.minimum.score.level, "warning");
  assert.equal(results[2].bounds.maximum.score.display, "50");
  assert.equal(results[2].bounds.maximum.score.level, "slow-down");

  assert.equal(results[3].bounds.minimum.score.display, "74.5");
  assert.equal(results[3].bounds.minimum.score.level, "slow-down");
  assert.equal(results[3].bounds.maximum.score.display, "75");
  assert.equal(results[3].bounds.maximum.score.level, "strong-warning");
});

test("supports nondefault and zero multipliers with exact subset verification", () => {
  const baseItems = [
    tool(8_600),
    skill(0, { loaded: false }),
    tool(100, { loaded: false }),
    skill(300, { loaded: false }),
    tool(400, { loaded: false }),
  ];
  const groups = [[tool(200)], [tool(1_000)]];

  // multiplier = 2 keeps every prefix of the same scenario in good,
  // whereas default multiplier = 5 splits at step 1.
  const scaled = walkSequence(
    {
      items: baseItems,
      totalContext: 100_000,
      multiplier: 2,
      uncertainItemIndexes: [1, 2, 3, 4],
    },
    groups,
    2,
  );
  assert.equal(scaled.sequence.firstDisagreementStep, null);
  assert.equal(scaled.results[0].bounds.minimum.score.display, "10.2");
  assert.equal(scaled.results[0].bounds.maximum.score.display, "10.8");
  assert.equal(scaled.results[1].bounds.minimum.score.level, "good");
  assert.equal(scaled.results[1].bounds.maximum.score.level, "good");

  // multiplier = 0 makes all subsets of the known count tie on rawScore.
  const zeroMultiplier = walkSequence(
    {
      items: baseItems,
      totalContext: 100_000,
      multiplier: 0,
      uncertainItemIndexes: [1, 2, 3, 4],
    },
    groups,
    2,
  );
  for (const stepResult of zeroMultiplier.results) {
    assert.equal(
      stepResult.bounds.minimum.score.rawScore,
      stepResult.bounds.maximum.score.rawScore,
    );
    assert.deepEqual(stepResult.bounds.minimum.itemIndexes, [1, 2]);
    assert.deepEqual(stepResult.bounds.maximum.itemIndexes, [3, 4]);
    assert.ok(
      stepResult.scored.every(
        (entry) =>
          entry.score.rawScore === stepResult.bounds.minimum.score.rawScore,
      ),
    );
  }
});

test("keeps unknown capacity distinct across prefixes while preserving witness selection", () => {
  for (const context of [{}, { totalContext: 0 }]) {
    const initial = {
      items: [
        skill(0, { loaded: false }),
        tool(0, { loaded: false }),
        skill(25, { loaded: false }),
        tool(25, { loaded: false }),
        tool(100, { loaded: false, definitionInContext: false }),
      ],
      ...context,
      uncertainItemIndexes: [0, 1, 2, 3, 4],
    };
    const groups = [[], [tool(50)]];

    const { sequence, results } = walkSequence(initial, groups, 2);

    assert.equal(sequence.hasUnknownContext, true);
    assert.equal(sequence.firstDisagreementStep, null);
    for (const stepResult of results) {
      assert.equal(stepResult.comparison.outcome, "unknown-context");
      assert.equal(stepResult.comparison.levelsDiffer, false);
      assert.deepEqual(stepResult.bounds.minimum.itemIndexes, [0, 1]);
      assert.deepEqual(stepResult.bounds.maximum.itemIndexes, [2, 3]);
      assert.equal(stepResult.bounds.minimum.score.display, "unknown");
      assert.equal(stepResult.bounds.maximum.score.level, null);
    }
  }
});
