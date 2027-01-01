import test from "node:test";
import assert from "node:assert/strict";
import { compareEstimateMeasurementGranularity } from "../packages/core/src/estimate-measurement-granularity.ts";
import { reportEstimateEvidenceSeparation } from "../packages/core/src/estimate-evidence-separation.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function codePointCount(text) {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

test("aggregate-only delivery gaining item readings keeps rounding, zero, and unknowns separate", () => {
  const source = "synthetic:delivery-adapter";
  const skillA = "a\u{10437}b\u{1F600}c"; // 5 code points (7 UTF-16 units) -> 2
  const skillB = "summary-\u{1F680}-text"; // 14 code points (15 UTF-16 units) -> 4
  const toolZero = ""; // 0 code points -> 0
  const toolMissing = "tool\u{1F9EA}"; // 5 code points (6 UTF-16 units) -> 2

  assert.equal(codePointCount(skillA), 5);
  assert.equal(estimateItemSize(skillA), 2);
  assert.equal(codePointCount(skillB), 14);
  assert.equal(estimateItemSize(skillB), 4);
  assert.equal(estimateItemSize(toolZero), 0);
  assert.equal(codePointCount(toolMissing), 5);
  assert.equal(estimateItemSize(toolMissing), 2);

  // Stage 1: aggregate reading only; item readings are all missing.
  const aggregateOnlyItems = [
    { id: "skill-a", context: skillA },
    { id: "skill-b", context: skillB },
    { id: "tool-zero", context: toolZero, measuredTokens: null },
    { id: "tool-missing", context: toolMissing, measuredTokens: undefined },
  ];
  const stage1 = compareEstimateMeasurementGranularity([
    {
      source,
      deliveryId: "d-1",
      measuredTokens: 12,
      items: aggregateOnlyItems,
    },
  ]);

  assert.equal(stage1.deliveries[0].estimatedTokens, 8);
  assert.equal(stage1.deliveries[0].measuredTokens, 12);
  assert.equal(stage1.deliveries[0].signedError, -4);
  assert.equal(stage1.deliveries[0].absoluteError, 4);
  assert.equal(stage1.deliveries[0].unexplainedDifference, null);
  assert.equal(stage1.deliverySampleCount, 1);
  assert.equal(stage1.deliveryTotalAbsoluteError, 4);
  assert.equal(stage1.itemSampleCount, 0);
  assert.equal(stage1.itemTotalAbsoluteError, 0);
  assert.deepEqual(
    stage1.deliveries[0].items.map((item) => ({
      id: item.id,
      estimatedTokens: item.estimatedTokens,
      measuredTokens: item.measuredTokens,
      signedError: item.signedError,
      absoluteError: item.absoluteError,
    })),
    [
      {
        id: "skill-a",
        estimatedTokens: estimateItemSize(skillA),
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      },
      {
        id: "skill-b",
        estimatedTokens: estimateItemSize(skillB),
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      },
      {
        id: "tool-zero",
        estimatedTokens: estimateItemSize(toolZero),
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      },
      {
        id: "tool-missing",
        estimatedTokens: estimateItemSize(toolMissing),
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      },
    ],
  );

  // Matching fixture passed to evidence separation before item readings arrive.
  const stage1Evidence = reportEstimateEvidenceSeparation(
    aggregateOnlyItems.map((item) => ({
      observation: {
        id: item.id,
        context: item.context,
        measuredTokens: item.measuredTokens,
        source,
      },
      provenance: "recorded",
    })),
  );
  assert.equal(stage1Evidence.sampleCount, 0);
  assert.equal(stage1Evidence.unknownCount, 4);
  assert.equal(stage1Evidence.recordedCount, 4);
  assert.equal(stage1Evidence.totalAbsoluteError, 0);
  assert.equal(stage1Evidence.meanAbsoluteError, null);
  assert.deepEqual(
    stage1Evidence.items.map(({ id, estimatedTokens, status }) => ({
      id,
      estimatedTokens,
      status,
    })),
    stage1.deliveries[0].items.map(({ id, estimatedTokens }) => ({
      id,
      estimatedTokens,
      status: "unknown",
    })),
  );

  // Stage 2: partial item readings arrive, including explicitly measured zero.
  const partialItems = [
    { id: "skill-a", context: skillA, measuredTokens: 1 },
    { id: "skill-b", context: skillB, measuredTokens: 5 },
    { id: "tool-zero", context: toolZero, measuredTokens: 0 },
    { id: "tool-missing", context: toolMissing, measuredTokens: null },
  ];
  const stage2 = compareEstimateMeasurementGranularity([
    {
      source,
      deliveryId: "d-1",
      measuredTokens: 12,
      items: partialItems,
    },
  ]);

  assert.equal(stage2.deliveries[0].estimatedTokens, 8);
  assert.equal(stage2.deliveries[0].signedError, -4);
  assert.equal(stage2.deliveries[0].unexplainedDifference, null);
  assert.equal(stage2.itemSampleCount, 3);
  assert.equal(stage2.itemTotalAbsoluteError, 2);
  assert.deepEqual(stage2.deliveries[0].items[2], {
    id: "tool-zero",
    estimatedTokens: 0,
    measuredTokens: 0,
    signedError: 0,
    absoluteError: 0,
  });
  assert.deepEqual(stage2.deliveries[0].items[3], {
    id: "tool-missing",
    estimatedTokens: 2,
    measuredTokens: null,
    signedError: null,
    absoluteError: null,
  });

  const stage2Evidence = reportEstimateEvidenceSeparation(
    partialItems.map((item) => ({
      observation: {
        id: item.id,
        context: item.context,
        measuredTokens: item.measuredTokens,
        source,
      },
      provenance: "recorded",
    })),
  );
  assert.equal(stage2Evidence.sampleCount, 3);
  assert.equal(stage2Evidence.unknownCount, 1);
  assert.equal(stage2Evidence.totalAbsoluteError, 2);
  assert.equal(stage2Evidence.meanAbsoluteError, 2 / 3);
  assert.equal(stage2Evidence.items[2].status, "measured");
  assert.equal(stage2Evidence.items[2].measuredTokens, 0);
  assert.equal(stage2Evidence.items[3].status, "unknown");
  assert.equal(stage2Evidence.items[3].measuredTokens, null);

  // Stage 3: remaining missing reading arrives; residual becomes visible.
  const completeItems = [
    { id: "skill-a", context: skillA, measuredTokens: 1 },
    { id: "skill-b", context: skillB, measuredTokens: 5 },
    { id: "tool-zero", context: toolZero, measuredTokens: 0 },
    { id: "tool-missing", context: toolMissing, measuredTokens: 4 },
  ];
  const stage3 = compareEstimateMeasurementGranularity([
    {
      source,
      deliveryId: "d-1",
      measuredTokens: 12,
      items: completeItems,
    },
  ]);

  assert.equal(stage3.deliveries[0].unexplainedDifference, 2);
  assert.equal(stage3.itemSampleCount, 4);
  assert.equal(stage3.itemTotalAbsoluteError, 4);
  assert.equal(JSON.stringify(stage3).includes(skillA), false);
  assert.equal(JSON.stringify(stage3).includes(skillB), false);
  assert.equal(JSON.stringify(stage3).includes(toolMissing), false);

  const stage3Evidence = reportEstimateEvidenceSeparation(
    completeItems.map((item) => ({
      observation: {
        id: item.id,
        context: item.context,
        measuredTokens: item.measuredTokens,
        source,
      },
      provenance: "recorded",
    })),
  );
  assert.equal(stage3Evidence.sampleCount, 4);
  assert.equal(stage3Evidence.unknownCount, 0);
  assert.equal(stage3Evidence.totalAbsoluteError, 4);
  assert.equal(stage3Evidence.meanAbsoluteError, 1);
  assert.equal(JSON.stringify(stage3Evidence).includes(skillA), false);
  assert.equal(JSON.stringify(stage3Evidence).includes(skillB), false);
  assert.equal(JSON.stringify(stage3Evidence).includes(toolMissing), false);
});

test("replacing one summary with longer instructions and another with shorter text keeps total estimate constant while item errors change", () => {
  const source = "synthetic:replacement";
  const expandBefore = "a\u{1F600}b\u{10437}c"; // 5 code points -> 2
  const shrinkBefore = "x".repeat(16) + "\u{1F680}"; // 17 code points -> 5
  const expandAfter = "long\u{1F600}inst\u{10437}txt"; // 13 code points -> 4
  const shrinkAfter = "short\u{1F9EA}txt"; // 9 code points -> 3

  assert.equal(codePointCount(expandBefore), 5);
  assert.equal(codePointCount(shrinkBefore), 17);
  assert.equal(codePointCount(expandAfter), 13);
  assert.equal(codePointCount(shrinkAfter), 9);

  // Per-item rounding sums to 7 in both states, whereas pooled rounding gives 6.
  const pooledBefore = Math.ceil(
    (codePointCount(expandBefore) + codePointCount(shrinkBefore)) / 4,
  );
  const pooledAfter = Math.ceil(
    (codePointCount(expandAfter) + codePointCount(shrinkAfter)) / 4,
  );
  assert.equal(pooledBefore, 6);
  assert.equal(pooledAfter, 6);
  assert.equal(
    estimateItemSize(expandBefore) + estimateItemSize(shrinkBefore),
    7,
  );
  assert.equal(
    estimateItemSize(expandAfter) + estimateItemSize(shrinkAfter),
    7,
  );

  const before = compareEstimateMeasurementGranularity([
    {
      source,
      deliveryId: "before",
      measuredTokens: 7,
      items: [
        { id: "skill-expand", context: expandBefore, measuredTokens: 5 },
        { id: "skill-shrink", context: shrinkBefore, measuredTokens: 2 },
      ],
    },
  ]);

  const after = compareEstimateMeasurementGranularity([
    {
      source,
      deliveryId: "after",
      measuredTokens: 7,
      items: [
        { id: "skill-expand", context: expandAfter, measuredTokens: 5 },
        { id: "skill-shrink", context: shrinkAfter, measuredTokens: 2 },
      ],
    },
  ]);

  // Repeated item IDs within one delivery resolve to the latest context/reading.
  const replayed = compareEstimateMeasurementGranularity([
    {
      source,
      deliveryId: "replayed",
      measuredTokens: 7,
      items: [
        { id: "skill-expand", context: expandBefore, measuredTokens: 5 },
        { id: "skill-shrink", context: shrinkBefore, measuredTokens: 2 },
        { id: "skill-expand", context: expandAfter, measuredTokens: 5 },
        { id: "skill-shrink", context: shrinkAfter, measuredTokens: 2 },
      ],
    },
  ]);

  assert.equal(before.deliveries[0].estimatedTokens, 7);
  assert.equal(after.deliveries[0].estimatedTokens, 7);
  assert.equal(before.deliveries[0].signedError, 0);
  assert.equal(after.deliveries[0].signedError, 0);
  assert.equal(before.itemTotalAbsoluteError, 6);
  assert.equal(after.itemTotalAbsoluteError, 2);

  assert.deepEqual(
    before.deliveries[0].items.map(({ id, estimatedTokens, signedError }) => ({
      id,
      estimatedTokens,
      signedError,
    })),
    [
      { id: "skill-expand", estimatedTokens: 2, signedError: -3 },
      { id: "skill-shrink", estimatedTokens: 5, signedError: 3 },
    ],
  );
  assert.deepEqual(
    after.deliveries[0].items.map(({ id, estimatedTokens, signedError }) => ({
      id,
      estimatedTokens,
      signedError,
    })),
    [
      { id: "skill-expand", estimatedTokens: 4, signedError: -1 },
      { id: "skill-shrink", estimatedTokens: 3, signedError: 1 },
    ],
  );
  assert.deepEqual(replayed.deliveries[0].items, after.deliveries[0].items);
  assert.equal(replayed.itemTotalAbsoluteError, after.itemTotalAbsoluteError);

  const beforeEvidence = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "skill-expand",
        context: expandBefore,
        measuredTokens: 5,
        source,
      },
      provenance: "recorded",
    },
    {
      observation: {
        id: "skill-shrink",
        context: shrinkBefore,
        measuredTokens: 2,
        source,
      },
      provenance: "recorded",
    },
  ]);
  const afterEvidence = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "skill-expand",
        context: expandAfter,
        measuredTokens: 5,
        source,
      },
      provenance: "recorded",
    },
    {
      observation: {
        id: "skill-shrink",
        context: shrinkAfter,
        measuredTokens: 2,
        source,
      },
      provenance: "recorded",
    },
  ]);

  assert.equal(beforeEvidence.totalAbsoluteError, 6);
  assert.equal(afterEvidence.totalAbsoluteError, 2);
  assert.equal(beforeEvidence.meanAbsoluteError, 3);
  assert.equal(afterEvidence.meanAbsoluteError, 1);
  assert.equal(
    beforeEvidence.items[0].estimatedTokens +
      beforeEvidence.items[1].estimatedTokens,
    afterEvidence.items[0].estimatedTokens +
      afterEvidence.items[1].estimatedTokens,
  );
});

test("classification follows supplied provenance even for identical text, values, and source names", () => {
  const sharedText = "same\u{1F600}text"; // 9 code points -> 3
  const misleadingRecordedSource = "recorded:trusted-delivery";
  const misleadingSyntheticSource = "synthetic:fixture-only";

  assert.equal(codePointCount(sharedText), 9);
  assert.equal(estimateItemSize(sharedText), 3);

  const report = reportEstimateEvidenceSeparation([
    {
      observation: {
        id: "identical",
        context: sharedText,
        measuredTokens: 0,
        source: misleadingRecordedSource,
      },
      provenance: "recorded",
    },
    {
      observation: {
        id: "identical",
        context: sharedText,
        measuredTokens: 0,
        source: misleadingRecordedSource,
      },
      provenance: "synthetic",
    },
    {
      observation: {
        id: "identical",
        context: sharedText,
        measuredTokens: 0,
        source: misleadingRecordedSource,
      },
    },
    {
      observation: {
        id: "misleading-source",
        context: sharedText,
        measuredTokens: 5,
        source: misleadingSyntheticSource,
      },
      provenance: "recorded",
    },
    {
      observation: {
        id: "unknown-recorded",
        context: sharedText,
        measuredTokens: null,
        source: misleadingRecordedSource,
      },
      provenance: "recorded",
    },
  ]);

  assert.equal(report.recordedCount, 3);
  assert.equal(report.syntheticCount, 1);
  assert.equal(report.unclassifiedCount, 1);
  assert.equal(report.sampleCount, 2); // measured 0 + measured 5
  assert.equal(report.unknownCount, 1);
  assert.equal(report.totalAbsoluteError, 5); // |3 - 0| + |3 - 5|
  assert.equal(report.meanAbsoluteError, 2.5);
  assert.deepEqual(
    report.items.map(({ id, source, provenance, status, measuredTokens }) => ({
      id,
      source,
      provenance,
      status,
      measuredTokens,
    })),
    [
      {
        id: "identical",
        source: misleadingRecordedSource,
        provenance: "recorded",
        status: "measured",
        measuredTokens: 0,
      },
      {
        id: "identical",
        source: misleadingRecordedSource,
        provenance: "synthetic",
        status: "measured",
        measuredTokens: 0,
      },
      {
        id: "identical",
        source: misleadingRecordedSource,
        provenance: "unclassified",
        status: "measured",
        measuredTokens: 0,
      },
      {
        id: "misleading-source",
        source: misleadingSyntheticSource,
        provenance: "recorded",
        status: "measured",
        measuredTokens: 5,
      },
      {
        id: "unknown-recorded",
        source: misleadingRecordedSource,
        provenance: "recorded",
        status: "unknown",
        measuredTokens: null,
      },
    ],
  );
  assert.equal(JSON.stringify(report).includes(sharedText), false);
});

test("invalid provenance and malformed granularity counts are rejected", () => {
  assert.throws(
    () =>
      reportEstimateEvidenceSeparation([
        {
          observation: {
            id: "bad-prov",
            context: "abcd",
            measuredTokens: 1,
            source: "synthetic:test",
          },
          provenance: "inferred",
        },
      ]),
    TypeError,
  );

  const validDelivery = {
    source: "synthetic:validation",
    deliveryId: "dup",
    measuredTokens: 0,
    items: [{ id: "item", context: "abcd", measuredTokens: 0 }],
  };
  assert.throws(
    () =>
      compareEstimateMeasurementGranularity([
        { ...validDelivery, measuredTokens: -1 },
      ]),
    RangeError,
  );
  assert.throws(
    () => compareEstimateMeasurementGranularity([validDelivery, validDelivery]),
    TypeError,
  );
});
