import test from "node:test";
import assert from "node:assert/strict";
import { estimateEqualLengthSpread } from "../packages/core/src/estimate-equal-length-spread.ts";

test("groups mixed scripts by exact code point length within each source", () => {
  const result = estimateEqualLengthSpread([
    { id: "latin", source: "synthetic:a", context: "abcd", measuredTokens: 2 },
    {
      id: "emoji",
      source: "synthetic:a",
      context: "😀😃😄😁",
      measuredTokens: 6,
    },
    {
      id: "cjk",
      source: "synthetic:a",
      context: "漢字かな",
      measuredTokens: 3,
    },
    {
      id: "other-source",
      source: "synthetic:b",
      context: "wxyz",
      measuredTokens: 8,
    },
  ]);

  assert.equal(result.length, 2);
  assert.deepEqual(result[0], {
    source: "synthetic:a",
    codePointLength: 4,
    estimatedTokens: 1,
    observationCount: 3,
    distinctTextCount: 3,
    measuredCount: 3,
    missingCount: 0,
    measuredRange: {
      min: 2,
      max: 6,
      spread: 4,
      minObservationId: "latin",
      maxObservationId: "emoji",
    },
    greatestPairwiseGap: {
      gap: 4,
      leftObservationId: "latin",
      rightObservationId: "emoji",
    },
  });
  assert.equal(result[1].source, "synthetic:b");
  assert.equal(result[1].measuredRange, null);
});

test("keeps equal estimates at different lengths in separate groups", () => {
  const result = estimateEqualLengthSpread([
    { id: "short-a", source: "synthetic", context: "abcd", measuredTokens: 1 },
    { id: "short-b", source: "synthetic", context: "wxyz", measuredTokens: 3 },
    {
      id: "long-a",
      source: "synthetic",
      context: "abcdefgh",
      measuredTokens: 4,
    },
    {
      id: "long-b",
      source: "synthetic",
      context: "ijklmnop",
      measuredTokens: 5,
    },
  ]);

  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((group) => [group.codePointLength, group.estimatedTokens]),
    [
      [4, 1],
      [8, 2],
    ],
  );
});

test("repeated measurements of one text do not create a cross-text gap", () => {
  const result = estimateEqualLengthSpread([
    {
      id: "repeat-low",
      source: "synthetic",
      context: "abcd",
      measuredTokens: 1,
    },
    {
      id: "repeat-high",
      source: "synthetic",
      context: "abcd",
      measuredTokens: 20,
    },
    {
      id: "different",
      source: "synthetic",
      context: "wxyz",
      measuredTokens: 6,
    },
  ]);

  assert.deepEqual(result[0].measuredRange, {
    min: 6,
    max: 20,
    spread: 14,
    minObservationId: "different",
    maxObservationId: "repeat-high",
  });
  assert.deepEqual(result[0].greatestPairwiseGap, {
    gap: 14,
    leftObservationId: "repeat-high",
    rightObservationId: "different",
  });
});

test("uses deterministic identifiers for ties and distinguishes missing from zero", () => {
  const result = estimateEqualLengthSpread([
    { id: "z-zero", source: "synthetic", context: "abcd", measuredTokens: 0 },
    { id: "b-two", source: "synthetic", context: "wxyz", measuredTokens: 2 },
    { id: "a-two", source: "synthetic", context: "1234", measuredTokens: 2 },
    {
      id: "missing",
      source: "synthetic",
      context: "5678",
      measuredTokens: null,
    },
    {
      id: "sparse",
      source: "synthetic",
      context: "abcdefgh",
      measuredTokens: undefined,
    },
  ]);

  assert.equal(result[0].missingCount, 1);
  assert.deepEqual(result[0].measuredRange, {
    min: 0,
    max: 2,
    spread: 2,
    minObservationId: "z-zero",
    maxObservationId: "a-two",
  });
  assert.deepEqual(result[0].greatestPairwiseGap, {
    gap: 2,
    leftObservationId: "a-two",
    rightObservationId: "z-zero",
  });
  assert.equal(result[1].measuredCount, 0);
  assert.equal(result[1].missingCount, 1);
  assert.equal(result[1].measuredRange, null);
  assert.equal(result[1].greatestPairwiseGap, null);
});

test("omits context strings and handles empty input", () => {
  const secret = "SYNTHETIC_CONTEXT_SENTINEL";
  const result = estimateEqualLengthSpread([
    { id: "one", source: "synthetic", context: secret, measuredTokens: 1 },
    {
      id: "two",
      source: "synthetic",
      context: "SYNTHETIC_CONTEXT_SENTINEL!",
      measuredTokens: 2,
    },
  ]);

  assert.equal(JSON.stringify(result).includes(secret), false);
  assert.deepEqual(estimateEqualLengthSpread([]), []);
  assert.throws(() => estimateEqualLengthSpread(null), TypeError);
});
