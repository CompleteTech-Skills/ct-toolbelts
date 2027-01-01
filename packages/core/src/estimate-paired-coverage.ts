import {
  summarizeEstimateMeasurementCoverage,
  type EstimateMeasurementCoverageStatus,
  type MissingObservationsBySource,
} from "./estimate-measurement-coverage.ts";
import {
  pairEstimateMeasurements,
  type DeliveryObservation,
  type MeasurementReading,
  type PairedEstimateItem,
  type PairingKey,
} from "./estimate-measurement-pairing.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

/** Estimated token weight summed across delivered items by pairing status. */
export type EstimatedTokensByPairingStatus = {
  /** Estimated tokens for unambiguously paired deliveries (including measured 0). */
  paired: number;
  /** Estimated tokens for deliveries matching a null or undefined measurement reading. */
  missingMeasurement: number;
  /** Estimated tokens for deliveries with no matching measurement reading. */
  unmatchedDelivery: number;
  /** Estimated tokens for deliveries excluded due to conflicts or duplicate delivery keys. */
  conflict: number;
};

/** Delivered item counts grouped by pairing status. */
export type DeliveryCountsByPairingStatus = {
  paired: number;
  missingMeasurement: number;
  unmatchedDelivery: number;
  conflict: number;
};

/** Coverage and error summary joining pairEstimateMeasurements with coverage reporting. */
export type EstimatePairedCoverageSummary = {
  coverageStatus: EstimateMeasurementCoverageStatus;
  /**
   * Fraction of total delivered estimated tokens backed by unambiguously paired
   * deliveries (0..1), or null when deliveryCount is 0 or totalEstimatedTokens is 0.
   * Ambiguous deliveries remain in the denominator; unmatched readings are excluded.
   */
  estimatedWeightCoverage: number | null;
  /** Total delivered items (denominator for coverage). Excludes unmatched measurement readings. */
  deliveryCount: number;
  /** Total measurement readings supplied to pairing. */
  measurementCount: number;
  /** Unambiguously paired deliveries with a known measured token count (including 0). */
  sampleCount: number;
  /** Unpaired deliveries (missingMeasurement + unmatchedDelivery + conflict). */
  unknownCount: number;
  /** Counts of delivered items grouped by pairing status. */
  countsByStatus: DeliveryCountsByPairingStatus;
  /** Sum of estimatedTokens across all delivered items (including ambiguous deliveries). */
  totalEstimatedTokens: number;
  /** Sum of estimatedTokens across unambiguously paired deliveries. */
  measuredEstimatedTokens: number;
  /** Sum of estimatedTokens across unpaired deliveries (missing, unmatched, conflict). */
  unknownEstimatedTokens: number;
  /** Estimated token weight broken down by pairing status. */
  estimatedTokensByStatus: EstimatedTokensByPairingStatus;
  /** Sum of measuredTokens across unambiguously paired deliveries (including measured 0). */
  measuredTokensTotal: number;
  /** Aggregate absolute error across unambiguously paired deliveries only. */
  totalAbsoluteError: number;
  /** Mean absolute error across unambiguously paired deliveries, or null when sampleCount is 0. */
  meanAbsoluteError: number | null;
  /** Measurement-only keys excluded from delivery counts and weight denominator. */
  unmatchedMeasurementCount: number;
  /** Total distinct conflicting keys (delivery-side and measurement-only). */
  conflictCount: number;
  /** Conflicting keys that had no delivery observation (excluded from delivery denominator). */
  conflictingMeasurementOnlyKeyCount: number;
  /** Per-delivery pairing results in original delivery order, without context text. */
  items: PairedEstimateItem[];
  /** Missing and unpaired observation IDs grouped by source from the coverage summary. */
  missingBySource: MissingObservationsBySource[];
  /** Full observation identities (source, id, revision, observationId) for unpaired deliveries. */
  unpairedKeys: PairingKey[];
};

function hasSameKey(left: PairingKey, right: PairingKey): boolean {
  return (
    left.source === right.source &&
    left.id === right.id &&
    left.revision === right.revision &&
    left.observationId === right.observationId
  );
}

/**
 * Connect pairEstimateMeasurements to summarizeEstimateMeasurementCoverage using
 * original delivery order and full (source, id, revision, observationId) identity.
 *
 * Ambiguous deliveries stay in the denominator, unmatched measurement readings
 * are excluded from delivery coverage, measured zero remains distinct from
 * missing readings, and supplied context text is never returned or echoed.
 */
export function summarizeEstimatePairedCoverage(
  deliveries: readonly DeliveryObservation[],
  measurements: readonly MeasurementReading[],
): EstimatePairedCoverageSummary {
  const pairing = pairEstimateMeasurements(deliveries, measurements);

  const observations: ItemSizeObservation[] = [];
  const countsByStatus: DeliveryCountsByPairingStatus = {
    paired: 0,
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  };
  const estimatedTokensByStatus: EstimatedTokensByPairingStatus = {
    paired: 0,
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  };
  const unpairedKeys: PairingKey[] = [];

  for (let index = 0; index < deliveries.length; index += 1) {
    const delivery = deliveries[index];
    const item = pairing.items[index];

    if (!hasSameKey(delivery, item)) {
      throw new Error("Pairing result identity did not match delivery order");
    }

    if (item.status === "paired") {
      countsByStatus.paired += 1;
      estimatedTokensByStatus.paired += item.estimatedTokens;
    } else if (item.status === "missing-measurement") {
      countsByStatus.missingMeasurement += 1;
      estimatedTokensByStatus.missingMeasurement += item.estimatedTokens;
      unpairedKeys.push({
        source: item.source,
        id: item.id,
        revision: item.revision,
        observationId: item.observationId,
      });
    } else if (item.status === "unmatched-delivery") {
      countsByStatus.unmatchedDelivery += 1;
      estimatedTokensByStatus.unmatchedDelivery += item.estimatedTokens;
      unpairedKeys.push({
        source: item.source,
        id: item.id,
        revision: item.revision,
        observationId: item.observationId,
      });
    } else {
      countsByStatus.conflict += 1;
      estimatedTokensByStatus.conflict += item.estimatedTokens;
      unpairedKeys.push({
        source: item.source,
        id: item.id,
        revision: item.revision,
        observationId: item.observationId,
      });
    }

    observations.push({
      id: item.id,
      source: item.source,
      context: delivery.context,
      measuredTokens: item.status === "paired" ? item.measuredTokens : null,
    });
  }

  const coverage = summarizeEstimateMeasurementCoverage(observations);
  const conflictingMeasurementOnlyKeyCount = pairing.conflicts.filter(
    (conflict) => !conflict.hasDelivery,
  ).length;

  return {
    coverageStatus: coverage.coverageStatus,
    estimatedWeightCoverage: coverage.estimatedWeightCoverage,
    deliveryCount: pairing.deliveryCount,
    measurementCount: pairing.measurementCount,
    sampleCount: coverage.sampleCount,
    unknownCount: coverage.unknownCount,
    countsByStatus,
    totalEstimatedTokens: coverage.totalEstimatedTokens,
    measuredEstimatedTokens: coverage.measuredEstimatedTokens,
    unknownEstimatedTokens: coverage.unknownEstimatedTokens,
    estimatedTokensByStatus,
    measuredTokensTotal: coverage.measuredTokensTotal,
    totalAbsoluteError: coverage.totalAbsoluteError,
    meanAbsoluteError: coverage.meanAbsoluteError,
    unmatchedMeasurementCount: pairing.unmatchedMeasurementCount,
    conflictCount: pairing.conflictCount,
    conflictingMeasurementOnlyKeyCount,
    items: pairing.items,
    missingBySource: coverage.missingBySource,
    unpairedKeys,
  };
}
