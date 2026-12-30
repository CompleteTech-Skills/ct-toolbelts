import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateErrorsByDeliveryStage } from "../packages/core/src/estimate-error-by-delivery-stage.ts";

test("pools uneven stage groups and opposing errors using measured token totals", () => {
  const report = reportEstimateErrorsByDeliveryStage([
    {
      id: "synthetic-small-under",
      context: "abcd", // estimate 1, measured 2: error -1
      measuredTokens: 2,
      stage: "skill-summary",
    },
    {
      id: "synthetic-large-over",
      context: "a".repeat(40), // estimate 10, measured 1: error +9
      measuredTokens: 1,
      stage: "expanded-skill",
    },
    {
      id: "synthetic-more-under",
      context: "abcd", // estimate 1, measured 2: error -1
      measuredTokens: 2,
      stage: "skill-summary",
    },
  ]);

  assert.deepEqual(report.stages["skill-summary"], {
    totalObservations: 2,
    sampleCount: 2,
    unknownCount: 0,
    sampleCoverage: 1,
    totalMeasuredTokens: 4,
    totalAbsoluteError: 2,
    totalSignedError: -2,
    absoluteErrorRatio: 0.5,
    signedBias: -0.5,
  });
  assert.deepEqual(report.stages["expanded-skill"], {
    totalObservations: 1,
    sampleCount: 1,
    unknownCount: 0,
    sampleCoverage: 1,
    totalMeasuredTokens: 1,
    totalAbsoluteError: 9,
    totalSignedError: 9,
    absoluteErrorRatio: 9,
    signedBias: 9,
  });
  assert.deepEqual(report.overall, {
    totalObservations: 3,
    sampleCount: 3,
    unknownCount: 0,
    sampleCoverage: 1,
    totalMeasuredTokens: 5,
    totalAbsoluteError: 11,
    totalSignedError: 7,
    absoluteErrorRatio: 11 / 5,
    signedBias: 7 / 5,
  });
  assert.equal(report.stages["tool-definition"].sampleCoverage, null);
  assert.equal(report.stages["partial-lookup"].sampleCoverage, null);
});

test("keeps Unicode estimates, unknown measurements, and measured zero distinct", () => {
  const context = "a\u{10437}b\u{1F600}c"; // five code points -> estimate 2
  const report = reportEstimateErrorsByDeliveryStage([
    {
      id: "synthetic-unicode",
      context,
      measuredTokens: 0,
      stage: "tool-definition",
    },
    {
      id: "synthetic-unknown",
      context: "lookup",
      measuredTokens: null,
      stage: "partial-lookup",
    },
  ]);

  assert.equal(report.stages["tool-definition"].sampleCount, 1);
  assert.equal(report.stages["tool-definition"].totalMeasuredTokens, 0);
  assert.equal(report.stages["tool-definition"].absoluteErrorRatio, null);
  assert.equal(report.stages["tool-definition"].signedBias, null);
  assert.equal(report.stages["partial-lookup"].sampleCount, 0);
  assert.equal(report.stages["partial-lookup"].unknownCount, 1);
  assert.equal(report.stages["partial-lookup"].sampleCoverage, 0);
  assert.equal(report.overall.sampleCount, 1);
  assert.equal(report.overall.unknownCount, 1);
  assert.equal(report.overall.totalAbsoluteError, 2);
  assert.equal(JSON.stringify(report).includes(context), false);
  assert.equal(JSON.stringify(report).includes("context"), false);
});

test("empty input returns all stages with undefined ratios", () => {
  const report = reportEstimateErrorsByDeliveryStage([]);

  assert.equal(report.overall.totalObservations, 0);
  assert.equal(report.overall.sampleCoverage, null);
  assert.equal(report.overall.absoluteErrorRatio, null);
  assert.equal(report.overall.signedBias, null);
  for (const stage of Object.values(report.stages)) {
    assert.equal(stage.totalObservations, 0);
    assert.equal(stage.sampleCoverage, null);
    assert.equal(stage.absoluteErrorRatio, null);
    assert.equal(stage.signedBias, null);
  }
});
