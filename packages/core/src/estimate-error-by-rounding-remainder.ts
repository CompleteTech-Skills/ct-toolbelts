import type {
  DeliveryObservation,
  EstimateMeasurementPairingSummary,
} from "./estimate-measurement-pairing.ts";

/** Error totals and excluded delivery counts for one code point remainder. */
export type RoundingRemainderErrorGroup = {
  remainder: 0 | 1 | 2 | 3;
  observationCount: number;
  sampleCount: number;
  missingMeasurementCount: number;
  unmatchedDeliveryCount: number;
  conflictingDeliveryCount: number;
  /** Sum of rounded estimate minus measured tokens for paired observations. */
  totalSignedError: number;
  totalAbsoluteError: number;
  /** Sum of ceil(codePoints / 4) - codePoints / 4 for paired observations. */
  totalRoundingContribution: number;
  /** Sum of codePoints / 4 - measured tokens for paired observations. */
  totalUnderlyingRatioError: number;
};

/** Rounding error report over delivery and measurement pairing results. */
export type EstimateErrorByRoundingRemainderReport = {
  groups: RoundingRemainderErrorGroup[];
  deliveryCount: number;
  pairedSampleCount: number;
  missingMeasurementCount: number;
  unmatchedDeliveryCount: number;
  conflictingDeliveryCount: number;
  unmatchedMeasurementCount: number;
  /** Conflicting keys that had no delivery observation. */
  conflictingMeasurementOnlyKeyCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
  totalRoundingContribution: number;
  totalUnderlyingRatioError: number;
};

type MutableGroup = Omit<RoundingRemainderErrorGroup, "remainder">;

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function createGroup(): MutableGroup {
  return {
    observationCount: 0,
    sampleCount: 0,
    missingMeasurementCount: 0,
    unmatchedDeliveryCount: 0,
    conflictingDeliveryCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    totalRoundingContribution: 0,
    totalUnderlyingRatioError: 0,
  };
}

function codePointCount(value: string): number {
  let count = 0;
  for (const _codePoint of value) count += 1;
  return count;
}

function hasSameKey(
  delivery: DeliveryObservation,
  item: EstimateMeasurementPairingSummary["items"][number],
): boolean {
  return (
    delivery.source === item.source &&
    delivery.id === item.id &&
    delivery.revision === item.revision &&
    delivery.observationId === item.observationId
  );
}

/**
 * Explain paired estimate error by delivered text length modulo four. The report
 * contains only counts and numeric aggregates; delivered text is never returned.
 */
export function reportEstimateErrorByRoundingRemainder(
  deliveries: readonly DeliveryObservation[],
  pairing: EstimateMeasurementPairingSummary,
): EstimateErrorByRoundingRemainderReport {
  if (!Array.isArray(deliveries)) {
    throw new TypeError("Deliveries must be an array");
  }
  if (
    typeof pairing !== "object" ||
    pairing === null ||
    !Array.isArray(pairing.items) ||
    pairing.items.length !== deliveries.length ||
    pairing.deliveryCount !== deliveries.length
  ) {
    throw new TypeError("Pairing summary must contain one item per delivery");
  }

  const groups = [createGroup(), createGroup(), createGroup(), createGroup()];
  const totals = createGroup();

  for (let index = 0; index < deliveries.length; index += 1) {
    const delivery = deliveries[index];
    const item = pairing.items[index];
    if (
      typeof delivery !== "object" ||
      delivery === null ||
      typeof delivery.context !== "string"
    ) {
      throw new TypeError("Each delivery must include a string context");
    }
    if (!hasSameKey(delivery, item)) {
      throw new TypeError("Pairing summary delivery keys must match in order");
    }

    const remainder = (codePointCount(delivery.context) % 4) as 0 | 1 | 2 | 3;
    const group = groups[remainder];
    group.observationCount += 1;
    totals.observationCount += 1;

    if (item.status === "paired") {
      const exactRatioEstimate = codePointCount(delivery.context) / 4;
      const roundingContribution = item.estimatedTokens - exactRatioEstimate;
      const underlyingRatioError = exactRatioEstimate - item.measuredTokens;
      for (const target of [group, totals]) {
        target.sampleCount += 1;
        target.totalSignedError += item.signedError;
        target.totalAbsoluteError += item.absoluteError;
        target.totalRoundingContribution += roundingContribution;
        target.totalUnderlyingRatioError += underlyingRatioError;
      }
    } else if (item.status === "missing-measurement") {
      group.missingMeasurementCount += 1;
      totals.missingMeasurementCount += 1;
    } else if (item.status === "unmatched-delivery") {
      group.unmatchedDeliveryCount += 1;
      totals.unmatchedDeliveryCount += 1;
    } else {
      group.conflictingDeliveryCount += 1;
      totals.conflictingDeliveryCount += 1;
    }
  }

  const finalize = (
    value: MutableGroup,
  ): Omit<MutableGroup, "sampleCount" | "observationCount"> & {
    observationCount: number;
    sampleCount: number;
  } => ({
    ...value,
    totalSignedError: normalizeZero(value.totalSignedError),
    totalAbsoluteError: normalizeZero(value.totalAbsoluteError),
    totalRoundingContribution: normalizeZero(value.totalRoundingContribution),
    totalUnderlyingRatioError: normalizeZero(value.totalUnderlyingRatioError),
  });

  return {
    groups: groups.map((group, remainder) => ({
      remainder: remainder as 0 | 1 | 2 | 3,
      ...finalize(group),
    })),
    deliveryCount: deliveries.length,
    pairedSampleCount: totals.sampleCount,
    missingMeasurementCount: totals.missingMeasurementCount,
    unmatchedDeliveryCount: totals.unmatchedDeliveryCount,
    conflictingDeliveryCount: totals.conflictingDeliveryCount,
    unmatchedMeasurementCount: pairing.unmatchedMeasurementCount,
    conflictingMeasurementOnlyKeyCount: pairing.conflicts.filter(
      (conflict) => !conflict.hasDelivery,
    ).length,
    totalSignedError: normalizeZero(totals.totalSignedError),
    totalAbsoluteError: normalizeZero(totals.totalAbsoluteError),
    totalRoundingContribution: normalizeZero(totals.totalRoundingContribution),
    totalUnderlyingRatioError: normalizeZero(totals.totalUnderlyingRatioError),
  };
}
