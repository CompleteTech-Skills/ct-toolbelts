import assert from "node:assert/strict";
import test from "node:test";
import { analyzeEstimateRevisionRoundingBlindSpots } from "../packages/core/src/estimate-revision-rounding-blind-spots.ts";

// All test inputs below are synthetic counts for unit checks only;
// they make no empirical accuracy claim and do not represent real tokenizers.

test("empty snapshots produce empty report with null largestMissedIncrease", () => {
  const result = analyzeEstimateRevisionRoundingBlindSpots([], []);
  assert.deepEqual(result, {
    totalMeasuredPairs: 0,
    totalMissingMeasurementPairs: 0,
    beforeOnlyCount: 0,
    afterOnlyCount: 0,
    nonFlatMeasuredPairCount: 0,
    nonFlatMissingEvidencePairCount: 0,
    flatPairCount: 0,
    flatMeasuredCount: 0,
    flatMissingEvidenceCount: 0,
    identicalLength: {
      totalCount: 0,
      measuredCount: 0,
      missingEvidenceCount: 0,
      grewCount: 0,
      shrankCount: 0,
      stayedLevelCount: 0,
      largestMissedIncrease: null,
      largestMissedIncreaseIds: [],
    },
    sameBucketLengthChange: {
      totalCount: 0,
      measuredCount: 0,
      missingEvidenceCount: 0,
      grewCount: 0,
      shrankCount: 0,
      stayedLevelCount: 0,
      largestMissedIncrease: null,
      largestMissedIncreaseIds: [],
    },
    sources: [],
    measured: [],
    missingEvidence: [],
  });
});

test("distinguishes identical character counts from same-bucket length changes and tracks largest missed increase", () => {
  const before = [
    { source: "src-a", id: "same-grow", context: "abcd", measuredTokens: 1 },
    { source: "src-a", id: "same-shrink", context: "efgh", measuredTokens: 4 },
    { source: "src-a", id: "same-level", context: "ijkl", measuredTokens: 2 },
    { source: "src-a", id: "bucket-grow", context: "a", measuredTokens: 1 },
    {
      source: "src-a",
      id: "bucket-shrink",
      context: "abcd",
      measuredTokens: 5,
    },
    {
      source: "src-a",
      id: "bucket-missing",
      context: "ab",
      measuredTokens: null,
    },
    { source: "src-a", id: "same-missing", context: "mnop", measuredTokens: 3 },
  ];
  const after = [
    { source: "src-a", id: "same-grow", context: "wxyz", measuredTokens: 3 }, // 4 -> 4 (+0 cp), +2 obs
    { source: "src-a", id: "same-shrink", context: "1234", measuredTokens: 2 }, // 4 -> 4 (+0 cp), -2 obs
    { source: "src-a", id: "same-level", context: "5678", measuredTokens: 2 }, // 4 -> 4 (+0 cp), 0 obs
    { source: "src-a", id: "bucket-grow", context: "abcd", measuredTokens: 5 }, // 1 -> 4 (+3 cp), +4 obs
    { source: "src-a", id: "bucket-shrink", context: "a", measuredTokens: 3 }, // 4 -> 1 (-3 cp), -2 obs
    {
      source: "src-a",
      id: "bucket-missing",
      context: "abcd",
      measuredTokens: 2,
    }, // 2 -> 4 (+2 cp), missing before
    {
      source: "src-a",
      id: "same-missing",
      context: "qrst",
      measuredTokens: undefined,
    }, // 4 -> 4 (+0 cp), missing after
  ];

  const result = analyzeEstimateRevisionRoundingBlindSpots(before, after);

  assert.equal(result.totalMeasuredPairs, 5);
  assert.equal(result.totalMissingMeasurementPairs, 2);
  assert.equal(result.nonFlatMeasuredPairCount, 0);
  assert.equal(result.nonFlatMissingEvidencePairCount, 0);
  assert.equal(result.flatPairCount, 7);
  assert.equal(result.flatMeasuredCount, 5);
  assert.equal(result.flatMissingEvidenceCount, 2);

  assert.deepEqual(result.identicalLength, {
    totalCount: 4,
    measuredCount: 3,
    missingEvidenceCount: 1,
    grewCount: 1,
    shrankCount: 1,
    stayedLevelCount: 1,
    largestMissedIncrease: 2,
    largestMissedIncreaseIds: ["same-grow"],
  });
  assert.deepEqual(result.sameBucketLengthChange, {
    totalCount: 3,
    measuredCount: 2,
    missingEvidenceCount: 1,
    grewCount: 1,
    shrankCount: 1,
    stayedLevelCount: 0,
    largestMissedIncrease: 4,
    largestMissedIncreaseIds: ["bucket-grow"],
  });

  assert.equal(result.sources.length, 1);
  assert.deepEqual(result.sources[0], {
    source: "src-a",
    flatPairCount: 7,
    measuredCount: 5,
    missingEvidenceCount: 2,
    grewCount: 2,
    shrankCount: 2,
    stayedLevelCount: 1,
    largestMissedIncrease: 4,
    largestMissedIncreaseIds: ["bucket-grow"],
    identicalLength: result.identicalLength,
    sameBucketLengthChange: result.sameBucketLengthChange,
  });
});

test("counts Unicode code points rather than UTF-16 code units", () => {
  // Each 😀 is 1 Unicode code point (2 UTF-16 code units).
  const result = analyzeEstimateRevisionRoundingBlindSpots(
    [
      {
        source: "unicode",
        id: "same-cp-diff-utf16",
        context: "😀😀",
        measuredTokens: 1,
      },
      {
        source: "unicode",
        id: "same-bucket-cp",
        context: "😀",
        measuredTokens: 1,
      },
      {
        source: "unicode",
        id: "cross-bucket-cp",
        context: "😀😀😀😀",
        measuredTokens: 4,
      },
    ],
    [
      {
        source: "unicode",
        id: "same-cp-diff-utf16",
        context: "ab",
        measuredTokens: 3,
      }, // 2 cp -> 2 cp (identical-length)
      {
        source: "unicode",
        id: "same-bucket-cp",
        context: "😀😀😀😀",
        measuredTokens: 4,
      }, // 1 cp -> 4 cp (same-bucket-length-change)
      {
        source: "unicode",
        id: "cross-bucket-cp",
        context: "😀😀😀😀😀",
        measuredTokens: 5,
      }, // 4 cp -> 5 cp (bucket 1 -> 2, excluded)
    ],
  );

  assert.equal(result.totalMeasuredPairs, 3);
  assert.equal(result.nonFlatMeasuredPairCount, 1);
  assert.equal(result.flatMeasuredCount, 2);

  const byId = new Map(result.measured.map((item) => [item.id, item]));
  assert.equal(
    byId.get("same-cp-diff-utf16").lengthChangeKind,
    "identical-length",
  );
  assert.equal(byId.get("same-cp-diff-utf16").beforeCodePoints, 2);
  assert.equal(byId.get("same-cp-diff-utf16").afterCodePoints, 2);
  assert.equal(byId.get("same-cp-diff-utf16").codePointDelta, 0);

  assert.equal(
    byId.get("same-bucket-cp").lengthChangeKind,
    "same-bucket-length-change",
  );
  assert.equal(byId.get("same-bucket-cp").beforeCodePoints, 1);
  assert.equal(byId.get("same-bucket-cp").afterCodePoints, 4);
  assert.equal(byId.get("same-bucket-cp").codePointDelta, 3);
  assert.equal(byId.get("same-bucket-cp").observedDeltaTokens, 3);

  assert.equal(byId.has("cross-bucket-cp"), false);
  assert.equal(result.sources[0].largestMissedIncrease, 3);
  assert.deepEqual(result.sources[0].largestMissedIncreaseIds, [
    "same-bucket-cp",
  ]);
});

test("handles repeated lengths and ties for largest missed increase deterministically", () => {
  const result = analyzeEstimateRevisionRoundingBlindSpots(
    [
      { source: "rep", id: "item-z", context: "abcd", measuredTokens: 1 },
      { source: "rep", id: "item-a", context: "wxyz", measuredTokens: 2 },
      { source: "rep", id: "item-m", context: "1234", measuredTokens: 3 },
      { source: "rep", id: "item-b", context: "5678", measuredTokens: 1 },
    ],
    [
      { source: "rep", id: "item-z", context: "qwer", measuredTokens: 4 }, // +3 obs
      { source: "rep", id: "item-a", context: "asdf", measuredTokens: 5 }, // +3 obs (tie)
      { source: "rep", id: "item-m", context: "zxcv", measuredTokens: 3 }, // 0 obs
      { source: "rep", id: "item-b", context: "tyui", measuredTokens: 2 }, // +1 obs
    ],
  );

  assert.equal(result.flatMeasuredCount, 4);
  assert.equal(result.identicalLength.grewCount, 3);
  assert.equal(result.identicalLength.stayedLevelCount, 1);
  assert.equal(result.identicalLength.largestMissedIncrease, 3);
  assert.deepEqual(result.identicalLength.largestMissedIncreaseIds, [
    "item-a",
    "item-z",
  ]);
  assert.deepEqual(result.sources[0].largestMissedIncreaseIds, [
    "item-a",
    "item-z",
  ]);
});

test("pairs different sources sharing an identifier without cross-source collisions", () => {
  const result = analyzeEstimateRevisionRoundingBlindSpots(
    [
      { source: "alpha", id: "shared", context: "abcd", measuredTokens: 1 },
      { source: "beta", id: "shared", context: "ab", measuredTokens: 2 },
      { source: "a:b", id: "c", context: "abcd", measuredTokens: 1 },
      {
        source: "alpha",
        id: "only-before",
        context: "abcd",
        measuredTokens: 1,
      },
    ],
    [
      { source: "alpha", id: "shared", context: "efgh", measuredTokens: 4 }, // identical-length, +3 obs
      { source: "beta", id: "shared", context: "abcd", measuredTokens: 1 }, // same-bucket-length-change, -1 obs
      { source: "a", id: "b:c", context: "abcd", measuredTokens: 1 }, // unpaired
      {
        source: "beta",
        id: "only-after",
        context: "abcd",
        measuredTokens: null,
      }, // unpaired
    ],
  );

  assert.equal(result.totalMeasuredPairs, 2);
  assert.equal(result.beforeOnlyCount, 2);
  assert.equal(result.afterOnlyCount, 2);
  assert.equal(result.sources.length, 2);

  assert.deepEqual(
    result.sources.map((entry) => ({
      source: entry.source,
      grewCount: entry.grewCount,
      shrankCount: entry.shrankCount,
      stayedLevelCount: entry.stayedLevelCount,
      largestMissedIncrease: entry.largestMissedIncrease,
      largestMissedIncreaseIds: entry.largestMissedIncreaseIds,
      identicalCount: entry.identicalLength.measuredCount,
      sameBucketCount: entry.sameBucketLengthChange.measuredCount,
    })),
    [
      {
        source: "alpha",
        grewCount: 1,
        shrankCount: 0,
        stayedLevelCount: 0,
        largestMissedIncrease: 3,
        largestMissedIncreaseIds: ["shared"],
        identicalCount: 1,
        sameBucketCount: 0,
      },
      {
        source: "beta",
        grewCount: 0,
        shrankCount: 1,
        stayedLevelCount: 0,
        largestMissedIncrease: null,
        largestMissedIncreaseIds: [],
        identicalCount: 0,
        sameBucketCount: 1,
      },
    ],
  );
});

test("treats zero counts as measured and excludes changes across bucket boundaries", () => {
  const result = analyzeEstimateRevisionRoundingBlindSpots(
    [
      { source: "zero", id: "empty-level", context: "", measuredTokens: -0 },
      { source: "zero", id: "empty-grow", context: "", measuredTokens: 0 },
      { source: "zero", id: "empty-to-one", context: "", measuredTokens: 0 },
      {
        source: "zero",
        id: "four-to-five",
        context: "abcd",
        measuredTokens: 1,
      },
      {
        source: "zero",
        id: "cross-missing",
        context: "abcd",
        measuredTokens: null,
      },
    ],
    [
      { source: "zero", id: "empty-level", context: "", measuredTokens: 0 }, // 0 -> 0 (flat, identical, level)
      { source: "zero", id: "empty-grow", context: "", measuredTokens: 2 }, // 0 -> 0 (flat, identical, +2 obs)
      { source: "zero", id: "empty-to-one", context: "a", measuredTokens: 1 }, // 0 -> 1 cp (bucket 0 -> 1, non-flat)
      {
        source: "zero",
        id: "four-to-five",
        context: "abcde",
        measuredTokens: 2,
      }, // 4 -> 5 cp (bucket 1 -> 2, non-flat)
      {
        source: "zero",
        id: "cross-missing",
        context: "abcde",
        measuredTokens: 2,
      }, // 4 -> 5 cp (non-flat missing)
    ],
  );

  assert.equal(result.totalMeasuredPairs, 4);
  assert.equal(result.totalMissingMeasurementPairs, 1);
  assert.equal(result.nonFlatMeasuredPairCount, 2);
  assert.equal(result.nonFlatMissingEvidencePairCount, 1);
  assert.equal(result.flatMeasuredCount, 2);
  assert.equal(result.flatMissingEvidenceCount, 0);

  const emptyLevel = result.measured.find((item) => item.id === "empty-level");
  assert.equal(Object.is(emptyLevel.beforeMeasuredTokens, 0), true);
  assert.equal(Object.is(emptyLevel.afterMeasuredTokens, 0), true);
  assert.equal(Object.is(emptyLevel.observedDeltaTokens, 0), true);
  assert.equal(Object.is(emptyLevel.codePointDelta, 0), true);
  assert.equal(emptyLevel.observedDirection, "unchanged");

  assert.equal(result.sources[0].grewCount, 1);
  assert.equal(result.sources[0].shrankCount, 0);
  assert.equal(result.sources[0].stayedLevelCount, 1);
  assert.equal(result.sources[0].largestMissedIncrease, 2);
  assert.deepEqual(result.sources[0].largestMissedIncreaseIds, ["empty-grow"]);
});

test("reordered snapshots produce identical output and omit context text", () => {
  const secretBefore = "SYNTHETIC-BEFORE-SECRET";
  const secretAfter = "SYNTHETIC-AFTER-SECRET";
  const before = [
    {
      source: "s2",
      id: "b",
      context: secretBefore.slice(0, 4),
      measuredTokens: 1,
    },
    {
      source: "s1",
      id: "a",
      context: secretBefore.slice(0, 1),
      measuredTokens: 1,
    },
    {
      source: "s1",
      id: "c",
      context: secretBefore.slice(0, 4),
      measuredTokens: null,
    },
  ];
  const after = [
    {
      source: "s1",
      id: "c",
      context: secretAfter.slice(0, 4),
      measuredTokens: 2,
    },
    {
      source: "s2",
      id: "b",
      context: secretAfter.slice(0, 4),
      measuredTokens: 3,
    },
    {
      source: "s1",
      id: "a",
      context: secretAfter.slice(0, 4),
      measuredTokens: 4,
    },
  ];

  const reportA = analyzeEstimateRevisionRoundingBlindSpots(before, after);
  const reportB = analyzeEstimateRevisionRoundingBlindSpots(
    [...before].reverse(),
    [...after].reverse(),
  );

  assert.deepEqual(reportA, reportB);
  const serialized = JSON.stringify(reportA);
  assert.equal(serialized.includes(secretBefore.slice(0, 4)), false);
  assert.equal(serialized.includes(secretAfter.slice(0, 4)), false);
  assert.equal(serialized.includes('"context"'), false);
});

test("rejects duplicate pairs and invalid inputs without mutating inputs", () => {
  const duplicate = [
    { source: "s", id: "dup", context: "abcd", measuredTokens: 1 },
    { source: "s", id: "dup", context: "efgh", measuredTokens: 2 },
  ];
  const valid = [
    { source: "s", id: "dup", context: "abcd", measuredTokens: 1 },
  ];
  const dupSnapshot = structuredClone(duplicate);
  const validSnapshot = structuredClone(valid);

  assert.throws(
    () => analyzeEstimateRevisionRoundingBlindSpots(duplicate, valid),
    RangeError,
  );
  assert.deepEqual(duplicate, dupSnapshot);
  assert.deepEqual(valid, validSnapshot);
  assert.throws(
    () => analyzeEstimateRevisionRoundingBlindSpots(null, valid),
    TypeError,
  );
});
