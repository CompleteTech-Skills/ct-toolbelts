import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateEvidenceSeparation } from "../packages/core/src/estimate-evidence-separation.ts";

test("only caller-labeled recorded observations contribute to measured errors", () => {
  const result = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "shared",
        context: "abcd",
        measuredTokens: 0,
        source: "fixture",
      },
      provenance: "recorded",
    },
    {
      observation: {
        id: "shared",
        context: "abcdefgh",
        measuredTokens: 100,
        source: "fixture",
      },
      provenance: "synthetic",
    },
    {
      observation: {
        id: "unknown-recorded",
        context: "abcde",
        measuredTokens: null,
        source: "instrument-a",
      },
      provenance: "recorded",
    },
  ]);

  assert.equal(result.sampleCount, 1);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.syntheticCount, 1);
  assert.equal(result.unclassifiedCount, 0);
  assert.equal(result.totalAbsoluteError, 1);
  assert.equal(result.meanAbsoluteError, 1);
  assert.deepEqual(
    result.items.map(({ id, source, provenance, status }) => ({
      id,
      source,
      provenance,
      status,
    })),
    [
      {
        id: "shared",
        source: "fixture",
        provenance: "recorded",
        status: "measured",
      },
      {
        id: "shared",
        source: "fixture",
        provenance: "synthetic",
        status: "measured",
      },
      {
        id: "unknown-recorded",
        source: "instrument-a",
        provenance: "recorded",
        status: "unknown",
      },
    ],
  );
});

test("keeps repeated identifiers from different sources as distinct entries", () => {
  const result = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "same-id",
        context: "abcd",
        measuredTokens: 1,
        source: "source-a",
      },
      provenance: "recorded",
    },
    {
      observation: {
        id: "same-id",
        context: "abcdefgh",
        measuredTokens: 2,
        source: "source-b",
      },
      provenance: "recorded",
    },
  ]);

  assert.deepEqual(
    result.items.map(({ id, source, signedError }) => ({
      id,
      source,
      signedError,
    })),
    [
      { id: "same-id", source: "source-a", signedError: 0 },
      { id: "same-id", source: "source-b", signedError: 0 },
    ],
  );
  assert.equal(result.sampleCount, 2);
});

test("treats missing provenance as unclassified without inferring from source or value", () => {
  const result = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "positive-value",
        context: "abcd",
        measuredTokens: 50,
        source: "recorded:trusted",
      },
    },
  ]);

  assert.equal(result.sampleCount, 0);
  assert.equal(result.unclassifiedCount, 1);
  assert.equal(result.items[0].provenance, "unclassified");
  assert.equal(result.items[0].status, "measured");
  assert.equal(result.items[0].measuredTokens, 50);
});

test("uses Unicode code point rounding supplied by compareItemEstimates", () => {
  const context = "a\u{10437}b\u{1F600}c"; // five code points estimate to two
  const result = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "unicode",
        context,
        measuredTokens: 3,
        source: "capture",
      },
      provenance: "recorded",
    },
  ]);

  assert.equal(result.items[0].estimatedTokens, 2);
  assert.equal(result.items[0].signedError, -1);
  assert.equal(result.totalAbsoluteError, 1);
  assert.equal(JSON.stringify(result).includes(context), false);
});

test("returns null mean when no recorded observation has a usable measurement", () => {
  const result = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "recorded-unknown",
        context: "abcd",
        measuredTokens: undefined,
        source: "capture",
      },
      provenance: "recorded",
    },
    {
      observation: {
        id: "synthetic-zero",
        context: "abcd",
        measuredTokens: 0,
        source: "fixture",
      },
      provenance: "synthetic",
    },
    {
      observation: {
        id: "unclassified-zero",
        context: "abcd",
        measuredTokens: 0,
        source: "anything",
      },
    },
  ]);

  assert.equal(result.sampleCount, 0);
  assert.equal(result.unknownCount, 1);
  assert.equal(result.syntheticCount, 1);
  assert.equal(result.unclassifiedCount, 1);
  assert.equal(result.totalAbsoluteError, 0);
  assert.equal(result.meanAbsoluteError, null);
  assert.equal(result.items[0].measuredTokens, null);
  assert.equal(result.items[1].measuredTokens, 0);
  assert.equal(result.items[2].measuredTokens, 0);
});
