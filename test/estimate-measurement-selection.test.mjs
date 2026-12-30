import assert from "node:assert/strict";
import test from "node:test";
import { compareItemEstimateSelection } from "../packages/core/src/estimate-measurement-selection.ts";

const observation = (id, source, estimatedTokens, measuredTokens) => ({
  id,
  source,
  context: "x".repeat(estimatedTokens * 4),
  measuredTokens,
});

test("separates measured tiny items from unmeasured large items within each source", () => {
  const report = compareItemEstimateSelection(
    [
      observation("tiny-measured", "synthetic:a", 1, 1),
      observation("large-missing", "synthetic:a", 10, null),
    ],
    [2, 5],
  );
  assert.deepEqual(report.bySource[0], {
    source: "synthetic:a",
    measured: {
      itemCount: 1,
      estimatedTokens: 1,
      medianEstimatedTokens: 1,
      maximumEstimatedTokens: 1,
    },
    unmeasured: {
      itemCount: 1,
      estimatedTokens: 10,
      medianEstimatedTokens: 10,
      maximumEstimatedTokens: 10,
    },
    estimatedTokenMeasurementShare: 1 / 11,
    bands: [
      {
        lowerInclusive: 0,
        upperExclusive: 2,
        measuredCount: 1,
        unmeasuredCount: 0,
        hasMeasuredExample: true,
      },
      {
        lowerInclusive: 2,
        upperExclusive: 5,
        measuredCount: 0,
        unmeasuredCount: 0,
        hasMeasuredExample: false,
      },
      {
        lowerInclusive: 5,
        upperExclusive: null,
        measuredCount: 0,
        unmeasuredCount: 1,
        hasMeasuredExample: false,
      },
    ],
  });
});

test("reports reverse imbalance, source differences, and per-source estimated-token share", () => {
  const report = compareItemEstimateSelection(
    [
      observation("large-measured", "synthetic:a", 10, 9),
      observation("tiny-missing", "synthetic:a", 1, null),
      observation("small-measured", "synthetic:b", 1, 1),
      observation("large-missing-b", "synthetic:b", 10, undefined),
    ],
    [2, 10],
  );
  assert.deepEqual(
    report.bySource.map((source) => source.source),
    ["synthetic:a", "synthetic:b"],
  );
  assert.equal(report.bySource[0].estimatedTokenMeasurementShare, 10 / 11);
  assert.equal(report.bySource[1].estimatedTokenMeasurementShare, 1 / 11);
  assert.equal(report.bySource[0].measured.medianEstimatedTokens, 10);
  assert.equal(report.bySource[0].unmeasured.medianEstimatedTokens, 1);
  assert.equal(report.bySource[1].bands[1].hasMeasuredExample, false);
  assert.equal(report.bySource[1].bands[2].hasMeasuredExample, false);
});

test("exact band edges enter the band starting at that edge and measured zero remains measured", () => {
  const report = compareItemEstimateSelection(
    [
      observation("at-two-zero", "synthetic:a", 2, 0),
      observation("at-five-missing", "synthetic:a", 5, null),
    ],
    [2, 5],
  );
  const source = report.bySource[0];
  assert.equal(source.measured.itemCount, 1);
  assert.equal(source.measured.estimatedTokens, 2);
  assert.equal(source.bands[0].measuredCount, 0);
  assert.equal(source.bands[1].measuredCount, 1);
  assert.equal(source.bands[2].unmeasuredCount, 1);
});

test("uses the midpoint of the two middle estimates for an even-sized distribution", () => {
  const report = compareItemEstimateSelection(
    [
      observation("measured-one", "synthetic:a", 1, 1),
      observation("measured-five", "synthetic:a", 5, 5),
      observation("missing-three", "synthetic:a", 3, null),
      observation("missing-nine", "synthetic:a", 9, undefined),
    ],
    [],
  );
  assert.equal(report.bySource[0].measured.medianEstimatedTokens, 3);
  assert.equal(report.bySource[0].unmeasured.medianEstimatedTokens, 6);
});

test("empty bands, sources without measurements, empty input, and invalid edges are explicit", () => {
  const report = compareItemEstimateSelection(
    [observation("missing", "synthetic:empty", 0, null)],
    [1],
  );
  assert.equal(report.bySource[0].measured.medianEstimatedTokens, null);
  assert.equal(report.bySource[0].estimatedTokenMeasurementShare, null);
  assert.deepEqual(
    report.bySource[0].bands.map((band) => band.hasMeasuredExample),
    [false, false],
  );
  assert.deepEqual(compareItemEstimateSelection([], []).bySource, []);
  assert.throws(() => compareItemEstimateSelection([], [2, 2]), RangeError);
  assert.throws(() => compareItemEstimateSelection([], [-1]), RangeError);
});

test("result contains no observation text", () => {
  const privateText = "synthetic-private-observation";
  const result = compareItemEstimateSelection(
    [
      {
        id: "label",
        source: "synthetic:a",
        context: privateText,
        measuredTokens: 2,
      },
    ],
    [],
  );
  assert.equal(JSON.stringify(result).includes(privateText), false);
  assert.equal(JSON.stringify(result).includes("label"), false);
});
