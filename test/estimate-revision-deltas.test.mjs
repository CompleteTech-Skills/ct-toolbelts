import assert from "node:assert/strict";
import test from "node:test";
import { compareEstimateRevisionDeltas } from "../packages/core/src/estimate-revision-deltas.ts";

// All test inputs below are labelled synthetic examples for arithmetic checks only;
// they do not represent real tokenizer measurements or accuracy claims.

test("empty snapshots produce empty summary with null meanAbsoluteDifference", () => {
  const result = compareEstimateRevisionDeltas([], []);
  assert.deepEqual(result, {
    measured: [],
    missingMeasurements: [],
    beforeOnly: [],
    afterOnly: [],
    sampleCount: 0,
    missingMeasurementCount: 0,
    beforeOnlyCount: 0,
    afterOnlyCount: 0,
    directionAgreementCount: 0,
    zeroEstimatedDeltaCount: 0,
    zeroEstimatedDeltaDisagreementCount: 0,
    totalAbsoluteDifference: 0,
    meanAbsoluteDifference: null,
  });
});

test("tracks growing, shrinking, and equal-length replacement revisions", () => {
  const before = [
    {
      source: "synthetic",
      id: "grow-item",
      context: "abcd", // 4 code points -> 1
      measuredTokens: 2,
    },
    {
      source: "synthetic",
      id: "shrink-item",
      context: "abcdefghijkl", // 12 code points -> 3
      measuredTokens: 5,
    },
    {
      source: "synthetic",
      id: "same-len-disagree",
      context: "abcd", // 4 code points -> 1
      measuredTokens: 1,
    },
    {
      source: "synthetic",
      id: "same-len-agree",
      context: "efgh", // 4 code points -> 1
      measuredTokens: 2,
    },
  ];
  const after = [
    {
      source: "synthetic",
      id: "grow-item",
      context: "abcdefghijkl", // 12 code points -> 3 (+2 est)
      measuredTokens: 6, // +4 obs -> diff -2
    },
    {
      source: "synthetic",
      id: "shrink-item",
      context: "abcd", // 4 code points -> 1 (-2 est)
      measuredTokens: 4, // -1 obs -> diff -1
    },
    {
      source: "synthetic",
      id: "same-len-disagree",
      context: "wxyz", // 4 code points -> 1 (0 est)
      measuredTokens: 4, // +3 obs -> diff -3
    },
    {
      source: "synthetic",
      id: "same-len-agree",
      context: "ijkl", // 4 code points -> 1 (0 est)
      measuredTokens: 2, // 0 obs -> diff 0
    },
  ];

  const result = compareEstimateRevisionDeltas(before, after);

  assert.equal(result.sampleCount, 4);
  assert.equal(result.missingMeasurementCount, 0);
  assert.equal(result.beforeOnlyCount, 0);
  assert.equal(result.afterOnlyCount, 0);
  assert.equal(result.directionAgreementCount, 3);
  assert.equal(result.zeroEstimatedDeltaCount, 2);
  assert.equal(result.zeroEstimatedDeltaDisagreementCount, 1);
  assert.equal(result.totalAbsoluteDifference, 6);
  assert.equal(result.meanAbsoluteDifference, 1.5);

  const byId = new Map(result.measured.map((item) => [item.id, item]));
  assert.deepEqual(byId.get("grow-item"), {
    id: "grow-item",
    source: "synthetic",
    status: "measured",
    beforeEstimatedTokens: 1,
    afterEstimatedTokens: 3,
    estimatedDeltaTokens: 2,
    estimatedDirection: "grow",
    beforeMeasuredTokens: 2,
    afterMeasuredTokens: 6,
    observedDeltaTokens: 4,
    observedDirection: "grow",
    signedDifference: -2,
    absoluteDifference: 2,
    directionAgreed: true,
  });
  assert.deepEqual(byId.get("shrink-item"), {
    id: "shrink-item",
    source: "synthetic",
    status: "measured",
    beforeEstimatedTokens: 3,
    afterEstimatedTokens: 1,
    estimatedDeltaTokens: -2,
    estimatedDirection: "shrink",
    beforeMeasuredTokens: 5,
    afterMeasuredTokens: 4,
    observedDeltaTokens: -1,
    observedDirection: "shrink",
    signedDifference: -1,
    absoluteDifference: 1,
    directionAgreed: true,
  });
  assert.deepEqual(byId.get("same-len-disagree"), {
    id: "same-len-disagree",
    source: "synthetic",
    status: "measured",
    beforeEstimatedTokens: 1,
    afterEstimatedTokens: 1,
    estimatedDeltaTokens: 0,
    estimatedDirection: "unchanged",
    beforeMeasuredTokens: 1,
    afterMeasuredTokens: 4,
    observedDeltaTokens: 3,
    observedDirection: "grow",
    signedDifference: -3,
    absoluteDifference: 3,
    directionAgreed: false,
  });
  assert.deepEqual(byId.get("same-len-agree"), {
    id: "same-len-agree",
    source: "synthetic",
    status: "measured",
    beforeEstimatedTokens: 1,
    afterEstimatedTokens: 1,
    estimatedDeltaTokens: 0,
    estimatedDirection: "unchanged",
    beforeMeasuredTokens: 2,
    afterMeasuredTokens: 2,
    observedDeltaTokens: 0,
    observedDirection: "unchanged",
    signedDifference: 0,
    absoluteDifference: 0,
    directionAgreed: true,
  });
});

test("reports opposite direction disagreement when estimate shrinks and observed grows", () => {
  const result = compareEstimateRevisionDeltas(
    [
      {
        source: "synthetic",
        id: "opposite",
        context: "abcdefgh", // 8 -> 2
        measuredTokens: 2,
      },
    ],
    [
      {
        source: "synthetic",
        id: "opposite",
        context: "abcd", // 4 -> 1 (-1 est)
        measuredTokens: 5, // +3 obs
      },
    ],
  );

  assert.equal(result.directionAgreementCount, 0);
  assert.equal(result.zeroEstimatedDeltaCount, 0);
  assert.equal(result.zeroEstimatedDeltaDisagreementCount, 0);
  assert.equal(result.measured[0].estimatedDeltaTokens, -1);
  assert.equal(result.measured[0].estimatedDirection, "shrink");
  assert.equal(result.measured[0].observedDeltaTokens, 3);
  assert.equal(result.measured[0].observedDirection, "grow");
  assert.equal(result.measured[0].signedDifference, -4);
  assert.equal(result.measured[0].absoluteDifference, 4);
  assert.equal(result.measured[0].directionAgreed, false);
});

test("handles Unicode code point rounding boundaries", () => {
  // Each 😀 is 1 Unicode code point (2 UTF-16 code units).
  const result = compareEstimateRevisionDeltas(
    [
      {
        source: "synthetic",
        id: "unicode-same-bucket",
        context: "😀", // 1 code point -> ceil(1/4) = 1
        measuredTokens: 1,
      },
      {
        source: "synthetic",
        id: "unicode-cross-bucket",
        context: "😀😀😀😀", // 4 code points -> ceil(4/4) = 1
        measuredTokens: 4,
      },
    ],
    [
      {
        source: "synthetic",
        id: "unicode-same-bucket",
        context: "😀😀😀😀", // 4 code points -> ceil(4/4) = 1 (0 est)
        measuredTokens: 3, // +2 obs
      },
      {
        source: "synthetic",
        id: "unicode-cross-bucket",
        context: "😀😀😀😀😀", // 5 code points -> ceil(5/4) = 2 (+1 est)
        measuredTokens: 5, // +1 obs
      },
    ],
  );

  const byId = new Map(result.measured.map((item) => [item.id, item]));
  const sameBucket = byId.get("unicode-same-bucket");
  assert.equal(sameBucket.beforeEstimatedTokens, 1);
  assert.equal(sameBucket.afterEstimatedTokens, 1);
  assert.equal(sameBucket.estimatedDeltaTokens, 0);
  assert.equal(sameBucket.observedDeltaTokens, 2);
  assert.equal(sameBucket.signedDifference, -2);
  assert.equal(sameBucket.directionAgreed, false);

  const crossBucket = byId.get("unicode-cross-bucket");
  assert.equal(crossBucket.beforeEstimatedTokens, 1);
  assert.equal(crossBucket.afterEstimatedTokens, 2);
  assert.equal(crossBucket.estimatedDeltaTokens, 1);
  assert.equal(crossBucket.observedDeltaTokens, 1);
  assert.equal(crossBucket.signedDifference, 0);
  assert.equal(crossBucket.directionAgreed, true);
  assert.equal(result.zeroEstimatedDeltaCount, 1);
  assert.equal(result.zeroEstimatedDeltaDisagreementCount, 1);
});

test("treats measured zero as known and separates missing measurements", () => {
  const result = compareEstimateRevisionDeltas(
    [
      {
        source: "synthetic",
        id: "zero-to-zero",
        context: "",
        measuredTokens: 0,
      },
      {
        source: "synthetic",
        id: "zero-to-nonzero",
        context: "",
        measuredTokens: -0,
      },
      {
        source: "synthetic",
        id: "missing-before",
        context: "abcd",
        measuredTokens: null,
      },
      {
        source: "synthetic",
        id: "missing-after",
        context: "abcd",
        measuredTokens: 2,
      },
      {
        source: "synthetic",
        id: "missing-both",
        context: "abcdefgh",
      },
    ],
    [
      {
        source: "synthetic",
        id: "zero-to-zero",
        context: "",
        measuredTokens: 0,
      },
      {
        source: "synthetic",
        id: "zero-to-nonzero",
        context: "abcd", // 4 -> 1
        measuredTokens: 2,
      },
      {
        source: "synthetic",
        id: "missing-before",
        context: "abcdefgh", // 8 -> 2
        measuredTokens: 2,
      },
      {
        source: "synthetic",
        id: "missing-after",
        context: "ab",
        measuredTokens: undefined,
      },
      {
        source: "synthetic",
        id: "missing-both",
        context: "abcd",
        measuredTokens: null,
      },
    ],
  );

  assert.equal(result.sampleCount, 2);
  assert.equal(result.missingMeasurementCount, 3);
  assert.equal(result.totalAbsoluteDifference, 1);
  assert.equal(result.meanAbsoluteDifference, 0.5);

  const measuredById = new Map(result.measured.map((item) => [item.id, item]));
  assert.equal(
    Object.is(measuredById.get("zero-to-zero").observedDeltaTokens, 0),
    true,
  );
  assert.equal(measuredById.get("zero-to-zero").directionAgreed, true);
  assert.equal(
    Object.is(measuredById.get("zero-to-nonzero").beforeMeasuredTokens, 0),
    true,
  );
  assert.equal(measuredById.get("zero-to-nonzero").signedDifference, -1);

  assert.deepEqual(
    result.missingMeasurements.map((item) => ({
      id: item.id,
      status: item.status,
      beforeMeasuredTokens: item.beforeMeasuredTokens,
      afterMeasuredTokens: item.afterMeasuredTokens,
      estimatedDeltaTokens: item.estimatedDeltaTokens,
      observedDeltaTokens: item.observedDeltaTokens,
      directionAgreed: item.directionAgreed,
    })),
    [
      {
        id: "missing-after",
        status: "missing-measurement",
        beforeMeasuredTokens: 2,
        afterMeasuredTokens: null,
        estimatedDeltaTokens: 0,
        observedDeltaTokens: null,
        directionAgreed: null,
      },
      {
        id: "missing-before",
        status: "missing-measurement",
        beforeMeasuredTokens: null,
        afterMeasuredTokens: 2,
        estimatedDeltaTokens: 1,
        observedDeltaTokens: null,
        directionAgreed: null,
      },
      {
        id: "missing-both",
        status: "missing-measurement",
        beforeMeasuredTokens: null,
        afterMeasuredTokens: null,
        estimatedDeltaTokens: -1,
        observedDeltaTokens: null,
        directionAgreed: null,
      },
    ],
  );
});

test("separates items present on only one side and pairs strictly by source and id", () => {
  const result = compareEstimateRevisionDeltas(
    [
      {
        source: "alpha",
        id: "shared",
        context: "abcd",
        measuredTokens: 1,
      },
      {
        source: "beta",
        id: "shared",
        context: "abcd",
        measuredTokens: 1,
      },
      {
        source: "alpha",
        id: "removed",
        context: "abcdefgh",
        measuredTokens: 2,
      },
      {
        source: "a:b",
        id: "c",
        context: "abcd",
        measuredTokens: 1,
      },
    ],
    [
      {
        source: "beta",
        id: "shared",
        context: "abcdefghijkl",
        measuredTokens: 4,
      },
      {
        source: "alpha",
        id: "shared",
        context: "abcdefgh",
        measuredTokens: 2,
      },
      {
        source: "alpha",
        id: "added",
        context: "abcd",
        measuredTokens: null,
      },
      {
        source: "a",
        id: "b:c",
        context: "abcd",
        measuredTokens: 1,
      },
    ],
  );

  assert.equal(result.sampleCount, 2);
  assert.equal(result.beforeOnlyCount, 2);
  assert.equal(result.afterOnlyCount, 2);
  assert.deepEqual(result.beforeOnly, [
    {
      id: "c",
      source: "a:b",
      presentIn: "before",
      measurementStatus: "measured",
      estimatedTokens: 1,
      measuredTokens: 1,
    },
    {
      id: "removed",
      source: "alpha",
      presentIn: "before",
      measurementStatus: "measured",
      estimatedTokens: 2,
      measuredTokens: 2,
    },
  ]);
  assert.deepEqual(result.afterOnly, [
    {
      id: "b:c",
      source: "a",
      presentIn: "after",
      measurementStatus: "measured",
      estimatedTokens: 1,
      measuredTokens: 1,
    },
    {
      id: "added",
      source: "alpha",
      presentIn: "after",
      measurementStatus: "unknown",
      estimatedTokens: 1,
      measuredTokens: null,
    },
  ]);
});

test("reordered snapshots produce identical output", () => {
  const beforeA = [
    { source: "src-b", id: "id-2", context: "abcdefgh", measuredTokens: 3 },
    { source: "src-a", id: "id-1", context: "abcd", measuredTokens: 1 },
    { source: "src-a", id: "id-2", context: "abcd", measuredTokens: null },
    { source: "src-c", id: "only-before", context: "abcd", measuredTokens: 1 },
  ];
  const afterA = [
    { source: "src-a", id: "id-2", context: "abcdefgh", measuredTokens: 2 },
    { source: "src-c", id: "only-after", context: "abcd", measuredTokens: 2 },
    { source: "src-b", id: "id-2", context: "abcd", measuredTokens: 1 },
    { source: "src-a", id: "id-1", context: "abcdefghijkl", measuredTokens: 4 },
  ];

  const beforeB = [...beforeA].reverse();
  const afterB = [...afterA].reverse();

  assert.deepEqual(
    compareEstimateRevisionDeltas(beforeA, afterA),
    compareEstimateRevisionDeltas(beforeB, afterB),
  );
});

test("omits context text from every output record", () => {
  const secretBefore = "SYNTHETIC-BEFORE-TEXT-DO-NOT-ECHO";
  const secretAfter = "SYNTHETIC-AFTER-TEXT-DO-NOT-ECHO";
  const result = compareEstimateRevisionDeltas(
    [
      {
        source: "s",
        id: "measured-id",
        context: secretBefore,
        measuredTokens: 2,
      },
      {
        source: "s",
        id: "missing-id",
        context: secretBefore,
        measuredTokens: null,
      },
      {
        source: "s",
        id: "before-only",
        context: secretBefore,
        measuredTokens: 1,
      },
    ],
    [
      {
        source: "s",
        id: "measured-id",
        context: secretAfter,
        measuredTokens: 3,
      },
      {
        source: "s",
        id: "missing-id",
        context: secretAfter,
        measuredTokens: 3,
      },
      {
        source: "s",
        id: "after-only",
        context: secretAfter,
        measuredTokens: 1,
      },
    ],
  );

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretBefore), false);
  assert.equal(serialized.includes(secretAfter), false);
  assert.equal(serialized.includes('"context"'), false);
});

test("rejects duplicate (source, id) pairs and invalid inputs without mutating inputs", () => {
  const duplicateBefore = [
    { source: "synthetic", id: "dup", context: "abcd", measuredTokens: 1 },
    { source: "synthetic", id: "dup", context: "efgh", measuredTokens: 2 },
  ];
  const validAfter = [
    { source: "synthetic", id: "dup", context: "abcd", measuredTokens: 1 },
  ];
  const beforeSnapshot = structuredClone(duplicateBefore);
  const afterSnapshot = structuredClone(validAfter);

  assert.throws(
    () => compareEstimateRevisionDeltas(duplicateBefore, validAfter),
    RangeError,
  );
  assert.deepEqual(duplicateBefore, beforeSnapshot);
  assert.deepEqual(validAfter, afterSnapshot);

  assert.throws(
    () => compareEstimateRevisionDeltas(validAfter, duplicateBefore),
    RangeError,
  );
  assert.throws(() => compareEstimateRevisionDeltas(null, []), TypeError);
  assert.throws(() => compareEstimateRevisionDeltas([], undefined), TypeError);
  assert.throws(
    () =>
      compareEstimateRevisionDeltas(
        [{ source: "synthetic", id: "x", context: "a", measuredTokens: -1 }],
        [],
      ),
    RangeError,
  );
});
