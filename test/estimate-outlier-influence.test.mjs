import test from "node:test";
import assert from "node:assert/strict";
import { analyzeEstimateOutlierInfluence } from "../packages/core/src/estimate-outlier-influence.ts";

test("returns empty summary for no observations", () => {
  const result = analyzeEstimateOutlierInfluence([]);

  assert.deepEqual(result, {
    items: [],
    sampleCount: 0,
    unknownCount: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
  });
});

test("distinguishes missing counts from measured zero", () => {
  const result = analyzeEstimateOutlierInfluence([
    {
      id: "synthetic-zero",
      context: "abcd",
      measuredTokens: 0,
      source: "synthetic:missing-vs-zero",
    },
    {
      id: "synthetic-null",
      context: "abcdefgh",
      measuredTokens: null,
      source: "synthetic:missing-vs-zero",
    },
    {
      id: "synthetic-undefined",
      context: "abcd",
      measuredTokens: undefined,
      source: "synthetic:missing-vs-zero",
    },
    {
      id: "synthetic-measured",
      context: "abcdefgh",
      measuredTokens: 5,
      source: "synthetic:missing-vs-zero",
    },
  ]);

  assert.equal(result.sampleCount, 2);
  assert.equal(result.unknownCount, 2);
  assert.equal(result.totalAbsoluteError, 4);
  assert.equal(result.meanAbsoluteError, 2);

  assert.deepEqual(result.items, [
    {
      index: 0,
      id: "synthetic-zero",
      source: "synthetic:missing-vs-zero",
      status: "measured",
      estimatedTokens: 1,
      measuredTokens: 0,
      signedError: 1,
      absoluteError: 1,
      leaveOneOutMeanAbsoluteError: 3,
      meanAbsoluteErrorDelta: 1,
    },
    {
      index: 1,
      id: "synthetic-null",
      source: "synthetic:missing-vs-zero",
      status: "unknown",
      estimatedTokens: 2,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
      leaveOneOutMeanAbsoluteError: null,
      meanAbsoluteErrorDelta: null,
    },
    {
      index: 2,
      id: "synthetic-undefined",
      source: "synthetic:missing-vs-zero",
      status: "unknown",
      estimatedTokens: 1,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
      leaveOneOutMeanAbsoluteError: null,
      meanAbsoluteErrorDelta: null,
    },
    {
      index: 3,
      id: "synthetic-measured",
      source: "synthetic:missing-vs-zero",
      status: "measured",
      estimatedTokens: 2,
      measuredTokens: 5,
      signedError: -3,
      absoluteError: 3,
      leaveOneOutMeanAbsoluteError: 1,
      meanAbsoluteErrorDelta: -1,
    },
  ]);
});

test("handles a sole measurement without dividing by zero", () => {
  const result = analyzeEstimateOutlierInfluence([
    {
      id: "synthetic-unknown",
      context: "abcd",
      measuredTokens: null,
      source: "synthetic:sole-measured",
    },
    {
      id: "synthetic-only",
      context: "abcdefgh",
      measuredTokens: 6,
      source: "synthetic:sole-measured",
    },
  ]);

  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.totalAbsoluteError, 4);
  assert.equal(result.meanAbsoluteError, 4);
  assert.deepEqual(result.items[1], {
    index: 1,
    id: "synthetic-only",
    source: "synthetic:sole-measured",
    status: "measured",
    estimatedTokens: 2,
    measuredTokens: 6,
    signedError: -4,
    absoluteError: 4,
    leaveOneOutMeanAbsoluteError: null,
    meanAbsoluteErrorDelta: null,
  });
});

test("reports zero delta when all measured errors are equal", () => {
  const result = analyzeEstimateOutlierInfluence([
    {
      id: "synthetic-a",
      context: "abcd",
      measuredTokens: 3,
      source: "synthetic:equal-errors",
    },
    {
      id: "synthetic-b",
      context: "abcdefgh",
      measuredTokens: 0,
      source: "synthetic:equal-errors",
    },
    {
      id: "synthetic-c",
      context: "abcdefghijkl",
      measuredTokens: 5,
      source: "synthetic:equal-errors",
    },
  ]);

  assert.equal(result.sampleCount, 3);
  assert.equal(result.unknownCount, 0);
  assert.equal(result.totalAbsoluteError, 6);
  assert.equal(result.meanAbsoluteError, 2);

  for (const item of result.items) {
    assert.equal(item.status, "measured");
    assert.equal(item.absoluteError, 2);
    assert.equal(item.leaveOneOutMeanAbsoluteError, 2);
    assert.equal(item.meanAbsoluteErrorDelta, 0);
  }
});

test("shows how a single dominant outlier shifts mean absolute error", () => {
  const result = analyzeEstimateOutlierInfluence([
    {
      id: "synthetic-small-a",
      context: "abcd",
      measuredTokens: 1,
      source: "synthetic:dominant-outlier",
    },
    {
      id: "synthetic-small-b",
      context: "abcdefgh",
      measuredTokens: 2,
      source: "synthetic:dominant-outlier",
    },
    {
      id: "synthetic-small-c",
      context: "abcdefghijkl",
      measuredTokens: 3,
      source: "synthetic:dominant-outlier",
    },
    {
      id: "synthetic-outlier",
      context: "abcd",
      measuredTokens: 41,
      source: "synthetic:dominant-outlier",
    },
  ]);

  assert.equal(result.sampleCount, 4);
  assert.equal(result.totalAbsoluteError, 40);
  assert.equal(result.meanAbsoluteError, 10);

  // Omitting the dominant outlier (abs error 40) drops MAE from 10 to 0.
  assert.equal(result.items[3].leaveOneOutMeanAbsoluteError, 0);
  assert.equal(result.items[3].meanAbsoluteErrorDelta, -10);

  // Omitting any exact observation (abs error 0) raises MAE from 10 to 40/3.
  for (const index of [0, 1, 2]) {
    const item = result.items[index];
    assert.equal(item.absoluteError, 0);
    assert.equal(item.leaveOneOutMeanAbsoluteError, 40 / 3);
    assert.equal(item.meanAbsoluteErrorDelta, 40 / 3 - 10);
  }
});

test("preserves observation position for repeated IDs and separate sources", () => {
  const result = analyzeEstimateOutlierInfluence([
    {
      id: "same-id",
      context: "abcd",
      measuredTokens: 1,
      source: "synthetic:source-a",
    },
    {
      id: "same-id",
      context: "abcd",
      measuredTokens: 5,
      source: "synthetic:source-b",
    },
    {
      id: "same-id",
      context: "abcd",
      measuredTokens: null,
      source: "synthetic:source-a",
    },
    {
      id: "same-id",
      context: "abcd",
      measuredTokens: 9,
      source: "synthetic:source-a",
    },
  ]);

  assert.equal(result.sampleCount, 3);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.totalAbsoluteError, 12);
  assert.equal(result.meanAbsoluteError, 4);

  assert.deepEqual(
    result.items.map((item) => ({
      index: item.index,
      id: item.id,
      source: item.source,
      status: item.status,
      leaveOneOutMeanAbsoluteError: item.leaveOneOutMeanAbsoluteError,
      meanAbsoluteErrorDelta: item.meanAbsoluteErrorDelta,
    })),
    [
      {
        index: 0,
        id: "same-id",
        source: "synthetic:source-a",
        status: "measured",
        leaveOneOutMeanAbsoluteError: 6,
        meanAbsoluteErrorDelta: 2,
      },
      {
        index: 1,
        id: "same-id",
        source: "synthetic:source-b",
        status: "measured",
        leaveOneOutMeanAbsoluteError: 4,
        meanAbsoluteErrorDelta: 0,
      },
      {
        index: 2,
        id: "same-id",
        source: "synthetic:source-a",
        status: "unknown",
        leaveOneOutMeanAbsoluteError: null,
        meanAbsoluteErrorDelta: null,
      },
      {
        index: 3,
        id: "same-id",
        source: "synthetic:source-a",
        status: "measured",
        leaveOneOutMeanAbsoluteError: 2,
        meanAbsoluteErrorDelta: -2,
      },
    ],
  );
});

test("does not emit context text", () => {
  const secretContext = "synthetic private context marker";
  const result = analyzeEstimateOutlierInfluence([
    {
      id: "synthetic-redacted",
      context: secretContext,
      measuredTokens: 1,
      source: "synthetic:redaction",
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(secretContext), false);
  assert.equal(serialized.includes("context"), false);
});

test("forwards input validation errors from compareItemEstimates", () => {
  assert.throws(() => analyzeEstimateOutlierInfluence(null), TypeError);
  assert.throws(
    () =>
      analyzeEstimateOutlierInfluence([
        {
          id: "synthetic-invalid",
          context: "abcd",
          measuredTokens: -1,
          source: "synthetic:invalid",
        },
      ]),
    RangeError,
  );
});
