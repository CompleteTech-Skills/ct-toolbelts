import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";
import { reportEstimateEvidenceSeparation } from "../packages/core/src/estimate-evidence-separation.ts";

function codePointCount(text) {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

function expectedEstimate(text) {
  return Math.ceil(codePointCount(text) / 4);
}

test("labelled synthetic fixture ledger checks survival across pairing and evidence separation", () => {
  // All contexts are synthetic and chosen around Unicode code-point rounding boundaries.
  const summary4 = "a\u{1F600}b\u{10437}"; // 4 code points (6 UTF-16 units) -> 1 est
  const summary5 = "a\u{1F600}b\u{10437}c"; // 5 code points (7 UTF-16 units) -> 2 est
  const expanded9 = "S\u{1F600}k\u{10437}l\u{1F680}xyz"; // 9 code points (12 UTF-16 units) -> 3 est
  const partialTool4 = "{a:\u{1F600}}".slice(0, 5); // 4 code points: "{", "a", ":", emoji -> 1 est
  const partialTool8 = "t\u{1F600}o\u{10437}l\u{1F680}ab"; // 8 code points (11 UTF-16 units) -> 2 est
  const conflictText = "c\u{1F600}nf\u{10437}"; // 5 code points -> 2 est
  const missingText = "m\u{1F600}ss\u{10437}"; // 5 code points -> 2 est
  const unmatchedText = "u\u{1F600}nm\u{10437}"; // 5 code points -> 2 est

  assert.equal(codePointCount(summary4), 4);
  assert.equal(codePointCount(summary5), 5);
  assert.equal(codePointCount(expanded9), 9);
  assert.equal(codePointCount(partialTool4), 4);
  assert.equal(codePointCount(partialTool8), 8);
  assert.equal(codePointCount(conflictText), 5);
  assert.equal(codePointCount(missingText), 5);
  assert.equal(codePointCount(unmatchedText), 5);

  const deliveries = [
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-summary",
      observationId: "obs-1",
      context: summary4,
      provenance: "synthetic",
    },
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-summary",
      observationId: "obs-2",
      context: summary5,
      provenance: "synthetic",
    },
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-expanded",
      observationId: "obs-1",
      context: expanded9,
      provenance: "synthetic",
    },
    {
      source: "synthetic:skills-b",
      id: "shared-helper",
      revision: "rev-summary",
      observationId: "obs-1",
      context: summary4,
      provenance: "synthetic",
    },
    {
      source: "synthetic:tools-a",
      id: "shared-helper",
      revision: "rev-partial-tool",
      observationId: "obs-1",
      context: partialTool4,
      provenance: "synthetic",
    },
    {
      source: "synthetic:tools-a",
      id: "shared-helper",
      revision: "rev-partial-tool",
      observationId: "obs-2",
      context: partialTool8,
      provenance: "synthetic",
    },
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-conflict",
      observationId: "obs-1",
      context: conflictText,
      provenance: "synthetic",
    },
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-missing",
      observationId: "obs-1",
      context: missingText,
      provenance: "synthetic",
    },
    {
      source: "synthetic:tools-a",
      id: "shared-helper",
      revision: "rev-unmatched",
      observationId: "obs-1",
      context: unmatchedText,
      provenance: "synthetic",
    },
  ];

  const measurements = [
    // Unambiguous readings for skills-a summary (repeated observationIds)
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-summary",
      observationId: "obs-1",
      measuredTokens: 0, // measured zero remains distinct from missing
    },
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-summary",
      observationId: "obs-2",
      measuredTokens: 3,
    },
    // Unambiguous reading for skills-a expanded skill
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-expanded",
      observationId: "obs-1",
      measuredTokens: 4,
    },
    // Unambiguous reading for same item name in a different source (skills-b)
    {
      source: "synthetic:skills-b",
      id: "shared-helper",
      revision: "rev-summary",
      observationId: "obs-1",
      measuredTokens: 1,
    },
    // Unambiguous readings for partial tool definitions (tools-a)
    {
      source: "synthetic:tools-a",
      id: "shared-helper",
      revision: "rev-partial-tool",
      observationId: "obs-1",
      measuredTokens: 2,
    },
    {
      source: "synthetic:tools-a",
      id: "shared-helper",
      revision: "rev-partial-tool",
      observationId: "obs-2",
      measuredTokens: 2,
    },
    // Conflicting readings on rev-conflict
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-conflict",
      observationId: "obs-1",
      measuredTokens: 1,
    },
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-conflict",
      observationId: "obs-1",
      measuredTokens: 5,
    },
    // Missing reading on rev-missing
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-missing",
      observationId: "obs-1",
      measuredTokens: null,
    },
    // Orphan measurement with no delivery
    {
      source: "synthetic:tools-a",
      id: "shared-helper",
      revision: "rev-orphan",
      observationId: "obs-99",
      measuredTokens: 7,
    },
  ];

  const pairing = pairEstimateMeasurements(
    deliveries.map(({ provenance: _provenance, ...rest }) => rest),
    measurements,
  );

  // Confirm per-delivery pairing statuses in original delivery order.
  assert.deepEqual(
    pairing.items.map((item) => [
      item.source,
      item.id,
      item.revision,
      item.observationId,
      item.status,
      item.estimatedTokens,
      item.measuredTokens,
      item.signedError,
      item.absoluteError,
    ]),
    [
      [
        "synthetic:skills-a",
        "shared-helper",
        "rev-summary",
        "obs-1",
        "paired",
        1,
        0,
        1,
        1,
      ],
      [
        "synthetic:skills-a",
        "shared-helper",
        "rev-summary",
        "obs-2",
        "paired",
        2,
        3,
        -1,
        1,
      ],
      [
        "synthetic:skills-a",
        "shared-helper",
        "rev-expanded",
        "obs-1",
        "paired",
        3,
        4,
        -1,
        1,
      ],
      [
        "synthetic:skills-b",
        "shared-helper",
        "rev-summary",
        "obs-1",
        "paired",
        1,
        1,
        0,
        0,
      ],
      [
        "synthetic:tools-a",
        "shared-helper",
        "rev-partial-tool",
        "obs-1",
        "paired",
        1,
        2,
        -1,
        1,
      ],
      [
        "synthetic:tools-a",
        "shared-helper",
        "rev-partial-tool",
        "obs-2",
        "paired",
        2,
        2,
        0,
        0,
      ],
      [
        "synthetic:skills-a",
        "shared-helper",
        "rev-conflict",
        "obs-1",
        "conflict",
        2,
        null,
        null,
        null,
      ],
      [
        "synthetic:skills-a",
        "shared-helper",
        "rev-missing",
        "obs-1",
        "missing-measurement",
        2,
        null,
        null,
        null,
      ],
      [
        "synthetic:tools-a",
        "shared-helper",
        "rev-unmatched",
        "obs-1",
        "unmatched-delivery",
        2,
        null,
        null,
        null,
      ],
    ],
  );

  // Confirm conflict reason and orphan measurement tracking.
  assert.equal(pairing.items[6].conflictReason, "conflicting-measurements");
  assert.deepEqual(pairing.conflicts, [
    {
      source: "synthetic:skills-a",
      id: "shared-helper",
      revision: "rev-conflict",
      observationId: "obs-1",
      reason: "conflicting-measurements",
      hasDelivery: true,
      deliveryCount: 1,
      measurementCount: 2,
      distinctMeasuredTokens: [1, 5],
    },
  ]);
  assert.deepEqual(pairing.unmatchedMeasurements, [
    {
      source: "synthetic:tools-a",
      id: "shared-helper",
      revision: "rev-orphan",
      observationId: "obs-99",
      readingCount: 1,
      measurementStatus: "measured",
      measuredTokens: 7,
    },
  ]);

  // Independently tally unambiguous observations from the pairing output.
  const unambiguousPaired = pairing.items.filter(
    (item) => item.status === "paired",
  );
  const independentAbsError = unambiguousPaired.reduce(
    (sum, item) => sum + Math.abs(item.estimatedTokens - item.measuredTokens),
    0,
  );
  assert.equal(unambiguousPaired.length, 6);
  assert.equal(pairing.deliveryCount, deliveries.length);
  assert.equal(pairing.measurementCount, measurements.length);
  assert.equal(pairing.sampleCount, unambiguousPaired.length);
  assert.equal(pairing.unknownCount, 3);
  assert.equal(pairing.missingMeasurementCount, 1);
  assert.equal(pairing.unmatchedDeliveryCount, 1);
  assert.equal(pairing.conflictingDeliveryCount, 1);
  assert.equal(pairing.unmatchedMeasurementCount, 1);
  assert.equal(pairing.conflictCount, 1);
  assert.equal(pairing.totalAbsoluteError, independentAbsError);
  assert.equal(pairing.totalAbsoluteError, 4);
  assert.equal(pairing.meanAbsoluteError, 4 / 6);

  // Feed the paired outcomes into evidence separation with explicit provenance.
  const evidenceEntries = deliveries.map((delivery, index) => ({
    observation: {
      id: delivery.id,
      source: delivery.source,
      context: delivery.context,
      measuredTokens:
        pairing.items[index].status === "paired"
          ? pairing.items[index].measuredTokens
          : null,
    },
    provenance: delivery.provenance,
  }));

  const evidenceReport = reportEstimateEvidenceSeparation(evidenceEntries);

  // Zero recorded samples: nothing synthetic can contribute to measured error.
  assert.equal(evidenceReport.recordedCount, 0);
  assert.equal(evidenceReport.sampleCount, 0);
  assert.equal(evidenceReport.unknownCount, 0);
  assert.equal(evidenceReport.syntheticCount, deliveries.length);
  assert.equal(evidenceReport.unclassifiedCount, 0);
  assert.equal(evidenceReport.totalAbsoluteError, 0);
  assert.equal(evidenceReport.meanAbsoluteError, null);

  // Confirm per-item agreement between pairing and evidence separation.
  for (let index = 0; index < deliveries.length; index += 1) {
    const pairedItem = pairing.items[index];
    const evidenceItem = evidenceReport.items[index];
    assert.equal(evidenceItem.provenance, "synthetic");
    assert.equal(
      evidenceItem.estimatedTokens,
      expectedEstimate(deliveries[index].context),
    );
    assert.equal(evidenceItem.estimatedTokens, pairedItem.estimatedTokens);
    assert.equal(evidenceItem.measuredTokens, pairedItem.measuredTokens);
    assert.equal(evidenceItem.signedError, pairedItem.signedError);
    assert.equal(evidenceItem.absoluteError, pairedItem.absoluteError);
    assert.equal(
      evidenceItem.status,
      pairedItem.status === "paired" ? "measured" : "unknown",
    );
  }

  // Independent tally of items surviving BOTH pairing and evidence classification.
  const survivingForMeasuredError = evidenceReport.items.filter(
    (item) => item.provenance === "recorded" && item.status === "measured",
  );
  assert.equal(survivingForMeasuredError.length, 0);

  // Context text must not leak into either serialized report.
  const serializedPairing = JSON.stringify(pairing);
  const serializedEvidence = JSON.stringify(evidenceReport);
  for (const delivery of deliveries) {
    assert.equal(serializedPairing.includes(delivery.context), false);
    assert.equal(serializedEvidence.includes(delivery.context), false);
  }
});

test("unclassified or conflicting entries never leak into measured error totals", () => {
  const secretContext = "synthetic-private-text-boundary";
  const deliveries = [
    {
      source: "recorded:synthetic-label",
      id: "shared-item",
      revision: "rev-clean",
      observationId: "obs-1",
      context: "a\u{1F600}b\u{10437}", // 4 code points -> 1 est
    },
    {
      source: "synthetic:feed",
      id: "shared-item",
      revision: "rev-zero-vs-null",
      observationId: "obs-2",
      context: secretContext,
    },
    {
      source: "synthetic:feed",
      id: "shared-item",
      revision: "rev-missing-undef",
      observationId: "obs-3",
      context: "abcd", // 4 code points -> 1 est
    },
  ];
  const measurements = [
    {
      source: "recorded:synthetic-label",
      id: "shared-item",
      revision: "rev-clean",
      observationId: "obs-1",
      measuredTokens: 9,
    },
    {
      source: "synthetic:feed",
      id: "shared-item",
      revision: "rev-zero-vs-null",
      observationId: "obs-2",
      measuredTokens: 0,
    },
    {
      source: "synthetic:feed",
      id: "shared-item",
      revision: "rev-zero-vs-null",
      observationId: "obs-2",
      measuredTokens: null,
    },
    {
      source: "synthetic:feed",
      id: "shared-item",
      revision: "rev-missing-undef",
      observationId: "obs-3",
    },
  ];

  const pairing = pairEstimateMeasurements(deliveries, measurements);
  assert.equal(pairing.sampleCount, 1);
  assert.equal(pairing.conflictingDeliveryCount, 1);
  assert.equal(pairing.missingMeasurementCount, 1);
  assert.deepEqual(pairing.conflicts[0].distinctMeasuredTokens, [0, null]);

  // Omitting provenance keeps even a source named "recorded:..." unclassified.
  const evidence = reportEstimateEvidenceSeparation(
    deliveries.map((delivery, index) => ({
      observation: {
        id: delivery.id,
        source: delivery.source,
        context: delivery.context,
        measuredTokens:
          pairing.items[index].status === "paired"
            ? pairing.items[index].measuredTokens
            : null,
      },
    })),
  );

  assert.equal(evidence.recordedCount, 0);
  assert.equal(evidence.sampleCount, 0);
  assert.equal(evidence.syntheticCount, 0);
  assert.equal(evidence.unclassifiedCount, 3);
  assert.equal(evidence.totalAbsoluteError, 0);
  assert.equal(evidence.meanAbsoluteError, null);
  assert.equal(evidence.items[0].provenance, "unclassified");
  assert.equal(evidence.items[0].status, "measured");
  assert.equal(evidence.items[1].status, "unknown");
  assert.equal(evidence.items[2].status, "unknown");
  assert.equal(JSON.stringify(pairing).includes(secretContext), false);
  assert.equal(JSON.stringify(evidence).includes(secretContext), false);
});

test("Unicode rounding boundaries align for summary, expanded skill, and partial tool text", () => {
  const cases = [
    { label: "empty", context: "", expected: 0 },
    { label: "summary-1", context: "\u{1F600}", expected: 1 },
    { label: "summary-4", context: "a\u{1F600}b\u{10437}", expected: 1 },
    { label: "summary-5", context: "a\u{1F600}b\u{10437}c", expected: 2 },
    {
      label: "expanded-8",
      context: "s\u{1F600}k\u{10437}i\u{1F680}ll",
      expected: 2,
    },
    {
      label: "expanded-9",
      context: "s\u{1F600}k\u{10437}i\u{1F680}ll!",
      expected: 3,
    },
    { label: "partial-tool-4", context: "fn\u{1F600})", expected: 1 },
    { label: "partial-tool-5", context: "fn(\u{1F600})", expected: 2 },
  ];

  const deliveries = Object.freeze(
    cases.map((entry, index) =>
      Object.freeze({
        source: "synthetic:unicode-boundary",
        id: entry.label,
        revision: "rev-1",
        observationId: `obs-${index}`,
        context: entry.context,
      }),
    ),
  );
  const measurements = Object.freeze(
    cases.map((entry, index) =>
      Object.freeze({
        source: "synthetic:unicode-boundary",
        id: entry.label,
        revision: "rev-1",
        observationId: `obs-${index}`,
        measuredTokens: entry.expected,
      }),
    ),
  );

  const pairing = pairEstimateMeasurements(deliveries, measurements);
  const evidence = reportEstimateEvidenceSeparation(
    deliveries.map((delivery, index) => ({
      observation: {
        id: delivery.id,
        source: delivery.source,
        context: delivery.context,
        measuredTokens: pairing.items[index].measuredTokens,
      },
      provenance: "synthetic",
    })),
  );

  assert.equal(pairing.sampleCount, cases.length);
  assert.equal(pairing.totalAbsoluteError, 0);
  assert.equal(evidence.recordedCount, 0);
  assert.equal(evidence.sampleCount, 0);
  assert.equal(evidence.syntheticCount, cases.length);
  assert.equal(evidence.meanAbsoluteError, null);

  for (let index = 0; index < cases.length; index += 1) {
    assert.equal(pairing.items[index].estimatedTokens, cases[index].expected);
    assert.equal(evidence.items[index].estimatedTokens, cases[index].expected);
    assert.equal(pairing.items[index].signedError, 0);
    assert.equal(evidence.items[index].signedError, 0);
  }
});
