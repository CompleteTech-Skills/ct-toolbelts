import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateMeasurementCoverage } from "../packages/core/src/estimate-measurement-coverage.ts";

test("empty input reports empty status, null coverage, and zero totals", () => {
  const summary = summarizeEstimateMeasurementCoverage([]);

  assert.deepEqual(summary, {
    coverageStatus: "empty",
    estimatedWeightCoverage: null,
    totalObservations: 0,
    sampleCount: 0,
    unknownCount: 0,
    totalEstimatedTokens: 0,
    measuredEstimatedTokens: 0,
    unknownEstimatedTokens: 0,
    measuredTokensTotal: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
    missingBySource: [],
  });
});

test("unmeasured large skill with measured small tools exposes low estimated-weight coverage", () => {
  const largeSkillContext = "synthetic-skill-instructions ".repeat(16); // 464 code points -> 116 est
  const smallToolAContext = "tool-a"; // 6 code points -> 2 est
  const smallToolBContext = "tool-b-desc"; // 11 code points -> 3 est

  const summary = summarizeEstimateMeasurementCoverage([
    {
      id: "large-skill",
      context: largeSkillContext,
      measuredTokens: null,
      source: "synthetic:skills",
    },
    {
      id: "small-tool-a",
      context: smallToolAContext,
      measuredTokens: 2,
      source: "synthetic:tools",
    },
    {
      id: "small-tool-b",
      context: smallToolBContext,
      measuredTokens: 3,
      source: "synthetic:tools",
    },
  ]);

  assert.equal(summary.coverageStatus, "partial");
  assert.equal(summary.totalObservations, 3);
  assert.equal(summary.sampleCount, 2);
  assert.equal(summary.unknownCount, 1);
  assert.equal(summary.totalEstimatedTokens, 121);
  assert.equal(summary.measuredEstimatedTokens, 5);
  assert.equal(summary.unknownEstimatedTokens, 116);
  assert.equal(summary.measuredTokensTotal, 5);
  assert.equal(summary.totalAbsoluteError, 0);
  assert.equal(summary.meanAbsoluteError, 0);
  assert.equal(summary.estimatedWeightCoverage, 5 / 121);
  assert.deepEqual(summary.missingBySource, [
    {
      source: "synthetic:skills",
      ids: ["large-skill"],
      count: 1,
      estimatedTokens: 116,
    },
  ]);

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(largeSkillContext), false);
  assert.equal(serialized.includes(smallToolAContext), false);
  assert.equal(serialized.includes(smallToolBContext), false);
  assert.equal(serialized.includes("context"), false);
});

test("same set after missing count arrives becomes complete with full coverage", () => {
  const largeSkillContext = "synthetic-skill-instructions ".repeat(16); // 464 code points -> 116 est
  const smallToolAContext = "tool-a"; // 2 est
  const smallToolBContext = "tool-b-desc"; // 3 est

  const before = summarizeEstimateMeasurementCoverage([
    {
      id: "large-skill",
      context: largeSkillContext,
      source: "synthetic:skills",
    },
    {
      id: "small-tool-a",
      context: smallToolAContext,
      measuredTokens: 2,
      source: "synthetic:tools",
    },
    {
      id: "small-tool-b",
      context: smallToolBContext,
      measuredTokens: 3,
      source: "synthetic:tools",
    },
  ]);

  const after = summarizeEstimateMeasurementCoverage([
    {
      id: "large-skill",
      context: largeSkillContext,
      measuredTokens: 96,
      source: "synthetic:skills",
    },
    {
      id: "small-tool-a",
      context: smallToolAContext,
      measuredTokens: 2,
      source: "synthetic:tools",
    },
    {
      id: "small-tool-b",
      context: smallToolBContext,
      measuredTokens: 3,
      source: "synthetic:tools",
    },
  ]);

  assert.equal(before.coverageStatus, "partial");
  assert.equal(before.unknownCount, 1);
  assert.equal(before.estimatedWeightCoverage, 5 / 121);

  assert.equal(after.coverageStatus, "complete");
  assert.equal(after.totalObservations, 3);
  assert.equal(after.sampleCount, 3);
  assert.equal(after.unknownCount, 0);
  assert.equal(after.totalEstimatedTokens, 121);
  assert.equal(after.measuredEstimatedTokens, 121);
  assert.equal(after.unknownEstimatedTokens, 0);
  assert.equal(after.measuredTokensTotal, 101);
  assert.equal(after.totalAbsoluteError, 20);
  assert.equal(after.meanAbsoluteError, 20 / 3);
  assert.equal(after.estimatedWeightCoverage, 1);
  assert.deepEqual(after.missingBySource, []);
});

test("repeated IDs across sources remain separated in missingBySource", () => {
  const summary = summarizeEstimateMeasurementCoverage([
    {
      id: "shared-id",
      context: "synthetic-a", // 11 -> 3 est
      measuredTokens: null,
      source: "synthetic:source-b",
    },
    {
      id: "shared-id",
      context: "synthetic-longer-entry", // 22 -> 6 est
      measuredTokens: undefined,
      source: "synthetic:source-a",
    },
    {
      id: "shared-id",
      context: "abcd", // 4 -> 1 est
      measuredTokens: 1,
      source: "synthetic:source-c",
    },
  ]);

  assert.equal(summary.coverageStatus, "partial");
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 2);
  assert.equal(summary.totalEstimatedTokens, 10);
  assert.equal(summary.measuredEstimatedTokens, 1);
  assert.equal(summary.unknownEstimatedTokens, 9);
  assert.equal(summary.measuredTokensTotal, 1);
  assert.equal(summary.estimatedWeightCoverage, 0.1);
  assert.deepEqual(summary.missingBySource, [
    {
      source: "synthetic:source-a",
      ids: ["shared-id"],
      count: 1,
      estimatedTokens: 6,
    },
    {
      source: "synthetic:source-b",
      ids: ["shared-id"],
      count: 1,
      estimatedTokens: 3,
    },
  ]);
});

test("preserves repeated missing IDs within the same source without hiding weight", () => {
  const summary = summarizeEstimateMeasurementCoverage([
    {
      id: "dup-id",
      context: "abcd", // 1 est
      measuredTokens: null,
      source: "synthetic:same-source",
    },
    {
      id: "dup-id",
      context: "abcdefgh", // 2 est
      measuredTokens: undefined,
      source: "synthetic:same-source",
    },
  ]);

  assert.equal(summary.coverageStatus, "zero-coverage");
  assert.equal(summary.estimatedWeightCoverage, 0);
  assert.deepEqual(summary.missingBySource, [
    {
      source: "synthetic:same-source",
      ids: ["dup-id", "dup-id"],
      count: 2,
      estimatedTokens: 3,
    },
  ]);
});

test("preserves measured zero and keeps it distinct from unknown measurements", () => {
  const summary = summarizeEstimateMeasurementCoverage([
    {
      id: "measured-zero",
      context: "abcd", // 1 est
      measuredTokens: -0,
      source: "synthetic:zero-measured",
    },
    {
      id: "missing-item",
      context: "abcdefgh", // 2 est
      measuredTokens: null,
      source: "synthetic:missing",
    },
  ]);

  assert.equal(summary.coverageStatus, "partial");
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 1);
  assert.equal(summary.measuredEstimatedTokens, 1);
  assert.equal(summary.unknownEstimatedTokens, 2);
  assert.equal(Object.is(summary.measuredTokensTotal, 0), true);
  assert.equal(summary.totalAbsoluteError, 1);
  assert.equal(summary.meanAbsoluteError, 1);
  assert.equal(summary.estimatedWeightCoverage, 1 / 3);
  assert.deepEqual(summary.missingBySource, [
    {
      source: "synthetic:missing",
      ids: ["missing-item"],
      count: 1,
      estimatedTokens: 2,
    },
  ]);
});

test("distinguishes zero estimated weight from zero coverage", () => {
  const zeroWeightMeasured = summarizeEstimateMeasurementCoverage([
    {
      id: "empty-measured",
      context: "",
      measuredTokens: 0,
      source: "synthetic:empty",
    },
  ]);

  assert.equal(zeroWeightMeasured.coverageStatus, "zero-estimated-weight");
  assert.equal(zeroWeightMeasured.estimatedWeightCoverage, null);
  assert.equal(zeroWeightMeasured.sampleCount, 1);
  assert.equal(zeroWeightMeasured.unknownCount, 0);
  assert.equal(zeroWeightMeasured.totalEstimatedTokens, 0);
  assert.equal(zeroWeightMeasured.measuredEstimatedTokens, 0);
  assert.equal(zeroWeightMeasured.measuredTokensTotal, 0);
  assert.deepEqual(zeroWeightMeasured.missingBySource, []);

  const zeroWeightUnknown = summarizeEstimateMeasurementCoverage([
    {
      id: "empty-unknown",
      context: "",
      measuredTokens: null,
      source: "synthetic:empty",
    },
  ]);

  assert.equal(zeroWeightUnknown.coverageStatus, "zero-estimated-weight");
  assert.equal(zeroWeightUnknown.estimatedWeightCoverage, null);
  assert.equal(zeroWeightUnknown.sampleCount, 0);
  assert.equal(zeroWeightUnknown.unknownCount, 1);
  assert.deepEqual(zeroWeightUnknown.missingBySource, [
    {
      source: "synthetic:empty",
      ids: ["empty-unknown"],
      count: 1,
      estimatedTokens: 0,
    },
  ]);

  const zeroCoverage = summarizeEstimateMeasurementCoverage([
    {
      id: "empty-measured",
      context: "",
      measuredTokens: 0,
      source: "synthetic:empty",
    },
    {
      id: "unmeasured-non-empty",
      context: "abcdefgh", // 2 est
      measuredTokens: null,
      source: "synthetic:missing",
    },
  ]);

  assert.equal(zeroCoverage.coverageStatus, "zero-coverage");
  assert.equal(zeroCoverage.estimatedWeightCoverage, 0);
  assert.equal(zeroCoverage.sampleCount, 1);
  assert.equal(zeroCoverage.unknownCount, 1);
  assert.equal(zeroCoverage.totalEstimatedTokens, 2);
  assert.equal(zeroCoverage.measuredEstimatedTokens, 0);
  assert.equal(zeroCoverage.unknownEstimatedTokens, 2);
});

test("remains partial when an unknown zero-estimate item accompanies measured items", () => {
  const summary = summarizeEstimateMeasurementCoverage([
    {
      id: "measured-item",
      context: "abcdefgh", // 2 est
      measuredTokens: 2,
      source: "synthetic:measured",
    },
    {
      id: "unknown-empty-item",
      context: "", // 0 est
      measuredTokens: undefined,
      source: "synthetic:missing",
    },
  ]);

  assert.equal(summary.coverageStatus, "partial");
  assert.equal(summary.estimatedWeightCoverage, 1);
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 1);
  assert.deepEqual(summary.missingBySource, [
    {
      source: "synthetic:missing",
      ids: ["unknown-empty-item"],
      count: 1,
      estimatedTokens: 0,
    },
  ]);
});

test("propagates validation errors from compareItemEstimates without leaking context text", () => {
  const secretText = "synthetic-do-not-leak";

  assert.throws(() => summarizeEstimateMeasurementCoverage(null), TypeError);
  assert.throws(
    () =>
      summarizeEstimateMeasurementCoverage([
        {
          id: "invalid",
          context: secretText,
          measuredTokens: -1,
          source: "synthetic:invalid",
        },
      ]),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secretText), false);
      return true;
    },
  );
});

test("does not mutate the input observations array or entries", () => {
  const entry = Object.freeze({
    id: "frozen-item",
    context: "abcd",
    measuredTokens: 1,
    source: "synthetic:frozen",
  });
  const observations = Object.freeze([entry]);

  const summary = summarizeEstimateMeasurementCoverage(observations);

  assert.equal(summary.coverageStatus, "complete");
  assert.equal(summary.estimatedWeightCoverage, 1);
  assert.equal(summary.measuredTokensTotal, 1);
});
