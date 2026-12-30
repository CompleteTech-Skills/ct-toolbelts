import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateSizeErrorConcentration } from "../packages/core/src/estimate-size-error-concentration.ts";

test("empty input reports no-evidence distinct from zero error", () => {
  const result = summarizeEstimateSizeErrorConcentration([]);

  assert.deepEqual(result, {
    status: "no-evidence",
    observationCount: 0,
    measuredObservationCount: 0,
    unmeasuredObservationCount: 0,
    itemCount: 0,
    measuredItemCount: 0,
    unmeasuredItemCount: 0,
    partiallyUnmeasuredItemCount: 0,
    zeroErrorItemCount: 0,
    positiveErrorItemCount: 0,
    totalAbsoluteError: 0,
    halfErrorThreshold: null,
    minItemsForHalfError: null,
    topItemsForHalfError: [],
    topItemsAbsoluteError: 0,
    topItemsErrorShare: null,
    cutoffTie: null,
    items: [],
  });
});

test("missing-only observations report no-evidence while measured zero reports zero-error", () => {
  const unmeasuredOnly = summarizeEstimateSizeErrorConcentration([
    {
      id: "synthetic-skill-missing-null",
      source: "synthetic:alpha",
      context: "abcdefgh", // 2
      measuredTokens: null,
    },
    {
      id: "synthetic-skill-missing-undef",
      source: "synthetic:alpha",
      context: "abcd", // 1
      measuredTokens: undefined,
    },
  ]);

  assert.equal(unmeasuredOnly.status, "no-evidence");
  assert.equal(unmeasuredOnly.measuredObservationCount, 0);
  assert.equal(unmeasuredOnly.unmeasuredObservationCount, 2);
  assert.equal(unmeasuredOnly.measuredItemCount, 0);
  assert.equal(unmeasuredOnly.unmeasuredItemCount, 2);
  assert.equal(unmeasuredOnly.halfErrorThreshold, null);
  assert.equal(unmeasuredOnly.minItemsForHalfError, null);
  assert.equal(unmeasuredOnly.cutoffTie, null);

  for (const item of unmeasuredOnly.items) {
    assert.equal(item.status, "no-evidence");
    assert.equal(item.totalSignedError, null);
    assert.equal(item.totalAbsoluteError, null);
    assert.equal(item.meanSignedError, null);
    assert.equal(item.meanAbsoluteError, null);
    assert.equal(item.errorShare, null);
  }

  const zeroError = summarizeEstimateSizeErrorConcentration([
    {
      id: "synthetic-empty-tool",
      source: "synthetic:alpha",
      context: "", // 0
      measuredTokens: 0, // measured zero, NOT missing
    },
    {
      id: "synthetic-exact-tool",
      source: "synthetic:alpha",
      context: "abcd", // 1
      measuredTokens: 1, // exact match
    },
  ]);

  assert.equal(zeroError.status, "zero-error");
  assert.equal(zeroError.measuredObservationCount, 2);
  assert.equal(zeroError.unmeasuredObservationCount, 0);
  assert.equal(zeroError.measuredItemCount, 2);
  assert.equal(zeroError.unmeasuredItemCount, 0);
  assert.equal(zeroError.zeroErrorItemCount, 2);
  assert.equal(zeroError.positiveErrorItemCount, 0);
  assert.equal(zeroError.totalAbsoluteError, 0);
  assert.equal(zeroError.halfErrorThreshold, 0);
  assert.equal(zeroError.minItemsForHalfError, 0);
  assert.deepEqual(zeroError.topItemsForHalfError, []);
  assert.equal(zeroError.cutoffTie, null);

  for (const item of zeroError.items) {
    assert.equal(item.status, "zero-error");
    assert.equal(Object.is(item.totalSignedError, 0), true);
    assert.equal(Object.is(item.totalAbsoluteError, 0), true);
    assert.equal(Object.is(item.meanSignedError, 0), true);
    assert.equal(Object.is(item.meanAbsoluteError, 0), true);
    assert.equal(item.errorShare, null);
  }
});

test("one frequently expanded skill dominates total absolute error across distinct contexts", () => {
  const result = summarizeEstimateSizeErrorConcentration([
    // Repeated skill measured 4 times with different observed contexts (errors: 3 + 3 + 3 + 3 = 12)
    {
      id: "synthetic-expanded-skill",
      source: "synthetic:session",
      context: "a".repeat(20), // est 5
      measuredTokens: 2, // abs 3
    },
    {
      id: "synthetic-expanded-skill",
      source: "synthetic:session",
      context: "b".repeat(24), // est 6
      measuredTokens: 3, // abs 3
    },
    {
      id: "synthetic-expanded-skill",
      source: "synthetic:session",
      context: "c".repeat(28), // est 7
      measuredTokens: 4, // abs 3
    },
    {
      id: "synthetic-expanded-skill",
      source: "synthetic:session",
      context: "d".repeat(32), // est 8
      measuredTokens: 5, // abs 3
    },
    // Six other distinct tools each with abs error 1 (total 6)
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `synthetic-tool-${i + 1}`,
      source: "synthetic:session",
      context: "abcd", // est 1
      measuredTokens: 2, // abs 1
    })),
  ]);

  assert.equal(result.status, "measured-error");
  assert.equal(result.observationCount, 10);
  assert.equal(result.measuredObservationCount, 10);
  assert.equal(result.itemCount, 7);
  assert.equal(result.totalAbsoluteError, 18);
  assert.equal(result.halfErrorThreshold, 9);
  assert.equal(result.minItemsForHalfError, 1);
  assert.deepEqual(result.topItemsForHalfError, [
    { source: "synthetic:session", id: "synthetic-expanded-skill" },
  ]);
  assert.equal(result.topItemsAbsoluteError, 12);
  assert.equal(result.topItemsErrorShare, 12 / 18);
  assert.deepEqual(result.cutoffTie, {
    ambiguous: false,
    cutoffAbsoluteError: 12,
    strictlyAboveCutoffCount: 0,
    requiredFromTierCount: 1,
    itemsAtCutoff: [
      { source: "synthetic:session", id: "synthetic-expanded-skill" },
    ],
  });

  const skill = result.items[0];
  assert.equal(skill.id, "synthetic-expanded-skill");
  assert.equal(skill.observationCount, 4);
  assert.equal(skill.measuredCount, 4);
  assert.equal(skill.distinctContextCount, 4);
  assert.equal(skill.totalAbsoluteError, 12);
  assert.equal(skill.meanAbsoluteError, 3);
  assert.equal(skill.errorShare, 12 / 18);
});

test("many small tool errors spread concentration across half the items", () => {
  const result = summarizeEstimateSizeErrorConcentration(
    Array.from({ length: 10 }, (_, i) => ({
      id: `synthetic-small-tool-${String(i + 1).padStart(2, "0")}`,
      source: "synthetic:tools",
      context: "abcd", // est 1
      measuredTokens: 2, // signed -1, abs 1
    })),
  );

  assert.equal(result.status, "measured-error");
  assert.equal(result.itemCount, 10);
  assert.equal(result.totalAbsoluteError, 10);
  assert.equal(result.halfErrorThreshold, 5);
  assert.equal(result.minItemsForHalfError, 5);
  assert.equal(result.topItemsAbsoluteError, 5);
  assert.equal(result.topItemsErrorShare, 0.5);
  assert.equal(result.cutoffTie?.ambiguous, true);
  assert.equal(result.cutoffTie?.cutoffAbsoluteError, 1);
  assert.equal(result.cutoffTie?.strictlyAboveCutoffCount, 0);
  assert.equal(result.cutoffTie?.requiredFromTierCount, 5);
  assert.equal(result.cutoffTie?.itemsAtCutoff.length, 10);
});

test("opposing signed errors inside one item still contribute to absolute error", () => {
  const result = summarizeEstimateSizeErrorConcentration([
    {
      id: "synthetic-oscillating-skill",
      source: "synthetic:mixed",
      context: "a".repeat(20), // est 5
      measuredTokens: 1, // signed +4, abs 4
    },
    {
      id: "synthetic-oscillating-skill",
      source: "synthetic:mixed",
      context: "abcd", // est 1
      measuredTokens: 5, // signed -4, abs 4
    },
    {
      id: "synthetic-steady-tool",
      source: "synthetic:mixed",
      context: "abcd", // est 1
      measuredTokens: 3, // signed -2, abs 2
    },
  ]);

  assert.equal(result.totalAbsoluteError, 10);
  assert.equal(result.minItemsForHalfError, 1);
  assert.deepEqual(result.topItemsForHalfError, [
    { source: "synthetic:mixed", id: "synthetic-oscillating-skill" },
  ]);

  const oscillating = result.items[0];
  assert.equal(Object.is(oscillating.totalSignedError, 0), true);
  assert.equal(Object.is(oscillating.meanSignedError, 0), true);
  assert.equal(oscillating.totalAbsoluteError, 8);
  assert.equal(oscillating.meanAbsoluteError, 4);
  assert.equal(oscillating.errorShare, 0.8);
});

test("handles ambiguous and unambiguous ties at the half-error cutoff", () => {
  // Ambiguous tie: A(4), B(4) -> total 8, half 4, either alone reaches half
  const ambiguous = summarizeEstimateSizeErrorConcentration([
    {
      id: "synthetic-b",
      source: "synthetic:tie",
      context: "a".repeat(20), // est 5
      measuredTokens: 1, // abs 4
    },
    {
      id: "synthetic-a",
      source: "synthetic:tie",
      context: "a".repeat(20), // est 5
      measuredTokens: 1, // abs 4
    },
  ]);

  assert.equal(ambiguous.totalAbsoluteError, 8);
  assert.equal(ambiguous.minItemsForHalfError, 1);
  assert.deepEqual(ambiguous.topItemsForHalfError, [
    { source: "synthetic:tie", id: "synthetic-a" },
  ]);
  assert.deepEqual(ambiguous.cutoffTie, {
    ambiguous: true,
    cutoffAbsoluteError: 4,
    strictlyAboveCutoffCount: 0,
    requiredFromTierCount: 1,
    itemsAtCutoff: [
      { source: "synthetic:tie", id: "synthetic-a" },
      { source: "synthetic:tie", id: "synthetic-b" },
    ],
  });

  // Unambiguous tie tier: A(4), B(4), C(2) -> total 10, half 5, BOTH A and B are required
  const unambiguous = summarizeEstimateSizeErrorConcentration([
    {
      id: "synthetic-c",
      source: "synthetic:tie",
      context: "a".repeat(12), // est 3
      measuredTokens: 1, // abs 2
    },
    {
      id: "synthetic-b",
      source: "synthetic:tie",
      context: "a".repeat(20), // est 5
      measuredTokens: 1, // abs 4
    },
    {
      id: "synthetic-a",
      source: "synthetic:tie",
      context: "a".repeat(20), // est 5
      measuredTokens: 1, // abs 4
    },
  ]);

  assert.equal(unambiguous.totalAbsoluteError, 10);
  assert.equal(unambiguous.minItemsForHalfError, 2);
  assert.deepEqual(unambiguous.topItemsForHalfError, [
    { source: "synthetic:tie", id: "synthetic-a" },
    { source: "synthetic:tie", id: "synthetic-b" },
  ]);
  assert.deepEqual(unambiguous.cutoffTie, {
    ambiguous: false,
    cutoffAbsoluteError: 4,
    strictlyAboveCutoffCount: 0,
    requiredFromTierCount: 2,
    itemsAtCutoff: [
      { source: "synthetic:tie", id: "synthetic-a" },
      { source: "synthetic:tie", id: "synthetic-b" },
    ],
  });
});

test("reordering observations produces identical results and separates items by source", () => {
  const forward = [
    {
      id: "synthetic-shared",
      source: "synthetic:alpha",
      context: "a".repeat(20), // est 5
      measuredTokens: 1, // abs 4
    },
    {
      id: "synthetic-shared",
      source: "synthetic:beta",
      context: "a".repeat(12), // est 3
      measuredTokens: 1, // abs 2
    },
    {
      id: "synthetic-partial",
      source: "synthetic:alpha",
      context: "a".repeat(16), // est 4
      measuredTokens: null,
    },
    {
      id: "synthetic-partial",
      source: "synthetic:alpha",
      context: "a".repeat(12), // est 3
      measuredTokens: 1, // abs 2
    },
    {
      id: "synthetic-never-measured",
      source: "synthetic:beta",
      context: "a".repeat(40), // est 10
      measuredTokens: undefined,
    },
  ];

  const reversed = [...forward].reverse();

  const summaryA = summarizeEstimateSizeErrorConcentration(forward);
  const summaryB = summarizeEstimateSizeErrorConcentration(reversed);

  assert.deepEqual(summaryA, summaryB);
  assert.equal(summaryA.itemCount, 4);
  assert.equal(summaryA.measuredItemCount, 3);
  assert.equal(summaryA.unmeasuredItemCount, 1);
  assert.equal(summaryA.partiallyUnmeasuredItemCount, 1);
  assert.equal(summaryA.unmeasuredObservationCount, 2);
  assert.equal(summaryA.totalAbsoluteError, 8);
  assert.equal(summaryA.minItemsForHalfError, 1);
});

test("never includes supplied context text in returned summary or error messages", () => {
  const sentinel = "SYNTHETIC_SECRET_CONTEXT_MARKER_9876";
  const result = summarizeEstimateSizeErrorConcentration([
    {
      id: "synthetic-tool",
      source: "synthetic:alpha",
      context: sentinel,
      measuredTokens: 2,
    },
  ]);

  assert.equal(JSON.stringify(result).includes(sentinel), false);

  assert.throws(
    () =>
      summarizeEstimateSizeErrorConcentration([
        {
          id: "synthetic-bad",
          source: "synthetic:alpha",
          context: sentinel,
          measuredTokens: -1,
        },
      ]),
    (error) => error instanceof RangeError && !error.message.includes(sentinel),
  );
});
