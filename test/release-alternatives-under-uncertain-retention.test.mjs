import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function projectEndpointInput(input, retained) {
  const uncertain = new Set(input.uncertainItemIndexes);
  return {
    ...input,
    items: input.items.map((item, index) =>
      uncertain.has(index)
        ? {
            ...item,
            inContext: retained,
            ...(item.resident && item.residentTokens === undefined
              ? {
                  residentTokens:
                    item.kind === "tool" && item.definitionInContext === false
                      ? 0
                      : item.tokens,
                }
              : {}),
          }
        : item,
    ),
  };
}

function filterEligible(input, eligibleItemIndexes) {
  const seen = new Set();
  return eligibleItemIndexes.filter((index) => {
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
  });
}

function scoreWithout(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function enumerateSubstitutes(
  input,
  displayedBoundary,
  eligibleItemIndexes,
  removedItemIndexes,
) {
  const eligible = filterEligible(input, eligibleItemIndexes);
  const baseline = scoreWithout(input, []);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      minimumCount: null,
      projectedScore: "unknown",
      substitutes: [],
    };
  }
  if (Number(baseline.display) < displayedBoundary) {
    return {
      status: "target-met",
      minimumCount: 0,
      projectedScore: baseline.display,
      substitutes: [],
    };
  }

  let minimumCount = null;
  let allRemovedScore = baseline.display;
  const count = eligible.length;
  for (let mask = 1; mask < 1 << count; mask += 1) {
    const removed = eligible.filter((_, bit) => mask & (1 << bit));
    const score = scoreWithout(input, removed);
    if (removed.length === count) allRemovedScore = score.display;
    if (Number(score.display) < displayedBoundary) {
      if (minimumCount === null || removed.length < minimumCount) {
        minimumCount = removed.length;
      }
    }
  }

  if (minimumCount === null) {
    return {
      status: "impossible",
      minimumCount: null,
      projectedScore: allRemovedScore,
      substitutes: [],
    };
  }

  const removedSet = new Set(removedItemIndexes);
  const kept = eligible.filter((index) => !removedSet.has(index));
  const projectedScore = scoreWithout(input, removedItemIndexes).display;
  const substitutes = removedItemIndexes.map((removedIndex) => ({
    removedIndex,
    replacementIndexes: kept.filter((candidateIndex) => {
      const swapped = removedItemIndexes.map((index) =>
        index === removedIndex ? candidateIndex : index,
      );
      return Number(scoreWithout(input, swapped).display) < displayedBoundary;
    }),
  }));

  return {
    status: "possible",
    minimumCount,
    projectedScore,
    substitutes,
  };
}

function checkEndpoint(input, retained, envelopeEndpoint, proposedRemoved) {
  const projected = projectEndpointInput(input, retained);
  const expectedScore = calculateLoadScore(projected);
  assert.deepEqual(envelopeEndpoint.score, expectedScore);

  const expected = enumerateSubstitutes(
    projected,
    input.displayedBoundary,
    input.eligibleItemIndexes,
    proposedRemoved,
  );
  const actual = calculateRemovalSubstitutes(
    projected,
    input.displayedBoundary,
    input.eligibleItemIndexes,
    proposedRemoved,
  );

  assert.equal(envelopeEndpoint.minimumRelease.status, expected.status);
  assert.equal(
    envelopeEndpoint.minimumRelease.count ?? null,
    expected.minimumCount,
  );
  assert.equal(actual.status, expected.status);
  assert.equal(actual.minimumCount, expected.minimumCount);
  assert.equal(actual.projectedScore, expected.projectedScore);
  assert.deepEqual(actual.substitutes, expected.substitutes);

  return actual;
}

test("reproduces the five documented baseline examples before varying retention", () => {
  const examples = [
    [loadedTools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5"],
    [loadedTools(20, 300), { totalContext: 200_000 }, 17.5, "17.5"],
    [loadedTools(20, 900), { totalContext: 200_000 }, 32.5, "32.5"],
    [loadedTools(20, 300), { freeContext: 32_000 }, 56.875, "56.9"],
    [loadedTools(20, 900), { freeContext: 60_000 }, 85, "85"],
  ];

  for (const [items, capacity, raw, display] of examples) {
    const input = {
      items,
      ...capacity,
      displayedBoundary: 25,
      uncertainItemIndexes: [],
      eligibleItemIndexes: items.map((_, index) => index),
    };
    const snapshot = structuredClone(input);
    const envelope = calculateReleaseRetentionEnvelope(input);

    assert.equal(envelope.noneRetained.score.rawScore, raw);
    assert.equal(envelope.noneRetained.score.display, display);
    assert.equal(envelope.allRetained.score.rawScore, raw);
    assert.equal(envelope.allRetained.score.display, display);
    assert.deepEqual(input, snapshot);
  }

  // Now add an unloaded skill whose text may remain on the 200k baseline (32.5).
  const varied = {
    items: [
      ...loadedTools(20, 900),
      { kind: "skill", tokens: 1_000, loaded: false, inContext: false },
    ],
    totalContext: 200_000,
    displayedBoundary: 30,
    uncertainItemIndexes: [20],
    eligibleItemIndexes: [0, 1, 2],
  };
  const snapshot = structuredClone(varied);
  const envelope = calculateReleaseRetentionEnvelope(varied);

  assert.equal(envelope.noneRetained.score.display, "32.5");
  assert.equal(envelope.noneRetained.minimumRelease.status, "possible");
  assert.equal(envelope.noneRetained.minimumRelease.count, 2);

  assert.equal(envelope.allRetained.score.display, "34.3");
  assert.equal(envelope.allRetained.minimumRelease.status, "possible");
  assert.equal(envelope.allRetained.minimumRelease.count, 3);

  const noneResult = checkEndpoint(
    varied,
    false,
    envelope.noneRetained,
    [0, 1],
  );
  assert.deepEqual(noneResult.substitutes, [
    { removedIndex: 0, replacementIndexes: [2] },
    { removedIndex: 1, replacementIndexes: [2] },
  ]);

  const allResult = checkEndpoint(
    varied,
    true,
    envelope.allRetained,
    [0, 1, 2],
  );
  assert.deepEqual(allResult.substitutes, [
    { removedIndex: 0, replacementIndexes: [] },
    { removedIndex: 1, replacementIndexes: [] },
    { removedIndex: 2, replacementIndexes: [] },
  ]);
  assert.deepEqual(varied, snapshot);
});

test("retention leaves the minimum count unchanged but invalidates a formerly valid substitute", () => {
  // totalContext: 100, multiplier: 5 => score = 0.5 * itemCount + 2.5 * tokens.
  // Removing [0] (10 tokens):
  //   noneRetained: 2 items, 14 tokens => 1 + 35 = 36 (< 42)
  //   allRetained:  3 items, 16 tokens => 1.5 + 40 = 41.5 (< 42)
  // Replacing [0] with [1] (8 tokens):
  //   noneRetained: 2 items, 16 tokens => 1 + 40 = 41 (< 42, valid)
  //   allRetained:  3 items, 18 tokens => 1.5 + 45 = 46.5 (>= 42, invalidated)
  const input = {
    items: [
      ...tools([10, 8, 6]),
      { kind: "skill", tokens: 2, loaded: false, inContext: false },
    ],
    totalContext: 100,
    multiplier: 5,
    displayedBoundary: 42,
    uncertainItemIndexes: [3],
    eligibleItemIndexes: [0, 1, 2],
  };
  const snapshot = structuredClone(input);
  const envelope = calculateReleaseRetentionEnvelope(input);

  const noneResult = checkEndpoint(input, false, envelope.noneRetained, [0]);
  assert.deepEqual(noneResult, {
    status: "possible",
    minimumCount: 1,
    projectedScore: "36",
    substitutes: [{ removedIndex: 0, replacementIndexes: [1] }],
  });

  const allResult = checkEndpoint(input, true, envelope.allRetained, [0]);
  assert.deepEqual(allResult, {
    status: "possible",
    minimumCount: 1,
    projectedScore: "41.5",
    substitutes: [{ removedIndex: 0, replacementIndexes: [] }],
  });
  assert.deepEqual(input, snapshot);
});

test("handles ties at the rounded half-up boundary", () => {
  // With totalContext 100_000 and multiplier 5:
  //   9_784 tokens & 1 item => raw 24.96, displays "25" (not strictly below 25).
  //   Adding a 0-token retained skill adds +0.5 (itemCount), pushing raw to 25.46 -> "25.5".
  // At boundary 25.1:
  //   noneRetained: removing [0] displays "25" < 25.1 (1 can substitute for 0).
  //   allRetained:  removing [0] displays "25.5" >= 25.1 (must remove both [0, 1]).
  const input = {
    items: [
      ...tools([9_784, 9_784]),
      { kind: "skill", tokens: 0, loaded: false, inContext: false },
    ],
    totalContext: 100_000,
    multiplier: 5,
    displayedBoundary: 25.1,
    uncertainItemIndexes: [2],
    eligibleItemIndexes: [0, 1],
  };
  const envelope = calculateReleaseRetentionEnvelope(input);

  const noneResult = checkEndpoint(input, false, envelope.noneRetained, [0]);
  assert.deepEqual(noneResult, {
    status: "possible",
    minimumCount: 1,
    projectedScore: "25",
    substitutes: [{ removedIndex: 0, replacementIndexes: [1] }],
  });

  const allResult = checkEndpoint(input, true, envelope.allRetained, [0, 1]);
  assert.deepEqual(allResult, {
    status: "possible",
    minimumCount: 2,
    projectedScore: "0.5",
    substitutes: [
      { removedIndex: 0, replacementIndexes: [] },
      { removedIndex: 1, replacementIndexes: [] },
    ],
  });

  // Exact half-up tie: 49 zero-token items display "24.5" (< 25); retaining the 50th displays "25".
  const tie = {
    items: [
      ...loadedTools(49, 0),
      { kind: "skill", tokens: 0, loaded: false, inContext: false },
    ],
    totalContext: 100,
    displayedBoundary: 25,
    uncertainItemIndexes: [49],
    eligibleItemIndexes: [0, 1],
  };
  const tieEnvelope = calculateReleaseRetentionEnvelope(tie);
  assert.equal(tieEnvelope.noneRetained.score.display, "24.5");
  assert.equal(tieEnvelope.allRetained.score.display, "25");

  checkEndpoint(tie, false, tieEnvelope.noneRetained, []);
  const tieAll = checkEndpoint(tie, true, tieEnvelope.allRetained, [0]);
  assert.deepEqual(tieAll, {
    status: "possible",
    minimumCount: 1,
    projectedScore: "24.5",
    substitutes: [{ removedIndex: 0, replacementIndexes: [1] }],
  });
});

test("handles zero multiplier where only item count affects substitutions", () => {
  const input = {
    items: [
      ...tools([500, 10, 1]),
      { kind: "skill", tokens: 900, loaded: false, inContext: false },
    ],
    totalContext: 1_000,
    multiplier: 0,
    displayedBoundary: 1.5,
    uncertainItemIndexes: [3],
    eligibleItemIndexes: [0, 1, 2],
  };
  const envelope = calculateReleaseRetentionEnvelope(input);

  // noneRetained: 3 items => "1.5" (need to remove 1; all kept items substitute equally).
  const noneResult = checkEndpoint(input, false, envelope.noneRetained, [0]);
  assert.deepEqual(noneResult, {
    status: "possible",
    minimumCount: 1,
    projectedScore: "1",
    substitutes: [{ removedIndex: 0, replacementIndexes: [1, 2] }],
  });

  // allRetained: 4 items => "2" (need to remove 2; remaining kept item substitutes for either).
  const allResult = checkEndpoint(input, true, envelope.allRetained, [0, 1]);
  assert.deepEqual(allResult, {
    status: "possible",
    minimumCount: 2,
    projectedScore: "1",
    substitutes: [
      { removedIndex: 0, replacementIndexes: [2] },
      { removedIndex: 1, replacementIndexes: [2] },
    ],
  });
});

test("excludes hidden code-mode definitions from counts and substitution sets", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 10, loaded: true },
      { kind: "tool", tokens: 8, loaded: true },
      { kind: "tool", tokens: 1_000, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 2, loaded: false, inContext: false },
      {
        kind: "tool",
        tokens: 500,
        loaded: false,
        resident: true,
        definitionInContext: false,
      },
    ],
    freeContext: 100,
    multiplier: 5,
    displayedBoundary: 26,
    uncertainItemIndexes: [3, 4],
    eligibleItemIndexes: [0, 1, 2],
  };
  const snapshot = structuredClone(input);
  const envelope = calculateReleaseRetentionEnvelope(input);

  // Hidden tool (index 2) and hidden resident tool (index 4) never count.
  assert.equal(envelope.noneRetained.score.itemCount, 2);
  assert.equal(envelope.noneRetained.score.tokensUsed, 18);
  assert.equal(envelope.allRetained.score.itemCount, 3);
  assert.equal(envelope.allRetained.score.tokensUsed, 20);

  // noneRetained: removing [0] leaves 1 item, 8 tokens => 20.5 (< 26); [1] gives 25.5 (< 26).
  const noneResult = checkEndpoint(input, false, envelope.noneRetained, [0]);
  assert.deepEqual(noneResult, {
    status: "possible",
    minimumCount: 1,
    projectedScore: "20.5",
    substitutes: [{ removedIndex: 0, replacementIndexes: [1] }],
  });

  // allRetained: removing [0] leaves 2 items, 10 tokens => 26 (>= 26), must remove [0, 1].
  const allResult = checkEndpoint(input, true, envelope.allRetained, [0, 1]);
  assert.deepEqual(allResult, {
    status: "possible",
    minimumCount: 2,
    projectedScore: "5.5",
    substitutes: [
      { removedIndex: 0, replacementIndexes: [] },
      { removedIndex: 1, replacementIndexes: [] },
    ],
  });

  // Proposing a hidden-definition item as removed is rejected without mutating input.
  assert.throws(
    () =>
      calculateRemovalSubstitutes(
        projectEndpointInput(input, false),
        input.displayedBoundary,
        input.eligibleItemIndexes,
        [2],
      ),
    RangeError,
  );
  assert.deepEqual(input, snapshot);
});

test("reports unknown capacity cleanly at both retention endpoints", () => {
  const noCapacity = {
    items: [
      ...tools([10, 8]),
      { kind: "skill", tokens: 2, loaded: false, inContext: false },
    ],
    displayedBoundary: 10,
    uncertainItemIndexes: [2],
    eligibleItemIndexes: [0, 1],
  };
  const envelope = calculateReleaseRetentionEnvelope(noCapacity);
  const expected = {
    status: "unknown",
    minimumCount: null,
    projectedScore: "unknown",
    substitutes: [],
  };
  assert.deepEqual(
    checkEndpoint(noCapacity, false, envelope.noneRetained, []),
    expected,
  );
  assert.deepEqual(
    checkEndpoint(noCapacity, true, envelope.allRetained, []),
    expected,
  );

  const zeroFree = {
    items: [
      ...tools([10]),
      { kind: "skill", tokens: 5, loaded: false, inContext: false },
    ],
    freeContext: 0,
    displayedBoundary: 10,
    uncertainItemIndexes: [1],
    eligibleItemIndexes: [0],
  };
  const zeroEnvelope = calculateReleaseRetentionEnvelope(zeroFree);
  assert.deepEqual(
    checkEndpoint(zeroFree, false, zeroEnvelope.noneRetained, []),
    expected,
  );
  assert.deepEqual(
    checkEndpoint(zeroFree, true, zeroEnvelope.allRetained, []),
    expected,
  );
});
