import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateStageSourceBias } from "../packages/core/src/estimate-stage-source-bias.ts";

test("detects reversal caused by different proportions of summaries and expanded instructions", () => {
  // Synthetic setup:
  // In both stages, source-b has a LOWER signed error than source-a (by -2):
  //   skill-summary:  source-a = +2, source-b = 0
  //   expanded-skill: source-a = +10, source-b = +8
  // Because source-a is mostly skill-summary (3 vs 1) and source-b is mostly
  // expanded-skill (1 vs 3), the pooled observed mean reverses the ranking:
  //   source-a observed mean = (2 + 2 + 2 + 10) / 4 = +4
  //   source-b observed mean = (0 + 8 + 8 + 8) / 4  = +6
  // Equal-weight mean across shared stages restores the true direction:
  //   source-a adjusted mean = (2 + 10) / 2 = +6
  //   source-b adjusted mean = (0 + 8) / 2  = +4
  const report = compareEstimateStageSourceBias(
    [
      {
        id: "synthetic-a-sum-1",
        source: "synthetic-a",
        stage: "skill-summary",
        context: "a".repeat(16), // estimate 4, measured 2 -> +2
        measuredTokens: 2,
      },
      {
        id: "synthetic-a-sum-2",
        source: "synthetic-a",
        stage: "skill-summary",
        context: "a".repeat(16),
        measuredTokens: 2,
      },
      {
        id: "synthetic-a-sum-3",
        source: "synthetic-a",
        stage: "skill-summary",
        context: "a".repeat(16),
        measuredTokens: 2,
      },
      {
        id: "synthetic-a-exp-1",
        source: "synthetic-a",
        stage: "expanded-skill",
        context: "a".repeat(48), // estimate 12, measured 2 -> +10
        measuredTokens: 2,
      },
      {
        id: "synthetic-b-sum-1",
        source: "synthetic-b",
        stage: "skill-summary",
        context: "b".repeat(16), // estimate 4, measured 4 -> 0
        measuredTokens: 4,
      },
      {
        id: "synthetic-b-exp-1",
        source: "synthetic-b",
        stage: "expanded-skill",
        context: "b".repeat(48), // estimate 12, measured 4 -> +8
        measuredTokens: 4,
      },
      {
        id: "synthetic-b-exp-2",
        source: "synthetic-b",
        stage: "expanded-skill",
        context: "b".repeat(48),
        measuredTokens: 4,
      },
      {
        id: "synthetic-b-exp-3",
        source: "synthetic-b",
        stage: "expanded-skill",
        context: "b".repeat(48),
        measuredTokens: 4,
      },
    ],
    ["synthetic-a", "synthetic-b"],
  );

  assert.equal(report.hasSharedEvidence, true);
  assert.deepEqual(report.includedStages, ["skill-summary", "expanded-skill"]);
  assert.deepEqual(report.missingStages, ["tool-definition", "partial-lookup"]);
  assert.deepEqual(report.stageSampleCounts["skill-summary"], {
    left: 3,
    right: 1,
    leftUnknown: 0,
    rightUnknown: 0,
  });
  assert.deepEqual(report.stageSampleCounts["expanded-skill"], {
    left: 1,
    right: 3,
    leftUnknown: 0,
    rightUnknown: 0,
  });
  assert.deepEqual(report.stageSampleCounts["tool-definition"], {
    left: 0,
    right: 0,
    leftUnknown: 0,
    rightUnknown: 0,
  });

  assert.equal(report.left.observedMeanSignedError, 4);
  assert.equal(report.left.adjustedMeanSignedError, 6);
  assert.equal(report.right.observedMeanSignedError, 6);
  assert.equal(report.right.adjustedMeanSignedError, 4);

  assert.equal(report.comparison.observedDifference, 2);
  assert.equal(report.comparison.adjustedDifference, -2);
  assert.equal(report.comparison.directionReversed, true);
  assert.equal(report.comparison.stageMixMayExplainDifference, true);
  assert.equal(report.excludedObservationCount, 0);
});

test("handles partial tool lookups, Unicode rounding, and keeps missing distinct from measured zero", () => {
  // "a\u{10437}b\u{1F600}c" has 5 Unicode code points (7 UTF-16 code units).
  // estimateItemSize counts code points: ceil(5 / 4) = 2 tokens.
  const unicodeContext = "a\u{10437}b\u{1F600}c";
  const secretMarker = "SECRET_CONTEXT_MARKER_99";

  const report = compareEstimateStageSourceBias(
    [
      {
        id: "synthetic-a-partial-zero",
        source: "synthetic-a",
        stage: "partial-lookup",
        context: unicodeContext, // estimate 2, measured 0 -> +2
        measuredTokens: 0,
      },
      {
        id: "synthetic-b-partial-zero",
        source: "synthetic-b",
        stage: "partial-lookup",
        context: unicodeContext, // estimate 2, measured 0 -> +2
        measuredTokens: 0,
      },
      {
        id: "synthetic-a-partial-unknown",
        source: "synthetic-a",
        stage: "partial-lookup",
        context: secretMarker,
        measuredTokens: null,
      },
      {
        id: "synthetic-b-tool-unknown",
        source: "synthetic-b",
        stage: "tool-definition",
        context: "ignored-unknown",
        measuredTokens: undefined,
      },
      {
        id: "synthetic-a-tool-measured",
        source: "synthetic-a",
        stage: "tool-definition",
        context: "abcd", // estimate 1, measured 1 -> 0
        measuredTokens: 1,
      },
      {
        id: "synthetic-third-source",
        source: "synthetic-c",
        stage: "partial-lookup",
        context: "x".repeat(40),
        measuredTokens: 1,
      },
    ],
    ["synthetic-a", "synthetic-b"],
  );

  assert.equal(report.hasSharedEvidence, true);
  assert.deepEqual(report.includedStages, ["partial-lookup"]);
  assert.deepEqual(report.missingStages, [
    "skill-summary",
    "expanded-skill",
    "tool-definition",
  ]);
  assert.deepEqual(report.stageSampleCounts["partial-lookup"], {
    left: 1,
    right: 1,
    leftUnknown: 1,
    rightUnknown: 0,
  });
  assert.deepEqual(report.stageSampleCounts["tool-definition"], {
    left: 1,
    right: 0,
    leftUnknown: 0,
    rightUnknown: 1,
  });

  // Measured zero is counted in sampleCount and contributes signedError = 2 - 0 = +2.
  assert.equal(report.left.stages["partial-lookup"].meanSignedError, 2);
  assert.equal(report.right.stages["partial-lookup"].meanSignedError, 2);
  assert.equal(report.left.stages["partial-lookup"].unknownCount, 1);
  assert.equal(report.right.stages["tool-definition"].meanSignedError, null);
  assert.equal(report.right.stages["tool-definition"].unknownCount, 1);

  assert.equal(report.left.observedMeanSignedError, 1);
  assert.equal(report.left.adjustedMeanSignedError, 2);
  assert.equal(report.right.observedMeanSignedError, 2);
  assert.equal(report.right.adjustedMeanSignedError, 2);
  assert.equal(report.comparison.observedDifference, 1);
  assert.equal(report.comparison.adjustedDifference, 0);
  assert.equal(report.comparison.directionReversed, false);
  assert.equal(report.comparison.stageMixMayExplainDifference, true);
  assert.equal(report.excludedObservationCount, 1);

  // Never leak context text or include a context property.
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(unicodeContext), false);
  assert.equal(serialized.includes(secretMarker), false);
  assert.equal(serialized.includes('"context"'), false);
});

test("returns no adjusted comparison when sources share no measured stages", () => {
  const report = compareEstimateStageSourceBias(
    [
      {
        id: "synthetic-a-only-summary",
        source: "synthetic-a",
        stage: "skill-summary",
        context: "abcd",
        measuredTokens: 2,
      },
      {
        id: "synthetic-b-only-expanded",
        source: "synthetic-b",
        stage: "expanded-skill",
        context: "a".repeat(8),
        measuredTokens: 1,
      },
      {
        id: "synthetic-b-summary-unknown",
        source: "synthetic-b",
        stage: "skill-summary",
        context: "abcd",
        measuredTokens: null,
      },
    ],
    ["synthetic-a", "synthetic-b"],
  );

  assert.equal(report.hasSharedEvidence, false);
  assert.deepEqual(report.includedStages, []);
  assert.deepEqual(report.missingStages, [
    "skill-summary",
    "expanded-skill",
    "tool-definition",
    "partial-lookup",
  ]);
  assert.equal(report.left.observedMeanSignedError, -1);
  assert.equal(report.right.observedMeanSignedError, 1);
  assert.equal(report.left.adjustedMeanSignedError, null);
  assert.equal(report.right.adjustedMeanSignedError, null);
  assert.equal(report.comparison.observedDifference, 2);
  assert.equal(report.comparison.adjustedDifference, null);
  assert.equal(report.comparison.directionReversed, false);
  assert.equal(report.comparison.stageMixMayExplainDifference, false);
  assert.equal(report.stageSampleCounts["skill-summary"].right, 0);
  assert.equal(report.stageSampleCounts["skill-summary"].rightUnknown, 1);
});

test("handles empty input and sparse samples without fabricating comparisons", () => {
  const emptyReport = compareEstimateStageSourceBias(
    [],
    ["synthetic-a", "synthetic-b"],
  );
  assert.equal(emptyReport.hasSharedEvidence, false);
  assert.deepEqual(emptyReport.includedStages, []);
  assert.equal(emptyReport.left.sampleCount, 0);
  assert.equal(emptyReport.right.sampleCount, 0);
  assert.equal(emptyReport.left.observedMeanSignedError, null);
  assert.equal(emptyReport.right.observedMeanSignedError, null);
  assert.equal(emptyReport.left.adjustedMeanSignedError, null);
  assert.equal(emptyReport.right.adjustedMeanSignedError, null);
  assert.equal(emptyReport.comparison.observedDifference, null);
  assert.equal(emptyReport.comparison.adjustedDifference, null);

  const singleSideReport = compareEstimateStageSourceBias(
    [
      {
        id: "synthetic-sparse-1",
        source: "synthetic-a",
        stage: "partial-lookup",
        context: "ab", // estimate 1, measured 1 -> 0
        measuredTokens: 1,
      },
    ],
    ["synthetic-a", "synthetic-b"],
  );
  assert.equal(singleSideReport.hasSharedEvidence, false);
  assert.equal(singleSideReport.left.sampleCount, 1);
  assert.equal(singleSideReport.left.observedMeanSignedError, 0);
  assert.equal(singleSideReport.right.sampleCount, 0);
  assert.equal(singleSideReport.right.observedMeanSignedError, null);
  assert.equal(singleSideReport.comparison.observedDifference, null);
  assert.equal(singleSideReport.comparison.adjustedDifference, null);
});

test("validates inputs strictly without side effects", () => {
  const validObs = [
    {
      id: "synthetic-valid",
      source: "synthetic-a",
      stage: "skill-summary",
      context: "abcd",
      measuredTokens: 1,
    },
  ];
  const snapshot = structuredClone(validObs);

  assert.throws(
    () => compareEstimateStageSourceBias(null, ["synthetic-a", "synthetic-b"]),
    TypeError,
  );
  assert.throws(
    () => compareEstimateStageSourceBias(validObs, ["synthetic-a"]),
    TypeError,
  );
  assert.throws(
    () => compareEstimateStageSourceBias(validObs, [" ", "synthetic-b"]),
    TypeError,
  );
  assert.throws(
    () =>
      compareEstimateStageSourceBias(validObs, ["synthetic-a", "synthetic-a"]),
    RangeError,
  );
  assert.throws(
    () =>
      compareEstimateStageSourceBias(
        [
          {
            id: "synthetic-bad-stage",
            source: "synthetic-a",
            stage: "not-a-stage",
            context: "abcd",
            measuredTokens: 1,
          },
        ],
        ["synthetic-a", "synthetic-b"],
      ),
    TypeError,
  );
  assert.throws(
    () =>
      compareEstimateStageSourceBias(
        [
          {
            id: "synthetic-negative",
            source: "synthetic-a",
            stage: "skill-summary",
            context: "abcd",
            measuredTokens: -1,
          },
        ],
        ["synthetic-a", "synthetic-b"],
      ),
    RangeError,
  );

  assert.deepEqual(validObs, snapshot);
});
