import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateErrorByBatchSize } from "../packages/core/src/estimate-error-by-batch-size.ts";

test("empty input returns empty report", () => {
  const result = reportEstimateErrorByBatchSize([]);

  assert.deepEqual(result, {
    totalBatchCount: 0,
    completeBatchCount: 0,
    incompleteBatchCount: 0,
    byBatchSize: [],
    incompleteBatches: [],
  });
});

test("reports complete batch count, mean absolute error of totals, and largest underestimate per distinct batch size", () => {
  const result = reportEstimateErrorByBatchSize([
    {
      batchId: "synthetic-size1-over",
      observations: [
        {
          id: "item-a",
          context: "a".repeat(12), // 3
          measuredTokens: 1, // total signed +2, abs 2
          source: "synthetic:tokenizer-a",
        },
      ],
    },
    {
      batchId: "synthetic-size1-under",
      observations: [
        {
          id: "item-a",
          context: "abcd", // 1
          measuredTokens: 2, // total signed -1, abs 1
          source: "synthetic:tokenizer-a",
        },
      ],
    },
    {
      batchId: "synthetic-size3-under",
      observations: [
        {
          id: "item-1",
          context: "abcd", // 1
          measuredTokens: 3, // -2
          source: "synthetic:tokenizer-a",
        },
        {
          id: "item-2",
          context: "abcd", // 1
          measuredTokens: 3, // -2
          source: "synthetic:tokenizer-a",
        },
        {
          id: "item-3",
          context: "abcd", // 1
          measuredTokens: 3, // -2
          source: "synthetic:tokenizer-a",
        },
      ], // total est 3, measured 9, signed -6, abs 6
    },
  ]);

  assert.equal(result.totalBatchCount, 3);
  assert.equal(result.completeBatchCount, 3);
  assert.equal(result.incompleteBatchCount, 0);
  assert.deepEqual(result.incompleteBatches, []);
  assert.deepEqual(result.byBatchSize, [
    {
      batchSize: 1,
      completeBatchCount: 2,
      incompleteBatchCount: 0,
      meanAbsoluteError: 1.5, // (2 + 1) / 2
      largestUnderestimate: {
        batchId: "synthetic-size1-under",
        shortfallTokens: 1,
        signedError: -1,
        estimatedTokens: 1,
        measuredTokens: 2,
      },
    },
    {
      batchSize: 3,
      completeBatchCount: 1,
      incompleteBatchCount: 0,
      meanAbsoluteError: 6,
      largestUnderestimate: {
        batchId: "synthetic-size3-under",
        shortfallTokens: 6,
        signedError: -6,
        estimatedTokens: 3,
        measuredTokens: 9,
      },
    },
  ]);
});

test("keeps offsetting errors within one batch from inflating the total error", () => {
  const result = reportEstimateErrorByBatchSize([
    {
      batchId: "synthetic-offsetting",
      observations: [
        {
          id: "item-over",
          context: "a".repeat(12), // est 3
          measuredTokens: 1, // signed +2
          source: "synthetic:tokenizer-a",
        },
        {
          id: "item-under",
          context: "abcd", // est 1
          measuredTokens: 3, // signed -2
          source: "synthetic:tokenizer-a",
        },
      ],
    },
  ]);

  assert.equal(result.byBatchSize.length, 1);
  assert.equal(result.byBatchSize[0].batchSize, 2);
  assert.equal(result.byBatchSize[0].completeBatchCount, 1);
  assert.equal(Object.is(result.byBatchSize[0].meanAbsoluteError, 0), true);
  assert.equal(result.byBatchSize[0].largestUnderestimate, null);
});

test("keeps opposite errors across batches from cancelling in meanAbsoluteError", () => {
  const result = reportEstimateErrorByBatchSize([
    {
      batchId: "synthetic-over-batch",
      observations: [
        {
          id: "item-1",
          context: "a".repeat(16), // est 4
          measuredTokens: 1, // +3
          source: "synthetic:tokenizer-a",
        },
        {
          id: "item-2",
          context: "a".repeat(8), // est 2
          measuredTokens: 1, // +1
          source: "synthetic:tokenizer-a",
        },
      ], // est 6, measured 2, signed +4, abs 4
    },
    {
      batchId: "synthetic-under-batch",
      observations: [
        {
          id: "item-1",
          context: "abcd", // est 1
          measuredTokens: 3, // -2
          source: "synthetic:tokenizer-a",
        },
        {
          id: "item-2",
          context: "abcd", // est 1
          measuredTokens: 3, // -2
          source: "synthetic:tokenizer-a",
        },
      ], // est 2, measured 6, signed -4, abs 4
    },
  ]);

  assert.deepEqual(result.byBatchSize, [
    {
      batchSize: 2,
      completeBatchCount: 2,
      incompleteBatchCount: 0,
      meanAbsoluteError: 4, // (4 + 4) / 2, not 0
      largestUnderestimate: {
        batchId: "synthetic-under-batch",
        shortfallTokens: 4,
        signedError: -4,
        estimatedTokens: 2,
        measuredTokens: 6,
      },
    },
  ]);
});

test("treats measured zero as complete and separates incomplete batches with missing counts", () => {
  const result = reportEstimateErrorByBatchSize([
    {
      batchId: "synthetic-measured-zero",
      observations: [
        {
          id: "item-empty",
          context: "", // est 0
          measuredTokens: -0, // measured 0
          source: "synthetic:tokenizer-a",
        },
        {
          id: "item-zero-measured",
          context: "abcd", // est 1
          measuredTokens: 0, // measured 0
          source: "synthetic:tokenizer-a",
        },
      ], // complete: est 1, measured 0, signed +1, abs 1
    },
    {
      batchId: "synthetic-incomplete-size2",
      observations: [
        {
          id: "item-known",
          context: "abcd", // est 1
          measuredTokens: 5,
          source: "synthetic:tokenizer-a",
        },
        {
          id: "item-missing",
          context: "abcdefgh", // est 2
          measuredTokens: null,
          source: "synthetic:tokenizer-a",
        },
      ],
    },
    {
      batchId: "synthetic-incomplete-only-size3",
      observations: [
        {
          id: "item-1",
          context: "abcd", // est 1
          measuredTokens: undefined,
          source: "synthetic:tokenizer-b",
        },
        {
          id: "item-2",
          context: "abcd", // est 1
          source: "synthetic:tokenizer-b",
        },
        {
          id: "item-3",
          context: "abcd", // est 1
          measuredTokens: 0,
          source: "synthetic:tokenizer-b",
        },
      ],
    },
  ]);

  assert.equal(result.totalBatchCount, 3);
  assert.equal(result.completeBatchCount, 1);
  assert.equal(result.incompleteBatchCount, 2);

  assert.deepEqual(result.byBatchSize, [
    {
      batchSize: 2,
      completeBatchCount: 1,
      incompleteBatchCount: 1,
      meanAbsoluteError: 1,
      largestUnderestimate: null,
    },
    {
      batchSize: 3,
      completeBatchCount: 0,
      incompleteBatchCount: 1,
      meanAbsoluteError: null,
      largestUnderestimate: null,
    },
  ]);

  assert.deepEqual(result.incompleteBatches, [
    {
      batchId: "synthetic-incomplete-size2",
      source: "synthetic:tokenizer-a",
      batchSize: 2,
      measuredCount: 1,
      missingCount: 1,
      estimatedTokens: 3,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
    },
    {
      batchId: "synthetic-incomplete-only-size3",
      source: "synthetic:tokenizer-b",
      batchSize: 3,
      measuredCount: 1,
      missingCount: 2,
      estimatedTokens: 3,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
    },
  ]);
});

test("rejects batches with mixed measurement sources and leaves no partial output", () => {
  const secretContext = "synthetic-secret-mixed-source-context";

  assert.throws(
    () =>
      reportEstimateErrorByBatchSize([
        {
          batchId: "synthetic-mixed",
          observations: [
            {
              id: "item-1",
              context: secretContext,
              measuredTokens: 1,
              source: "synthetic:source-a",
            },
            {
              id: "item-2",
              context: "abcd",
              measuredTokens: 2,
              source: "synthetic:source-b",
            },
          ],
        },
      ]),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message.includes(secretContext), false);
      return true;
    },
  );
});

test("allows repeated item names in different loads and uses Unicode code point rounding from compareItemEstimates", () => {
  const astralText = "a\u{10437}b\u{1F600}c"; // 5 code points -> est 2
  const cjkText = "工具定義測試"; // 6 code points -> est 2

  const result = reportEstimateErrorByBatchSize([
    {
      batchId: "synthetic-load-alpha",
      observations: [
        {
          id: "shared-tool-name",
          context: astralText, // est 2
          measuredTokens: 4, // -2
          source: "synthetic:tokenizer-a",
        },
      ],
    },
    {
      batchId: "synthetic-load-beta",
      observations: [
        {
          id: "shared-tool-name",
          context: cjkText, // est 2
          measuredTokens: 1, // +1
          source: "synthetic:tokenizer-b",
        },
      ],
    },
  ]);

  assert.deepEqual(result.byBatchSize, [
    {
      batchSize: 1,
      completeBatchCount: 2,
      incompleteBatchCount: 0,
      meanAbsoluteError: 1.5, // (2 + 1) / 2
      largestUnderestimate: {
        batchId: "synthetic-load-alpha",
        shortfallTokens: 2,
        signedError: -2,
        estimatedTokens: 2,
        measuredTokens: 4,
      },
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(astralText), false);
  assert.equal(serialized.includes(cjkText), false);
  assert.equal(serialized.includes("context"), false);
});

test("handles empty batch, tie breaking, and input ordering deterministically", () => {
  const batchZ = Object.freeze({
    batchId: "synthetic-z",
    observations: Object.freeze([
      Object.freeze({
        id: "item-1",
        context: "abcd", // 1
        measuredTokens: 4, // -3
        source: "synthetic:s",
      }),
    ]),
  });
  const batchA = Object.freeze({
    batchId: "synthetic-a",
    observations: Object.freeze([
      Object.freeze({
        id: "item-1",
        context: "abcd", // 1
        measuredTokens: 4, // -3
        source: "synthetic:s",
      }),
    ]),
  });
  const batchEmpty = Object.freeze({
    batchId: "synthetic-empty",
    observations: Object.freeze([]),
  });

  const forward = reportEstimateErrorByBatchSize(
    Object.freeze([batchZ, batchA, batchEmpty]),
  );
  const reverse = reportEstimateErrorByBatchSize(
    Object.freeze([batchEmpty, batchA, batchZ]),
  );

  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward.byBatchSize, [
    {
      batchSize: 0,
      completeBatchCount: 1,
      incompleteBatchCount: 0,
      meanAbsoluteError: 0,
      largestUnderestimate: null,
    },
    {
      batchSize: 1,
      completeBatchCount: 2,
      incompleteBatchCount: 0,
      meanAbsoluteError: 3,
      largestUnderestimate: {
        batchId: "synthetic-a",
        shortfallTokens: 3,
        signedError: -3,
        estimatedTokens: 1,
        measuredTokens: 4,
      },
    },
  ]);
});

test("validates input shape, duplicate batchId, and invalid observations without leaking context text", () => {
  const privateContext = "synthetic-private-context-never-echo";

  assert.throws(() => reportEstimateErrorByBatchSize(null), TypeError);
  assert.throws(() => reportEstimateErrorByBatchSize([null]), TypeError);
  assert.throws(
    () =>
      reportEstimateErrorByBatchSize([{ batchId: "   ", observations: [] }]),
    TypeError,
  );
  assert.throws(
    () =>
      reportEstimateErrorByBatchSize([
        { batchId: "dup", observations: [] },
        { batchId: "dup", observations: [] },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      reportEstimateErrorByBatchSize([
        {
          batchId: "bad-obs",
          observations: [
            {
              id: "item-1",
              context: privateContext,
              measuredTokens: -1,
              source: "synthetic:s",
            },
          ],
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(privateContext), false);
      return true;
    },
  );
});
