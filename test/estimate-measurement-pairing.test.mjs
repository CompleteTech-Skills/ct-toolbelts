import test from "node:test";
import assert from "node:assert/strict";
import { pairEstimateMeasurements } from "../packages/core/src/estimate-measurement-pairing.ts";

test("empty deliveries and measurements produce zeroed summary", () => {
  const summary = pairEstimateMeasurements([], []);

  assert.deepEqual(summary, {
    items: [],
    unmatchedMeasurements: [],
    conflicts: [],
    deliveryCount: 0,
    measurementCount: 0,
    sampleCount: 0,
    unknownCount: 0,
    missingMeasurementCount: 0,
    unmatchedDeliveryCount: 0,
    conflictingDeliveryCount: 0,
    unmatchedMeasurementCount: 0,
    conflictCount: 0,
    totalAbsoluteError: 0,
    meanAbsoluteError: null,
  });
});

test("repeated reads of the same revision pair unambiguously by observationId", () => {
  const context = "synthetic-skill-instructions"; // 28 chars -> 7 est
  const deliveries = [
    {
      source: "synthetic:skills",
      id: "alpha-skill",
      revision: "rev-1",
      observationId: "obs-1",
      context,
    },
    {
      source: "synthetic:skills",
      id: "alpha-skill",
      revision: "rev-1",
      observationId: "obs-2",
      context,
    },
  ];
  const measurements = [
    {
      source: "synthetic:skills",
      id: "alpha-skill",
      revision: "rev-1",
      observationId: "obs-2",
      measuredTokens: 9,
    },
    {
      source: "synthetic:skills",
      id: "alpha-skill",
      revision: "rev-1",
      observationId: "obs-1",
      measuredTokens: 6,
    },
  ];

  const summary = pairEstimateMeasurements(deliveries, measurements);

  assert.equal(summary.deliveryCount, 2);
  assert.equal(summary.measurementCount, 2);
  assert.equal(summary.sampleCount, 2);
  assert.equal(summary.unknownCount, 0);
  assert.equal(summary.conflictCount, 0);
  assert.equal(summary.totalAbsoluteError, 3);
  assert.equal(summary.meanAbsoluteError, 1.5);
  assert.deepEqual(summary.items, [
    {
      source: "synthetic:skills",
      id: "alpha-skill",
      revision: "rev-1",
      observationId: "obs-1",
      status: "paired",
      estimatedTokens: 7,
      measuredTokens: 6,
      signedError: 1,
      absoluteError: 1,
    },
    {
      source: "synthetic:skills",
      id: "alpha-skill",
      revision: "rev-1",
      observationId: "obs-2",
      status: "paired",
      estimatedTokens: 7,
      measuredTokens: 9,
      signedError: -2,
      absoluteError: 2,
    },
  ]);

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(context), false);
  assert.equal(serialized.includes("context"), false);
});

test("out-of-order delivery preserves delivery order regardless of measurement arrival order", () => {
  const deliveries = [
    {
      source: "synthetic:tools",
      id: "tool-second",
      revision: "rev-2",
      observationId: "obs-b",
      context: "abcdefgh", // 8 -> 2 est
    },
    {
      source: "synthetic:tools",
      id: "tool-first",
      revision: "rev-1",
      observationId: "obs-a",
      context: "abcd", // 4 -> 1 est
    },
    {
      source: "synthetic:tools",
      id: "tool-third",
      revision: "rev-3",
      observationId: "obs-c",
      context: "abcdefghijkl", // 12 -> 3 est
    },
  ];
  const measurements = [
    {
      source: "synthetic:tools",
      id: "tool-first",
      revision: "rev-1",
      observationId: "obs-a",
      measuredTokens: 1,
    },
    {
      source: "synthetic:tools",
      id: "tool-third",
      revision: "rev-3",
      observationId: "obs-c",
      measuredTokens: 5,
    },
    {
      source: "synthetic:tools",
      id: "tool-second",
      revision: "rev-2",
      observationId: "obs-b",
      measuredTokens: 2,
    },
  ];

  const summary = pairEstimateMeasurements(deliveries, measurements);

  assert.deepEqual(
    summary.items.map((item) => [
      item.id,
      item.revision,
      item.observationId,
      item.estimatedTokens,
      item.measuredTokens,
      item.signedError,
    ]),
    [
      ["tool-second", "rev-2", "obs-b", 2, 2, 0],
      ["tool-first", "rev-1", "obs-a", 1, 1, 0],
      ["tool-third", "rev-3", "obs-c", 3, 5, -2],
    ],
  );
  assert.equal(summary.sampleCount, 3);
  assert.equal(summary.totalAbsoluteError, 2);
  assert.equal(summary.meanAbsoluteError, 2 / 3);
});

test("summary then expansion pairs each revision separately without cross-matching", () => {
  const summaryText = "short-summary"; // 13 -> 4 est
  const expandedText = "expanded-full-instructions-block"; // 32 -> 8 est

  const summary = pairEstimateMeasurements(
    [
      {
        source: "synthetic:skills",
        id: "deploy-helper",
        revision: "rev-summary",
        observationId: "obs-1",
        context: summaryText,
      },
      {
        source: "synthetic:skills",
        id: "deploy-helper",
        revision: "rev-expanded",
        observationId: "obs-2",
        context: expandedText,
      },
    ],
    [
      {
        source: "synthetic:skills",
        id: "deploy-helper",
        revision: "rev-expanded",
        observationId: "obs-2",
        measuredTokens: 10,
      },
      {
        source: "synthetic:skills",
        id: "deploy-helper",
        revision: "rev-summary",
        observationId: "obs-1",
        measuredTokens: 4,
      },
    ],
  );

  assert.equal(summary.sampleCount, 2);
  assert.equal(summary.unknownCount, 0);
  assert.equal(summary.conflictCount, 0);
  assert.deepEqual(
    summary.items.map((item) => ({
      revision: item.revision,
      estimatedTokens: item.estimatedTokens,
      measuredTokens: item.measuredTokens,
      signedError: item.signedError,
      absoluteError: item.absoluteError,
    })),
    [
      {
        revision: "rev-summary",
        estimatedTokens: 4,
        measuredTokens: 4,
        signedError: 0,
        absoluteError: 0,
      },
      {
        revision: "rev-expanded",
        estimatedTokens: 8,
        measuredTokens: 10,
        signedError: -2,
        absoluteError: 2,
      },
    ],
  );

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(summaryText), false);
  assert.equal(serialized.includes(expandedText), false);
});

test("identical item names across sources remain strictly isolated", () => {
  const summary = pairEstimateMeasurements(
    [
      {
        source: "synthetic:source-a",
        id: "shared-name",
        revision: "rev-1",
        observationId: "obs-1",
        context: "abcd", // 1 est
      },
      {
        source: "synthetic:source-b",
        id: "shared-name",
        revision: "rev-1",
        observationId: "obs-1",
        context: "abcdefghijkl", // 3 est
      },
    ],
    [
      {
        source: "synthetic:source-b",
        id: "shared-name",
        revision: "rev-1",
        observationId: "obs-1",
        measuredTokens: 6,
      },
      {
        source: "synthetic:source-a",
        id: "shared-name",
        revision: "rev-1",
        observationId: "obs-1",
        measuredTokens: 2,
      },
    ],
  );

  assert.equal(summary.sampleCount, 2);
  assert.equal(summary.conflictCount, 0);
  assert.deepEqual(
    summary.items.map((item) => ({
      source: item.source,
      estimatedTokens: item.estimatedTokens,
      measuredTokens: item.measuredTokens,
      signedError: item.signedError,
    })),
    [
      {
        source: "synthetic:source-a",
        estimatedTokens: 1,
        measuredTokens: 2,
        signedError: -1,
      },
      {
        source: "synthetic:source-b",
        estimatedTokens: 3,
        measuredTokens: 6,
        signedError: -3,
      },
    ],
  );
});

test("keeps measured zero distinct from missing readings and unmatched deliveries", () => {
  const summary = pairEstimateMeasurements(
    [
      {
        source: "synthetic:feed",
        id: "measured-zero",
        revision: "rev-1",
        observationId: "obs-0",
        context: "abcd", // 1 est
      },
      {
        source: "synthetic:feed",
        id: "missing-null",
        revision: "rev-1",
        observationId: "obs-null",
        context: "abcdefgh", // 2 est
      },
      {
        source: "synthetic:feed",
        id: "missing-undefined",
        revision: "rev-1",
        observationId: "obs-undef",
        context: "abcdefghijkl", // 3 est
      },
      {
        source: "synthetic:feed",
        id: "never-measured",
        revision: "rev-1",
        observationId: "obs-none",
        context: "abcd", // 1 est
      },
    ],
    [
      {
        source: "synthetic:feed",
        id: "measured-zero",
        revision: "rev-1",
        observationId: "obs-0",
        measuredTokens: -0,
      },
      {
        source: "synthetic:feed",
        id: "missing-null",
        revision: "rev-1",
        observationId: "obs-null",
        measuredTokens: null,
      },
      {
        source: "synthetic:feed",
        id: "missing-undefined",
        revision: "rev-1",
        observationId: "obs-undef",
      },
      {
        source: "synthetic:feed",
        id: "orphan-reading",
        revision: "rev-9",
        observationId: "obs-orphan",
        measuredTokens: 42,
      },
      {
        source: "synthetic:feed",
        id: "orphan-missing",
        revision: "rev-9",
        observationId: "obs-orphan-miss",
        measuredTokens: null,
      },
    ],
  );

  assert.equal(summary.deliveryCount, 4);
  assert.equal(summary.measurementCount, 5);
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 3);
  assert.equal(summary.missingMeasurementCount, 2);
  assert.equal(summary.unmatchedDeliveryCount, 1);
  assert.equal(summary.conflictingDeliveryCount, 0);
  assert.equal(summary.unmatchedMeasurementCount, 2);
  assert.equal(summary.conflictCount, 0);
  assert.equal(summary.totalAbsoluteError, 1);
  assert.equal(summary.meanAbsoluteError, 1);

  assert.equal(summary.items[0].status, "paired");
  assert.equal(Object.is(summary.items[0].measuredTokens, 0), true);
  assert.equal(summary.items[0].signedError, 1);

  assert.equal(summary.items[1].status, "missing-measurement");
  assert.equal(summary.items[1].measuredTokens, null);
  assert.equal(summary.items[1].signedError, null);

  assert.equal(summary.items[2].status, "missing-measurement");
  assert.equal(summary.items[2].measuredTokens, null);

  assert.equal(summary.items[3].status, "unmatched-delivery");
  assert.equal(summary.items[3].measuredTokens, null);

  assert.deepEqual(summary.unmatchedMeasurements, [
    {
      source: "synthetic:feed",
      id: "orphan-missing",
      revision: "rev-9",
      observationId: "obs-orphan-miss",
      readingCount: 1,
      measurementStatus: "missing",
      measuredTokens: null,
    },
    {
      source: "synthetic:feed",
      id: "orphan-reading",
      revision: "rev-9",
      observationId: "obs-orphan",
      readingCount: 1,
      measurementStatus: "measured",
      measuredTokens: 42,
    },
  ]);
});

test("separates conflicting measurement readings from paired error totals", () => {
  const summary = pairEstimateMeasurements(
    [
      {
        source: "synthetic:feed",
        id: "clean-item",
        revision: "rev-1",
        observationId: "obs-clean",
        context: "abcdefgh", // 2 est
      },
      {
        source: "synthetic:feed",
        id: "conflict-values",
        revision: "rev-1",
        observationId: "obs-vals",
        context: "abcdefgh", // 2 est
      },
      {
        source: "synthetic:feed",
        id: "conflict-zero-vs-null",
        revision: "rev-1",
        observationId: "obs-zn",
        context: "abcd", // 1 est
      },
    ],
    [
      {
        source: "synthetic:feed",
        id: "clean-item",
        revision: "rev-1",
        observationId: "obs-clean",
        measuredTokens: 2,
      },
      {
        source: "synthetic:feed",
        id: "clean-item",
        revision: "rev-1",
        observationId: "obs-clean",
        measuredTokens: 2,
      },
      {
        source: "synthetic:feed",
        id: "conflict-values",
        revision: "rev-1",
        observationId: "obs-vals",
        measuredTokens: 5,
      },
      {
        source: "synthetic:feed",
        id: "conflict-values",
        revision: "rev-1",
        observationId: "obs-vals",
        measuredTokens: 7,
      },
      {
        source: "synthetic:feed",
        id: "conflict-zero-vs-null",
        revision: "rev-1",
        observationId: "obs-zn",
        measuredTokens: 0,
      },
      {
        source: "synthetic:feed",
        id: "conflict-zero-vs-null",
        revision: "rev-1",
        observationId: "obs-zn",
        measuredTokens: null,
      },
      {
        source: "synthetic:feed",
        id: "orphan-conflict",
        revision: "rev-2",
        observationId: "obs-oc",
        measuredTokens: 3,
      },
      {
        source: "synthetic:feed",
        id: "orphan-conflict",
        revision: "rev-2",
        observationId: "obs-oc",
        measuredTokens: 4,
      },
    ],
  );

  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.unknownCount, 2);
  assert.equal(summary.conflictingDeliveryCount, 2);
  assert.equal(summary.unmatchedMeasurementCount, 0);
  assert.equal(summary.conflictCount, 3);
  assert.equal(summary.totalAbsoluteError, 0);
  assert.equal(summary.meanAbsoluteError, 0);

  assert.equal(summary.items[0].status, "paired");
  assert.equal(summary.items[1].status, "conflict");
  assert.equal(summary.items[1].conflictReason, "conflicting-measurements");
  assert.equal(summary.items[1].measuredTokens, null);
  assert.equal(summary.items[2].status, "conflict");
  assert.equal(summary.items[2].conflictReason, "conflicting-measurements");

  assert.deepEqual(summary.conflicts, [
    {
      source: "synthetic:feed",
      id: "conflict-values",
      revision: "rev-1",
      observationId: "obs-vals",
      reason: "conflicting-measurements",
      hasDelivery: true,
      deliveryCount: 1,
      measurementCount: 2,
      distinctMeasuredTokens: [5, 7],
    },
    {
      source: "synthetic:feed",
      id: "conflict-zero-vs-null",
      revision: "rev-1",
      observationId: "obs-zn",
      reason: "conflicting-measurements",
      hasDelivery: true,
      deliveryCount: 1,
      measurementCount: 2,
      distinctMeasuredTokens: [0, null],
    },
    {
      source: "synthetic:feed",
      id: "orphan-conflict",
      revision: "rev-2",
      observationId: "obs-oc",
      reason: "conflicting-measurements",
      hasDelivery: false,
      deliveryCount: 0,
      measurementCount: 2,
      distinctMeasuredTokens: [3, 4],
    },
  ]);
});

test("flags conflicting and duplicate delivery entries as ambiguous without pairing", () => {
  const secretA = "synthetic-delivery-secret-a";
  const secretB = "synthetic-delivery-secret-b";

  const summary = pairEstimateMeasurements(
    [
      {
        source: "synthetic:feed",
        id: "dup-diff",
        revision: "rev-1",
        observationId: "obs-d",
        context: secretA,
      },
      {
        source: "synthetic:feed",
        id: "dup-diff",
        revision: "rev-1",
        observationId: "obs-d",
        context: secretB,
      },
      {
        source: "synthetic:feed",
        id: "dup-same",
        revision: "rev-1",
        observationId: "obs-s",
        context: "abcd",
      },
      {
        source: "synthetic:feed",
        id: "dup-same",
        revision: "rev-1",
        observationId: "obs-s",
        context: "abcd",
      },
    ],
    [
      {
        source: "synthetic:feed",
        id: "dup-diff",
        revision: "rev-1",
        observationId: "obs-d",
        measuredTokens: 10,
      },
      {
        source: "synthetic:feed",
        id: "dup-same",
        revision: "rev-1",
        observationId: "obs-s",
        measuredTokens: 1,
      },
    ],
  );

  assert.equal(summary.sampleCount, 0);
  assert.equal(summary.unknownCount, 4);
  assert.equal(summary.conflictingDeliveryCount, 4);
  assert.equal(summary.conflictCount, 2);
  assert.equal(summary.meanAbsoluteError, null);
  assert.deepEqual(
    summary.items.map((item) => [item.id, item.status, item.conflictReason]),
    [
      ["dup-diff", "conflict", "conflicting-deliveries"],
      ["dup-diff", "conflict", "conflicting-deliveries"],
      ["dup-same", "conflict", "duplicate-delivery"],
      ["dup-same", "conflict", "duplicate-delivery"],
    ],
  );

  const serialized = JSON.stringify(summary);
  assert.equal(serialized.includes(secretA), false);
  assert.equal(serialized.includes(secretB), false);
  assert.equal(serialized.includes("context"), false);
});

test("validates inputs strictly without leaking context text and does not mutate inputs", () => {
  const secretContext = "synthetic-must-not-appear-in-errors";

  assert.throws(() => pairEstimateMeasurements(null, []), TypeError);
  assert.throws(() => pairEstimateMeasurements([], null), TypeError);
  assert.throws(() => pairEstimateMeasurements([null], []), TypeError);
  assert.throws(() => pairEstimateMeasurements([], [null]), TypeError);

  assert.throws(
    () =>
      pairEstimateMeasurements(
        [
          {
            source: "synthetic:feed",
            id: "item-1",
            revision: " ",
            observationId: "obs-1",
            context: secretContext,
          },
        ],
        [],
      ),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.equal(error.message.includes(secretContext), false);
      return true;
    },
  );

  assert.throws(
    () =>
      pairEstimateMeasurements(
        [
          {
            source: "synthetic:feed",
            id: "item-1",
            revision: "rev-1",
            observationId: "obs-1",
            context: secretContext,
          },
        ],
        [
          {
            source: "synthetic:feed",
            id: "item-1",
            revision: "rev-1",
            observationId: "obs-1",
            measuredTokens: -1,
          },
        ],
      ),
    (error) => {
      assert.ok(error instanceof RangeError);
      assert.equal(error.message.includes(secretContext), false);
      return true;
    },
  );

  const delivery = Object.freeze({
    source: "synthetic:frozen",
    id: "frozen-item",
    revision: "rev-1",
    observationId: "obs-1",
    context: "abcd",
  });
  const measurement = Object.freeze({
    source: "synthetic:frozen",
    id: "frozen-item",
    revision: "rev-1",
    observationId: "obs-1",
    measuredTokens: 1,
  });
  const deliveries = Object.freeze([delivery]);
  const measurements = Object.freeze([measurement]);

  const summary = pairEstimateMeasurements(deliveries, measurements);
  assert.equal(summary.sampleCount, 1);
  assert.equal(summary.totalAbsoluteError, 0);
});
