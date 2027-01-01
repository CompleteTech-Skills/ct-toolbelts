import test from "node:test";
import assert from "node:assert/strict";
import { estimateMeasuredSizeTies } from "../packages/core/src/estimate-measured-size-ties.ts";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Exhaustive quadratic reference strictly for small synthetic inputs.
 * Mirrors the original specification: source-local estimate groups, distinct
 * item IDs only, earliest original (left, right) index pair for largest diff.
 */
function referenceEstimateMeasuredSizeTies(observations) {
  const comparisons = compareItemEstimates(observations);
  const groups = new Map();

  comparisons.items.forEach((comparison, observationIndex) => {
    const key = JSON.stringify([comparison.source, comparison.estimatedTokens]);
    let group = groups.get(key);
    if (!group) {
      group = {
        source: comparison.source,
        estimatedTokens: comparison.estimatedTokens,
        observations: [],
        itemIds: new Set(),
      };
      groups.set(key, group);
    }
    group.itemIds.add(comparison.id);
    group.observations.push({
      itemId: comparison.id,
      observationIndex,
      measuredTokens:
        comparison.status === "measured" ? comparison.measuredTokens : null,
    });
  });

  return [...groups.values()]
    .sort(
      (left, right) =>
        compareText(left.source, right.source) ||
        left.estimatedTokens - right.estimatedTokens,
    )
    .map((group) => {
      let equalMeasuredPairCount = 0;
      let unequalMeasuredPairCount = 0;
      let unresolvedPairCount = 0;
      let largestMeasuredDifference = null;

      for (let i = 0; i < group.observations.length; i += 1) {
        const left = group.observations[i];
        for (let j = i + 1; j < group.observations.length; j += 1) {
          const right = group.observations[j];
          if (left.itemId === right.itemId) continue;
          if (left.measuredTokens === null || right.measuredTokens === null) {
            unresolvedPairCount += 1;
            continue;
          }

          const difference = Math.abs(
            left.measuredTokens - right.measuredTokens,
          );
          if (difference === 0) equalMeasuredPairCount += 1;
          else unequalMeasuredPairCount += 1;

          if (
            largestMeasuredDifference === null ||
            difference > largestMeasuredDifference.difference
          ) {
            largestMeasuredDifference = {
              difference,
              leftItemId: left.itemId,
              rightItemId: right.itemId,
              leftObservationIndex: left.observationIndex,
              rightObservationIndex: right.observationIndex,
            };
          }
        }
      }

      return {
        source: group.source,
        estimatedTokens: group.estimatedTokens,
        observationCount: group.observations.length,
        distinctItemCount: group.itemIds.size,
        equalMeasuredPairCount,
        unequalMeasuredPairCount,
        unresolvedPairCount,
        largestMeasuredDifference,
      };
    });
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function shuffle(items, rng) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

test("matches exhaustive reference across repeated IDs, unknown readings, multiple sources, and orders", () => {
  const baseFixtures = [
    [
      {
        id: "alpha",
        source: "synthetic:group-a",
        context: "abcd",
        measuredTokens: 0,
      },
      {
        id: "alpha",
        source: "synthetic:group-a",
        context: "wxyz",
        measuredTokens: 10,
      },
      {
        id: "beta",
        source: "synthetic:group-a",
        context: "1234",
        measuredTokens: 0,
      },
      {
        id: "gamma",
        source: "synthetic:group-a",
        context: "5678",
        measuredTokens: 10,
      },
      { id: "alpha", source: "synthetic:group-a", context: "mnop" },
      {
        id: "delta",
        source: "synthetic:group-a",
        context: "qrst",
        measuredTokens: null,
      },
      {
        id: "beta",
        source: "synthetic:group-b",
        context: "abcd",
        measuredTokens: 3,
      },
      {
        id: "beta",
        source: "synthetic:group-b",
        context: "efgh",
        measuredTokens: 3,
      },
      {
        id: "alpha",
        source: "synthetic:group-b",
        context: "ijkl",
        measuredTokens: 3,
      },
      {
        id: "gamma",
        source: "synthetic:group-b",
        context: "12345",
        measuredTokens: 2,
      },
      {
        id: "delta",
        source: "synthetic:group-b",
        context: "67890",
        measuredTokens: 8,
      },
    ],
    [
      {
        id: "solo",
        source: "synthetic:single-owner-extremes",
        context: "aaaa",
        measuredTokens: 0,
      },
      {
        id: "solo",
        source: "synthetic:single-owner-extremes",
        context: "bbbb",
        measuredTokens: 20,
      },
      {
        id: "inner-a",
        source: "synthetic:single-owner-extremes",
        context: "cccc",
        measuredTokens: 4,
      },
      {
        id: "inner-b",
        source: "synthetic:single-owner-extremes",
        context: "dddd",
        measuredTokens: 16,
      },
      {
        id: "inner-c",
        source: "synthetic:single-owner-extremes",
        context: "eeee",
        measuredTokens: 4,
      },
      {
        id: "inner-d",
        source: "synthetic:single-owner-extremes",
        context: "ffff",
        measuredTokens: 16,
      },
    ],
    [
      {
        id: "only",
        source: "synthetic:single-id",
        context: "abcd",
        measuredTokens: 1,
      },
      {
        id: "only",
        source: "synthetic:single-id",
        context: "efgh",
        measuredTokens: 9,
      },
      { id: "other", source: "synthetic:single-id", context: "ijkl" },
    ],
  ];

  const rng = makeRng(20270101);
  for (const fixture of baseFixtures) {
    assert.deepEqual(
      estimateMeasuredSizeTies(fixture),
      referenceEstimateMeasuredSizeTies(fixture),
    );
    const reversed = fixture.slice().reverse();
    assert.deepEqual(
      estimateMeasuredSizeTies(reversed),
      referenceEstimateMeasuredSizeTies(reversed),
    );
    for (let trial = 0; trial < 10; trial += 1) {
      const permuted = shuffle(fixture, rng);
      assert.deepEqual(
        estimateMeasuredSizeTies(permuted),
        referenceEstimateMeasuredSizeTies(permuted),
      );
    }
  }

  const sources = ["synthetic:s1", "synthetic:s2"];
  const contexts = ["", "a", "abcd", "abcde"];
  const ids = ["i1", "i2", "i3", "i4", "i5"];
  const readings = [null, undefined, 0, 1, 2, 5, 10];

  for (let trial = 0; trial < 80; trial += 1) {
    const length = Math.floor(rng() * 14);
    const observations = Array.from({ length }, () => {
      const measuredTokens = readings[Math.floor(rng() * readings.length)];
      const entry = {
        id: ids[Math.floor(rng() * ids.length)],
        source: sources[Math.floor(rng() * sources.length)],
        context: contexts[Math.floor(rng() * contexts.length)],
      };
      if (measuredTokens !== undefined) entry.measuredTokens = measuredTokens;
      return entry;
    });
    assert.deepEqual(
      estimateMeasuredSizeTies(observations),
      referenceEstimateMeasuredSizeTies(observations),
    );
  }
});

test("preserves earliest original index pair for ties at zero and non-zero differences", () => {
  const zeroTie = estimateMeasuredSizeTies([
    { id: "x", source: "synthetic:zero", context: "aaaa", measuredTokens: 7 },
    { id: "x", source: "synthetic:zero", context: "bbbb", measuredTokens: 7 },
    { id: "y", source: "synthetic:zero", context: "cccc", measuredTokens: 7 },
    { id: "z", source: "synthetic:zero", context: "dddd", measuredTokens: 7 },
  ]);

  assert.deepEqual(zeroTie, [
    {
      source: "synthetic:zero",
      estimatedTokens: 1,
      observationCount: 4,
      distinctItemCount: 3,
      equalMeasuredPairCount: 5,
      unequalMeasuredPairCount: 0,
      unresolvedPairCount: 0,
      largestMeasuredDifference: {
        difference: 0,
        leftItemId: "x",
        rightItemId: "y",
        leftObservationIndex: 0,
        rightObservationIndex: 2,
      },
    },
  ]);

  const singleOwnerTie = estimateMeasuredSizeTies([
    { id: "a", source: "synthetic:owner", context: "aaaa", measuredTokens: 2 },
    { id: "b", source: "synthetic:owner", context: "bbbb", measuredTokens: 18 },
    { id: "a", source: "synthetic:owner", context: "cccc", measuredTokens: 20 },
    { id: "c", source: "synthetic:owner", context: "dddd", measuredTokens: 4 },
    { id: "d", source: "synthetic:owner", context: "eeee", measuredTokens: 18 },
    { id: "a", source: "synthetic:owner", context: "ffff", measuredTokens: 2 },
    { id: "e", source: "synthetic:owner", context: "gggg", measuredTokens: 4 },
  ]);

  assert.deepEqual(singleOwnerTie[0].largestMeasuredDifference, {
    difference: 16,
    leftItemId: "a",
    rightItemId: "b",
    leftObservationIndex: 0,
    rightObservationIndex: 1,
  });

  const singleOwnerMaxFirst = estimateMeasuredSizeTies([
    {
      id: "a",
      source: "synthetic:owner2",
      context: "aaaa",
      measuredTokens: 20,
    },
    { id: "b", source: "synthetic:owner2", context: "bbbb", measuredTokens: 4 },
    {
      id: "c",
      source: "synthetic:owner2",
      context: "cccc",
      measuredTokens: 18,
    },
    { id: "a", source: "synthetic:owner2", context: "dddd", measuredTokens: 2 },
  ]);

  assert.deepEqual(singleOwnerMaxFirst[0].largestMeasuredDifference, {
    difference: 16,
    leftItemId: "a",
    rightItemId: "b",
    leftObservationIndex: 0,
    rightObservationIndex: 1,
  });
});

test("computes analytically known counts for a large uniform synthetic group", () => {
  // 6,000 items, each with 2 observations sharing rounded estimate 1:
  // - 1,500 items: two measured readings of 0
  // - 1,500 items: one measured reading of 0 and one measured reading of 3
  // - 1,500 items: two measured readings of 3
  // - 1,500 items: one measured reading of 0 and one unknown reading
  // Total observations N = 12,000; distinct items D = 6,000.
  // Same-item pairs excluded = 6,000 (one per item).
  // Value 0 count = 3,000 + 1,500 + 1,500 = 6,000 (1,500 items have two 0s).
  // Value 3 count = 1,500 + 3,000 = 4,500 (1,500 items have two 3s).
  // Unknown count = 1,500 (all on distinct items).
  const itemsPerBucket = 1500;
  const observations = [];

  for (let i = 0; i < itemsPerBucket; i += 1) {
    const id = `synthetic-both-zero-${i}`;
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "abcd",
      measuredTokens: 0,
    });
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "efgh",
      measuredTokens: 0,
    });
  }
  for (let i = 0; i < itemsPerBucket; i += 1) {
    const id = `synthetic-mixed-${i}`;
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "abcd",
      measuredTokens: 0,
    });
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "efgh",
      measuredTokens: 3,
    });
  }
  for (let i = 0; i < itemsPerBucket; i += 1) {
    const id = `synthetic-both-three-${i}`;
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "abcd",
      measuredTokens: 3,
    });
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "efgh",
      measuredTokens: 3,
    });
  }
  for (let i = 0; i < itemsPerBucket; i += 1) {
    const id = `synthetic-unknown-${i}`;
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "abcd",
      measuredTokens: 0,
    });
    observations.push({
      id,
      source: "synthetic:large-uniform",
      context: "efgh",
    });
  }

  const choose2 = (n) => (n * (n - 1)) / 2;
  const zeroCount = 4 * itemsPerBucket;
  const threeCount = 3 * itemsPerBucket;
  const unknownCount = itemsPerBucket;
  const totalCount = zeroCount + threeCount + unknownCount;
  const expectedEqual =
    choose2(zeroCount) -
    itemsPerBucket +
    (choose2(threeCount) - itemsPerBucket);
  const expectedUnequal = zeroCount * threeCount - itemsPerBucket;
  const expectedUnresolved =
    choose2(unknownCount) +
    unknownCount * (zeroCount + threeCount) -
    itemsPerBucket;

  assert.equal(
    expectedEqual + expectedUnequal + expectedUnresolved,
    choose2(totalCount) - 4 * itemsPerBucket,
  );

  const result = estimateMeasuredSizeTies(observations);
  assert.deepEqual(result, [
    {
      source: "synthetic:large-uniform",
      estimatedTokens: 1,
      observationCount: totalCount,
      distinctItemCount: 4 * itemsPerBucket,
      equalMeasuredPairCount: expectedEqual,
      unequalMeasuredPairCount: expectedUnequal,
      unresolvedPairCount: expectedUnresolved,
      largestMeasuredDifference: {
        difference: 3,
        leftItemId: "synthetic-both-zero-0",
        rightItemId: "synthetic-mixed-0",
        leftObservationIndex: 0,
        rightObservationIndex: 2 * itemsPerBucket + 1,
      },
    },
  ]);
});
