import test from "node:test";
import assert from "node:assert/strict";
import { evaluateEstimateSelectionCostRegret } from "../packages/core/src/estimate-selection-cost-regret.ts";

const sample = (id, context, measuredTokens) => ({
  id,
  context,
  measuredTokens,
  source: `synthetic:${id}`,
});

test("exact agreement yields zero regret and identical remaining totals", () => {
  const result = evaluateEstimateSelectionCostRegret(
    [
      sample("tiny", "a", 1),
      sample("small", "abcde", 5),
      sample("medium", "abcdefghi", 10),
      sample("large", "abcdefghijklm", 20),
    ],
    2,
  );

  assert.deepEqual(result, {
    status: "complete",
    itemCount: 4,
    measuredCount: 4,
    unknownCount: 0,
    unknownIds: [],
    removeCount: 2,
    totalMeasuredTokens: 36,
    optimalFreedTokens: 30,
    optimalRemainingTokens: 6,
    estimatedFreedTokens: { min: 30, max: 30 },
    estimatedRemainingTokens: { min: 6, max: 6 },
    regretTokens: { min: 0, max: 0 },
    tieCrossesCutoff: false,
    cutoffEstimatedTokens: 3,
    tiedSlots: 1,
    lockedInIds: ["large"],
    tiedAtCutoffIds: ["medium"],
  });
});

test("reversed rankings report exact extra tokens left in context", () => {
  const result = evaluateEstimateSelectionCostRegret(
    [
      sample("actual-big-1", "a", 50),
      sample("actual-big-2", "abcde", 40),
      sample("actual-small-1", "abcdefghijklm", 2),
      sample("actual-small-2", "abcdefghijklmnopq", 1),
    ],
    2,
  );

  assert.equal(result.status, "complete");
  assert.equal(result.totalMeasuredTokens, 93);
  assert.equal(result.optimalFreedTokens, 90);
  assert.equal(result.optimalRemainingTokens, 3);
  assert.deepEqual(result.estimatedFreedTokens, { min: 3, max: 3 });
  assert.deepEqual(result.estimatedRemainingTokens, { min: 90, max: 90 });
  assert.deepEqual(result.regretTokens, { min: 87, max: 87 });
  assert.equal(result.tieCrossesCutoff, false);
  assert.deepEqual(result.lockedInIds, ["actual-small-2"]);
  assert.deepEqual(result.tiedAtCutoffIds, ["actual-small-1"]);
});

test("ties crossing the cutoff show min/max range and are invariant to row order", () => {
  const inventory = [
    sample("locked", "abcdefghijklmnop", 30), // est 4
    sample("tie-low", "abcdefgh", 2), // est 2
    sample("tie-mid", "abcdefg", 10), // est 2
    sample("tie-high", "abcde", 20), // est 2
    sample("below", "a", 1), // est 1
  ];

  // Selecting k=2: "locked" is always picked; 1 of the 3 tied items (est 2) is picked.
  const forward = evaluateEstimateSelectionCostRegret(inventory, 2);
  const reversed = evaluateEstimateSelectionCostRegret(
    [...inventory].reverse(),
    2,
  );

  assert.deepEqual(forward, reversed);
  assert.deepEqual(forward, {
    status: "complete",
    itemCount: 5,
    measuredCount: 5,
    unknownCount: 0,
    unknownIds: [],
    removeCount: 2,
    totalMeasuredTokens: 63,
    optimalFreedTokens: 50,
    optimalRemainingTokens: 13,
    estimatedFreedTokens: { min: 32, max: 50 },
    estimatedRemainingTokens: { min: 13, max: 31 },
    regretTokens: { min: 0, max: 18 },
    tieCrossesCutoff: true,
    cutoffEstimatedTokens: 2,
    tiedSlots: 1,
    lockedInIds: ["locked"],
    tiedAtCutoffIds: ["tie-high", "tie-low", "tie-mid"],
  });

  // Selecting k=3: "locked" + 2 of the 3 tied items.
  const pickThree = evaluateEstimateSelectionCostRegret(inventory, 3);
  assert.equal(pickThree.tieCrossesCutoff, true);
  assert.equal(pickThree.tiedSlots, 2);
  assert.equal(pickThree.optimalFreedTokens, 60);
  assert.deepEqual(pickThree.estimatedFreedTokens, { min: 42, max: 60 });
  assert.deepEqual(pickThree.regretTokens, { min: 0, max: 18 });
});

test("ties that stay entirely inside the cutoff do not report tieCrossesCutoff", () => {
  const result = evaluateEstimateSelectionCostRegret(
    [
      sample("tie-a", "abcd", 12), // est 1
      sample("tie-b", "a", 3), // est 1
      sample("below", "", 1), // est 0
    ],
    2,
  );

  assert.equal(result.status, "complete");
  assert.equal(result.tieCrossesCutoff, false);
  assert.equal(result.cutoffEstimatedTokens, 1);
  assert.equal(result.tiedSlots, 2);
  assert.deepEqual(result.lockedInIds, []);
  assert.deepEqual(result.tiedAtCutoffIds, ["tie-a", "tie-b"]);
  assert.deepEqual(result.estimatedFreedTokens, { min: 15, max: 15 });
  assert.deepEqual(result.regretTokens, { min: 0, max: 0 });
});

test("tie where locked-in item is smaller than an unpicked item produces strictly positive min regret", () => {
  const result = evaluateEstimateSelectionCostRegret(
    [
      sample("locked-small", "abcdefghijkl", 1), // est 3
      sample("tie-a", "abcd", 5), // est 1
      sample("tie-b", "a", 8), // est 1
      sample("below-huge", "", 40), // est 0
    ],
    2,
  );

  assert.equal(result.status, "complete");
  assert.equal(result.optimalFreedTokens, 48); // below-huge (40) + tie-b (8)
  assert.deepEqual(result.estimatedFreedTokens, { min: 6, max: 9 });
  assert.deepEqual(result.regretTokens, { min: 39, max: 42 });
  assert.equal(result.tieCrossesCutoff, true);
});

test("retains per-item Unicode code point rounding from compareItemEstimates", () => {
  // 4 astral emoji = 4 code points (8 UTF-16 code units) -> estimateItemSize = ceil(4/4) = 1.
  // 5 ASCII chars = 5 code points -> estimateItemSize = ceil(5/4) = 2.
  const result = evaluateEstimateSelectionCostRegret(
    [sample("emoji", "😀😀😀😀", 50), sample("ascii", "abcde", 5)],
    1,
  );

  assert.equal(result.status, "complete");
  assert.equal(result.cutoffEstimatedTokens, 2);
  assert.equal(result.tieCrossesCutoff, false);
  assert.deepEqual(result.tiedAtCutoffIds, ["ascii"]);
  assert.deepEqual(result.estimatedFreedTokens, { min: 5, max: 5 });
  assert.deepEqual(result.regretTokens, { min: 45, max: 45 });
});

test("distinguishes missing measurements from measured zero", () => {
  const incompleteNull = evaluateEstimateSelectionCostRegret(
    [
      sample("zero-measured", "abcd", 0),
      sample("missing-null", "abcdefgh", null),
      {
        id: "missing-omitted",
        context: "abcdefgh",
        source: "synthetic:missing-omitted",
      },
    ],
    1,
  );

  assert.deepEqual(incompleteNull, {
    status: "incomplete",
    itemCount: 3,
    measuredCount: 1,
    unknownCount: 2,
    unknownIds: ["missing-null", "missing-omitted"],
    removeCount: 1,
    totalMeasuredTokens: null,
    optimalFreedTokens: null,
    optimalRemainingTokens: null,
    estimatedFreedTokens: null,
    estimatedRemainingTokens: null,
    regretTokens: null,
    tieCrossesCutoff: null,
    cutoffEstimatedTokens: null,
    tiedSlots: null,
    lockedInIds: [],
    tiedAtCutoffIds: [],
  });

  const allMeasuredWithZero = evaluateEstimateSelectionCostRegret(
    [sample("zero-a", "abcd", 0), sample("zero-b", "", 0)],
    1,
  );
  assert.equal(allMeasuredWithZero.status, "complete");
  assert.equal(allMeasuredWithZero.totalMeasuredTokens, 0);
  assert.equal(allMeasuredWithZero.optimalFreedTokens, 0);
  assert.deepEqual(allMeasuredWithZero.estimatedFreedTokens, {
    min: 0,
    max: 0,
  });
  assert.deepEqual(allMeasuredWithZero.regretTokens, { min: 0, max: 0 });
  assert.equal(allMeasuredWithZero.tieCrossesCutoff, false);
});

test("handles boundary removeCount values of 0, itemCount, and empty inventory", () => {
  const empty = evaluateEstimateSelectionCostRegret([], 0);
  assert.equal(empty.status, "complete");
  assert.equal(empty.itemCount, 0);
  assert.equal(empty.totalMeasuredTokens, 0);
  assert.deepEqual(empty.regretTokens, { min: 0, max: 0 });

  const inventory = [sample("a", "abcd", 5), sample("b", "abcdefgh", 10)];

  const pickNone = evaluateEstimateSelectionCostRegret(inventory, 0);
  assert.equal(pickNone.status, "complete");
  assert.equal(pickNone.optimalFreedTokens, 0);
  assert.equal(pickNone.optimalRemainingTokens, 15);
  assert.deepEqual(pickNone.estimatedFreedTokens, { min: 0, max: 0 });
  assert.deepEqual(pickNone.estimatedRemainingTokens, { min: 15, max: 15 });
  assert.deepEqual(pickNone.regretTokens, { min: 0, max: 0 });
  assert.equal(pickNone.cutoffEstimatedTokens, null);

  const pickAll = evaluateEstimateSelectionCostRegret(inventory, 2);
  assert.equal(pickAll.status, "complete");
  assert.equal(pickAll.optimalFreedTokens, 15);
  assert.equal(pickAll.optimalRemainingTokens, 0);
  assert.deepEqual(pickAll.estimatedFreedTokens, { min: 15, max: 15 });
  assert.deepEqual(pickAll.estimatedRemainingTokens, { min: 0, max: 0 });
  assert.deepEqual(pickAll.regretTokens, { min: 0, max: 0 });
  assert.deepEqual(pickAll.lockedInIds, ["a", "b"]);
  assert.equal(pickAll.cutoffEstimatedTokens, null);
});

test("rejects totals above the safe integer boundary in either row order", () => {
  const aboveBoundary = [
    sample("max", "a", Number.MAX_SAFE_INTEGER),
    sample("one-a", "a", 1),
    sample("one-b", "a", 1),
    sample("one-c", "a", 1),
  ];

  assert.throws(
    () => evaluateEstimateSelectionCostRegret(aboveBoundary, 3),
    RangeError,
  );
  assert.throws(
    () => evaluateEstimateSelectionCostRegret([...aboveBoundary].reverse(), 3),
    RangeError,
  );
});

test("accepts an exact safe integer total and reports exact tied ranges", () => {
  const result = evaluateEstimateSelectionCostRegret(
    [sample("large", "", Number.MAX_SAFE_INTEGER - 1), sample("small", "", 1)],
    1,
  );

  assert.equal(result.status, "complete");
  assert.equal(result.totalMeasuredTokens, Number.MAX_SAFE_INTEGER);
  assert.equal(result.optimalFreedTokens, Number.MAX_SAFE_INTEGER - 1);
  assert.equal(result.optimalRemainingTokens, 1);
  assert.deepEqual(result.estimatedFreedTokens, {
    min: 1,
    max: Number.MAX_SAFE_INTEGER - 1,
  });
  assert.deepEqual(result.estimatedRemainingTokens, {
    min: 1,
    max: Number.MAX_SAFE_INTEGER - 1,
  });
  assert.deepEqual(result.regretTokens, {
    min: 0,
    max: Number.MAX_SAFE_INTEGER - 2,
  });
});

test("rejects invalid removeCount, duplicate ids, and invalid observations without leaking context", () => {
  const secretContext = "synthetic-secret-payload-do-not-echo";
  const valid = [sample("a", secretContext, 5)];

  for (const badK of [-1, 1.5, NaN, Infinity, "1", null, undefined]) {
    assert.throws(
      () => evaluateEstimateSelectionCostRegret(valid, badK),
      RangeError,
    );
  }
  assert.throws(
    () => evaluateEstimateSelectionCostRegret(valid, 2),
    RangeError,
  );
  assert.throws(
    () =>
      evaluateEstimateSelectionCostRegret(
        [sample("dup", "a", 1), sample("dup", "b", 2)],
        1,
      ),
    RangeError,
  );
  assert.throws(
    () =>
      evaluateEstimateSelectionCostRegret(
        [sample("bad", secretContext, -1)],
        0,
      ),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.ok(!error.message.includes(secretContext));
      return true;
    },
  );
});
