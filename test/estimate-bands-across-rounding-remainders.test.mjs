import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { reportEstimateErrorByRoundingRemainder } from "../packages/core/src/estimate-error-by-rounding-remainder.ts";
import { reportEstimateMeasurementResolution } from "../packages/core/src/estimate-measurement-resolution.ts";

// All contexts, IDs, and readings in this test are synthetic fixtures.
// They verify accounting behavior only and make no real accuracy claim.

function codePointCount(text) {
  return [...text].length;
}

function buildSharedSyntheticTable() {
  const contexts = {
    // 5..8 Unicode code points all map to ceil(codePoints / 4) = 2.
    // Supplementary characters (😀) ensure code point count differs from UTF-16 length.
    rem1: "😀bcde", // 5 code points, 6 UTF-16 units, remainder 1
    rem2: "😀bcdef", // 6 code points, 7 UTF-16 units, remainder 2
    rem3: "😀bcdefg", // 7 code points, 8 UTF-16 units, remainder 3
    rem0: "😀bcdefgh", // 8 code points, 9 UTF-16 units, remainder 0
    missing: "αβγδεζ", // 6 code points, 6 UTF-16 units, remainder 2
  };

  return [
    // synthetic:alpha: all four remainders in estimate band 2, repeated reading, missing reading
    {
      source: "synthetic:alpha",
      id: "synthetic-rem-1",
      revision: "r1",
      observationId: "obs-1a",
      context: contexts.rem1,
      measuredTokens: 1,
    },
    {
      source: "synthetic:alpha",
      id: "synthetic-rem-1",
      revision: "r1",
      observationId: "obs-1b",
      context: contexts.rem1,
      measuredTokens: 3,
    },
    {
      source: "synthetic:alpha",
      id: "synthetic-rem-2",
      revision: "r1",
      observationId: "obs-2",
      context: contexts.rem2,
      measuredTokens: 2,
    },
    {
      source: "synthetic:alpha",
      id: "synthetic-rem-3",
      revision: "r1",
      observationId: "obs-3",
      context: contexts.rem3,
      measuredTokens: 4,
    },
    {
      source: "synthetic:alpha",
      id: "synthetic-rem-0",
      revision: "r1",
      observationId: "obs-0",
      context: contexts.rem0,
      measuredTokens: 1,
    },
    {
      source: "synthetic:alpha",
      id: "synthetic-missing",
      revision: "r1",
      observationId: "obs-missing",
      context: contexts.missing,
      measuredTokens: null,
    },

    // synthetic:beta: same IDs from a second synthetic source
    {
      source: "synthetic:beta",
      id: "synthetic-rem-1",
      revision: "r1",
      observationId: "obs-1a",
      context: contexts.rem1,
      measuredTokens: 2,
    },
    {
      source: "synthetic:beta",
      id: "synthetic-rem-1",
      revision: "r1",
      observationId: "obs-1b",
      context: contexts.rem1,
      measuredTokens: 2,
    },
    {
      source: "synthetic:beta",
      id: "synthetic-rem-2",
      revision: "r1",
      observationId: "obs-2",
      context: contexts.rem2,
      measuredTokens: 5,
    },
    {
      source: "synthetic:beta",
      id: "synthetic-rem-3",
      revision: "r1",
      observationId: "obs-3",
      context: contexts.rem3,
      measuredTokens: 1,
    },
    {
      source: "synthetic:beta",
      id: "synthetic-rem-0",
      revision: "r1",
      observationId: "obs-0",
      context: contexts.rem0,
      measuredTokens: 3,
    },
    {
      source: "synthetic:beta",
      id: "synthetic-missing",
      revision: "r1",
      observationId: "obs-missing",
      context: contexts.missing,
      measuredTokens: null,
    },
  ];
}

function splitForPairing(rows) {
  const deliveries = rows.map(
    ({ source, id, revision, observationId, context }) => ({
      source,
      id,
      revision,
      observationId,
      context,
    }),
  );
  const readings = rows.map(
    ({ source, id, revision, observationId, measuredTokens }) => ({
      source,
      id,
      revision,
      observationId,
      measuredTokens,
    }),
  );
  return { deliveries, readings };
}

function reconcileIndependently(rows) {
  const emptyGroup = (remainder) => ({
    remainder,
    observationCount: 0,
    sampleCount: 0,
    missingMeasurementCount: 0,
    unmatchedDeliveryCount: 0,
    conflictingDeliveryCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    totalRoundingContribution: 0,
    totalUnderlyingRatioError: 0,
  });

  const overall = [0, 1, 2, 3].map(emptyGroup);
  const bySource = new Map();

  for (const row of rows) {
    const cp = codePointCount(row.context);
    const remainder = cp % 4;
    const estimate = Math.ceil(cp / 4);
    const exactRatio = cp / 4;

    if (!bySource.has(row.source)) {
      bySource.set(row.source, [0, 1, 2, 3].map(emptyGroup));
    }
    const sourceGroups = bySource.get(row.source);

    for (const target of [overall[remainder], sourceGroups[remainder]]) {
      target.observationCount += 1;
      if (row.measuredTokens === null || row.measuredTokens === undefined) {
        target.missingMeasurementCount += 1;
      } else {
        const signed = estimate - row.measuredTokens;
        target.sampleCount += 1;
        target.totalSignedError += signed;
        target.totalAbsoluteError += Math.abs(signed);
        target.totalRoundingContribution += estimate - exactRatio;
        target.totalUnderlyingRatioError += exactRatio - row.measuredTokens;
      }
    }
  }

  return { overall, bySource };
}

test("shared synthetic table reconciles all four remainders in one estimate band", () => {
  const rows = buildSharedSyntheticTable();
  const { deliveries, readings } = splitForPairing(rows);

  const resolution = reportEstimateMeasurementResolution(rows);
  const pairing = pairEstimateMeasurements(deliveries, readings);
  const remainderReport = reportEstimateErrorByRoundingRemainder(
    deliveries,
    pairing,
  );

  // Confirm supplementary characters actually differ between code points and UTF-16 length.
  for (const row of rows) {
    if (row.id.startsWith("synthetic-rem-")) {
      assert.equal(codePointCount(row.context), row.context.length - 1);
      assert.equal(Math.ceil(codePointCount(row.context) / 4), 2);
    }
  }

  // Resolution groups stay separated by source and hide context text.
  assert.equal(resolution.observationCount, 12);
  assert.equal(resolution.knownCount, 10);
  assert.equal(resolution.unknownCount, 2);
  assert.equal(resolution.groups.length, 2);

  const [alpha, beta] = resolution.groups;
  assert.equal(alpha.source, "synthetic:alpha");
  assert.equal(alpha.estimatedTokens, 2);
  assert.equal(alpha.itemCount, 5);
  assert.equal(alpha.knownCount, 5);
  assert.equal(alpha.unknownCount, 1);
  assert.deepEqual(alpha.measuredRange, { min: 1, max: 4 });
  assert.equal(alpha.measurementsDisagree, true);
  assert.equal(alpha.distinctItemsDisagree, true);

  assert.equal(beta.source, "synthetic:beta");
  assert.equal(beta.estimatedTokens, 2);
  assert.equal(beta.itemCount, 5);
  assert.equal(beta.knownCount, 5);
  assert.equal(beta.unknownCount, 1);
  assert.deepEqual(beta.measuredRange, { min: 1, max: 5 });
  assert.equal(beta.measurementsDisagree, true);
  assert.equal(beta.distinctItemsDisagree, true);

  // Independent reconciliation of overall and per-source rounding remainder groups.
  const expected = reconcileIndependently(rows);
  assert.deepEqual(remainderReport.groups, expected.overall);
  assert.equal(remainderReport.deliveryCount, 12);
  assert.equal(remainderReport.pairedSampleCount, 10);
  assert.equal(remainderReport.missingMeasurementCount, 2);
  assert.equal(remainderReport.unmatchedDeliveryCount, 0);
  assert.equal(remainderReport.conflictingDeliveryCount, 0);

  for (const sourceReport of remainderReport.sources) {
    const expectedGroups = expected.bySource.get(sourceReport.source);
    assert.ok(expectedGroups);
    assert.deepEqual(
      sourceReport.groups.map(({ observations: _obs, ...rest }) => rest),
      expectedGroups,
    );
  }

  // Context strings never leak into either report.
  const serialized = JSON.stringify({ resolution, remainderReport });
  for (const row of rows) {
    assert.equal(serialized.includes(row.context), false);
  }
});

test("separates within-item repeated reading disagreement from cross-item disagreement", () => {
  const rows = buildSharedSyntheticTable();
  const resolution = reportEstimateMeasurementResolution(rows);
  const [alpha, beta] = resolution.groups;

  const alphaRepeated = alpha.items.find((i) => i.id === "synthetic-rem-1");
  const alphaSingle = alpha.items.find((i) => i.id === "synthetic-rem-2");
  const alphaMissing = alpha.items.find((i) => i.id === "synthetic-missing");

  assert.deepEqual(alphaRepeated, {
    id: "synthetic-rem-1",
    knownCount: 2,
    unknownCount: 0,
    measuredRange: { min: 1, max: 3 },
    measurementsDisagree: true,
  });
  assert.deepEqual(alphaSingle, {
    id: "synthetic-rem-2",
    knownCount: 1,
    unknownCount: 0,
    measuredRange: { min: 2, max: 2 },
    measurementsDisagree: false,
  });
  assert.deepEqual(alphaMissing, {
    id: "synthetic-missing",
    knownCount: 0,
    unknownCount: 1,
    measuredRange: null,
    measurementsDisagree: false,
  });

  // In synthetic:beta, repeated readings for synthetic-rem-1 agree (2 and 2),
  // so disagreement in that band comes strictly from distinct items.
  const betaRepeated = beta.items.find((i) => i.id === "synthetic-rem-1");
  assert.equal(betaRepeated.measurementsDisagree, false);
  assert.deepEqual(betaRepeated.measuredRange, { min: 2, max: 2 });
  assert.equal(beta.measurementsDisagree, true);
  assert.equal(beta.distinctItemsDisagree, true);

  // When only one item in a band has known readings (with disagreement across repeats)
  // and another item is missing a measurement, distinctItemsDisagree stays false.
  const repeatOnlyRows = rows.filter(
    (row) =>
      row.source === "synthetic:alpha" &&
      (row.id === "synthetic-rem-1" || row.id === "synthetic-missing"),
  );
  const repeatOnlyResolution =
    reportEstimateMeasurementResolution(repeatOnlyRows);
  assert.equal(repeatOnlyResolution.groups.length, 1);
  assert.equal(repeatOnlyResolution.groups[0].measurementsDisagree, true);
  assert.equal(repeatOnlyResolution.groups[0].distinctItemsDisagree, false);
  assert.equal(repeatOnlyResolution.groups[0].knownCount, 2);
  assert.equal(repeatOnlyResolution.groups[0].unknownCount, 1);
});

test("moving one item across the next rounding boundary updates both groupings", () => {
  const movedRows = buildSharedSyntheticTable().map((row) =>
    row.source === "synthetic:alpha" && row.id === "synthetic-rem-0"
      ? { ...row, context: `${row.context}i` } // 9 code points: remainder 1, estimate 3
      : row,
  );

  const { deliveries, readings } = splitForPairing(movedRows);
  const resolution = reportEstimateMeasurementResolution(movedRows);
  const pairing = pairEstimateMeasurements(deliveries, readings);
  const remainderReport = reportEstimateErrorByRoundingRemainder(
    deliveries,
    pairing,
  );

  // Moved item leaves synthetic:alpha's band-2 group; band 3 has only 1 item so it is not grouped.
  assert.equal(resolution.groups.length, 2);
  const [alpha, beta] = resolution.groups;
  assert.equal(alpha.source, "synthetic:alpha");
  assert.equal(alpha.estimatedTokens, 2);
  assert.equal(alpha.itemCount, 4);
  assert.equal(alpha.knownCount, 4);
  assert.equal(alpha.unknownCount, 1);
  assert.deepEqual(alpha.measuredRange, { min: 1, max: 4 });
  assert.equal(
    alpha.items.some((i) => i.id === "synthetic-rem-0"),
    false,
  );

  // synthetic:beta is completely unchanged.
  assert.equal(beta.source, "synthetic:beta");
  assert.equal(beta.estimatedTokens, 2);
  assert.equal(beta.itemCount, 5);
  assert.equal(beta.knownCount, 5);
  assert.equal(beta.unknownCount, 1);
  assert.deepEqual(beta.measuredRange, { min: 1, max: 5 });

  // Remainder 0 loses the moved alpha item; remainder 1 gains it with estimate 3 and signedError +2.
  const expected = reconcileIndependently(movedRows);
  assert.deepEqual(remainderReport.groups, expected.overall);

  const alphaSource = remainderReport.sources.find(
    (s) => s.source === "synthetic:alpha",
  );
  assert.ok(alphaSource);
  assert.equal(alphaSource.groups[0].observationCount, 0);
  assert.equal(alphaSource.groups[0].sampleCount, 0);
  assert.equal(alphaSource.groups[1].observationCount, 3);
  assert.equal(alphaSource.groups[1].sampleCount, 3);
  assert.deepEqual(
    alphaSource.groups.map(({ observations: _obs, ...rest }) => rest),
    expected.bySource.get("synthetic:alpha"),
  );

  const betaSource = remainderReport.sources.find(
    (s) => s.source === "synthetic:beta",
  );
  assert.ok(betaSource);
  assert.deepEqual(
    betaSource.groups.map(({ observations: _obs, ...rest }) => rest),
    expected.bySource.get("synthetic:beta"),
  );
});
