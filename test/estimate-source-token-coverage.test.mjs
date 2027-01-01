import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateSourceTokenCoverage } from "../packages/core/src/estimate-source-token-coverage.ts";

test("reconciles global and source token and sample coverage, including an unmeasured large source", () => {
  const result = summarizeEstimateSourceTokenCoverage([
    {
      id: "skill",
      context: "s".repeat(400),
      measuredTokens: null,
      source: "synthetic:skills",
    },
    ...Array.from({ length: 20 }, (_, index) => ({
      id: `tool-${index}`,
      context: "x",
      measuredTokens: 1,
      source: "synthetic:tools",
    })),
  ]);

  assert.equal(result.totalEstimatedTokens, 120);
  assert.equal(result.measuredEstimatedTokens, 20);
  assert.equal(result.unknownEstimatedTokens, 100);
  assert.equal(result.estimatedWeightCoverage, 1 / 6);
  assert.equal(result.sampleCount, 20);
  assert.equal(result.totalObservations, 21);
  assert.equal(result.sampleCoverage, 20 / 21);
  assert.deepEqual(result.sources, [
    {
      source: "synthetic:skills",
      totalObservations: 1,
      sampleCount: 0,
      unknownCount: 1,
      totalEstimatedTokens: 100,
      measuredEstimatedTokens: 0,
      unknownEstimatedTokens: 100,
      estimatedWeightCoverage: 0,
      sampleCoverage: 0,
      measuredTokensTotal: null,
      totalSignedError: null,
    },
    {
      source: "synthetic:tools",
      totalObservations: 20,
      sampleCount: 20,
      unknownCount: 0,
      totalEstimatedTokens: 20,
      measuredEstimatedTokens: 20,
      unknownEstimatedTokens: 0,
      estimatedWeightCoverage: 1,
      sampleCoverage: 1,
      measuredTokensTotal: 20,
      totalSignedError: 0,
    },
  ]);
  assert.equal(JSON.stringify(result).includes("context"), false);
  assert.equal(JSON.stringify(result).includes("s".repeat(40)), false);
});

test("keeps measured zero matched and reports signed differences only for measured rows", () => {
  const result = summarizeEstimateSourceTokenCoverage([
    {
      id: "zero",
      context: "abcd",
      measuredTokens: 0,
      source: "synthetic:zero",
    },
    { id: "missing", context: "abcdefgh", source: "synthetic:missing" },
    {
      id: "known",
      context: "abcdefghijkl",
      measuredTokens: 5,
      source: "synthetic:mixed",
    },
    {
      id: "unknown",
      context: "abcdefgh",
      measuredTokens: undefined,
      source: "synthetic:mixed",
    },
  ]);

  const bySource = Object.fromEntries(
    result.sources.map((entry) => [entry.source, entry]),
  );
  assert.equal(bySource["synthetic:zero"].measuredTokensTotal, 0);
  assert.equal(bySource["synthetic:zero"].totalSignedError, 1);
  assert.equal(bySource["synthetic:missing"].measuredTokensTotal, null);
  assert.equal(bySource["synthetic:missing"].totalSignedError, null);
  assert.equal(bySource["synthetic:mixed"].measuredTokensTotal, 5);
  assert.equal(bySource["synthetic:mixed"].totalSignedError, -2);
  assert.equal(bySource["synthetic:mixed"].estimatedWeightCoverage, 3 / 5);
  assert.equal(bySource["synthetic:mixed"].sampleCoverage, 1 / 2);
});

test("flags a source with no measured rows even when global token coverage is high", () => {
  const result = summarizeEstimateSourceTokenCoverage([
    {
      id: "unmeasured",
      context: "x",
      measuredTokens: null,
      source: "synthetic:absent",
    },
    ...Array.from({ length: 20 }, (_, index) => ({
      id: `measured-${index}`,
      context: "m".repeat(400),
      measuredTokens: 100,
      source: "synthetic:present",
    })),
  ]);

  assert.ok(result.estimatedWeightCoverage > 0.98);
  const absent = result.sources.find(
    (entry) => entry.source === "synthetic:absent",
  );
  assert.equal(absent.estimatedWeightCoverage, 0);
  assert.equal(absent.sampleCount, 0);
  assert.equal(absent.measuredTokensTotal, null);
  assert.equal(absent.totalSignedError, null);
});

test("rounds Unicode estimates per item and changes to complete coverage when a later batch is measured", () => {
  const observations = [
    {
      id: "unicode-a",
      context: "😀",
      measuredTokens: null,
      source: "synthetic:unicode",
    },
    {
      id: "unicode-b",
      context: "😀",
      measuredTokens: null,
      source: "synthetic:unicode",
    },
    {
      id: "unicode-c",
      context: "😀",
      measuredTokens: null,
      source: "synthetic:unicode",
    },
  ];
  const before = summarizeEstimateSourceTokenCoverage(observations);
  const after = summarizeEstimateSourceTokenCoverage(
    observations.map((row) => ({ ...row, measuredTokens: 1 })),
  );

  assert.equal(before.totalEstimatedTokens, 3);
  assert.equal(before.estimatedWeightCoverage, 0);
  assert.equal(before.sampleCoverage, 0);
  assert.equal(after.coverageStatus, "complete");
  assert.equal(after.estimatedWeightCoverage, 1);
  assert.equal(after.sampleCoverage, 1);
  assert.equal(after.sources[0].measuredTokensTotal, 3);
  assert.equal(after.sources[0].totalSignedError, 0);
});

test("uses null for zero denominators and returns an empty, text-free report", () => {
  const empty = summarizeEstimateSourceTokenCoverage([]);
  assert.equal(empty.estimatedWeightCoverage, null);
  assert.equal(empty.sampleCoverage, null);
  assert.deepEqual(empty.sources, []);

  const zeroWeight = summarizeEstimateSourceTokenCoverage([
    { id: "empty", context: "", measuredTokens: 0, source: "synthetic:empty" },
  ]);
  assert.equal(zeroWeight.estimatedWeightCoverage, null);
  assert.equal(zeroWeight.sampleCoverage, 1);
  assert.equal(zeroWeight.sources[0].estimatedWeightCoverage, null);
});
