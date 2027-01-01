import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateRepeatRevisionSeparation } from "../packages/core/src/estimate-repeat-revision-separation.ts";

function observation(source, id, context, measuredTokens) {
  return { source, id, context, measuredTokens };
}

function pairwiseDisagrees(revisions) {
  const known = revisions
    .map((revision) => revision.measuredRange)
    .filter((range) => range !== null);
  return known.some((left, index) =>
    known
      .slice(index + 1)
      .some((right) => left.min !== right.min || left.max !== right.max),
  );
}

test("agrees with a pairwise reference across reordered synthetic fixtures", () => {
  const fixtures = [
    [
      observation("synthetic:a", "ordered", "fixture text one", 0),
      observation("synthetic:a", "ordered", "fixture text one", 2),
      observation("synthetic:a", "ordered", "fixture text two", 0),
      observation("synthetic:a", "ordered", "fixture text two", 2),
      observation("synthetic:a", "ordered", "fixture text three", 0),
      observation("synthetic:a", "ordered", "fixture text three", 2),
      observation("synthetic:a", "ordered", "fixture text four", 0),
      observation("synthetic:a", "ordered", "fixture text four", 2),
      observation("synthetic:a", "ordered", "fixture text five", 0),
      observation("synthetic:a", "ordered", "fixture text five", 2),
    ],
    [
      observation("synthetic:a", "counts", "fixture count one", 0),
      observation("synthetic:a", "counts", "fixture count one", 0),
      observation("synthetic:a", "counts", "fixture count two", 0),
      observation("synthetic:a", "counts", "fixture count two", null),
      observation("synthetic:a", "counts", "fixture count two", undefined),
    ],
    [
      observation("synthetic:a", "zero", "fixture zero one", 0),
      observation("synthetic:a", "zero", "fixture zero two", 0),
      observation("synthetic:a", "zero", "fixture zero three", null),
    ],
    [
      observation("synthetic:a", "outlier", "fixture outlier one", 4),
      observation("synthetic:a", "outlier", "fixture outlier two", 4),
      observation("synthetic:a", "outlier", "fixture outlier three", 4),
      observation("synthetic:a", "outlier", "fixture outlier four", 9),
    ],
    [
      observation("synthetic:a", "unknown", "fixture unknown one", null),
      observation("synthetic:a", "unknown", "fixture unknown two", undefined),
    ],
    [
      observation("synthetic:a", "boundary", "fixture boundary one", 1),
      observation("synthetic:a", "boundary", "fixture boundary two", 8),
      observation("synthetic:b", "boundary", "fixture boundary one", 2),
      observation("synthetic:b", "boundary", "fixture boundary two", 2),
    ],
  ];

  for (const observations of fixtures) {
    for (const ordered of [observations, [...observations].reverse()]) {
      const report = reportEstimateRepeatRevisionSeparation(ordered);
      for (const group of report.groups) {
        assert.equal(
          group.acrossRevisionDisagreement,
          pairwiseDisagrees(group.revisions),
          `${group.source}/${group.id}`,
        );
      }
    }
  }

  const counts = reportEstimateRepeatRevisionSeparation(fixtures[1]).groups[0];
  assert.deepEqual(
    counts.revisions
      .map((revision) => [revision.observationCount, revision.measuredRange])
      .sort((left, right) => left[0] - right[0]),
    [
      [2, { min: 0, max: 0, spread: 0 }],
      [3, { min: 0, max: 0, spread: 0 }],
    ],
  );
  assert.equal(counts.acrossRevisionDisagreement, false);
  assert.equal(
    reportEstimateRepeatRevisionSeparation(fixtures[2]).groups[0]
      .acrossRevisionDisagreement,
    false,
  );
  assert.equal(
    reportEstimateRepeatRevisionSeparation(fixtures[3]).groups[0]
      .acrossRevisionDisagreement,
    true,
  );
  assert.equal(
    reportEstimateRepeatRevisionSeparation(fixtures[4]).groups[0]
      .acrossRevisionDisagreement,
    false,
  );

  const boundary = reportEstimateRepeatRevisionSeparation(fixtures[5]);
  assert.equal(boundary.groups.length, 2);
  assert.equal(
    boundary.groups.find((group) => group.source === "synthetic:a")
      .acrossRevisionDisagreement,
    true,
  );
  assert.equal(
    boundary.groups.find((group) => group.source === "synthetic:b")
      .acrossRevisionDisagreement,
    false,
  );
});

test("preserves within-text disagreement and each item's estimate", () => {
  const report = reportEstimateRepeatRevisionSeparation([
    observation("synthetic:estimate", "item", "fixture text alpha", 2),
    observation("synthetic:estimate", "item", "fixture text alpha", 5),
    observation("synthetic:estimate", "item", "fixture text beta", 2),
    observation("synthetic:estimate", "item", "fixture text beta", 5),
  ]);
  const group = report.groups[0];
  assert.equal(group.withinTextDisagreement, true);
  assert.equal(group.acrossRevisionDisagreement, false);
  assert.equal(group.disagreement, "within-text");
  assert.deepEqual(
    group.revisions.map((revision) => revision.estimatedTokens),
    [5, 5],
  );
  assert.equal(JSON.stringify(report).includes("fixture text"), false);
});

test("handles many equal-range revisions without exposing fixture text", () => {
  const observations = Array.from({ length: 1200 }, (_, index) =>
    observation(
      "synthetic:large",
      "many",
      `fixture delivered text ${index}`,
      3,
    ),
  );
  const report = reportEstimateRepeatRevisionSeparation(observations);
  assert.equal(report.groups.length, 1);
  assert.equal(report.groups[0].revisionCount, 1200);
  assert.equal(report.groups[0].acrossRevisionDisagreement, false);
  assert.equal(
    JSON.stringify(report).includes("fixture delivered text"),
    false,
  );
});
