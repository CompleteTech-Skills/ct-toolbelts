import {
  pairEstimateMeasurements,
  type ConflictingReadingRecord,
  type DeliveryObservation,
  type MeasurementReading,
  type PairedEstimateItem,
  type PairingKey,
  type UnmatchedMeasurementReading,
} from "./estimate-measurement-pairing.ts";
import {
  compareItemEstimateSelection,
  type EstimateSelectionDistribution,
} from "./estimate-measurement-selection.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

/** Counts of unpaired deliveries grouped by pairing exclusion reason. */
export type UnmeasuredReasonCounts = {
  missingMeasurement: number;
  unmatchedDelivery: number;
  conflict: number;
};

/** Estimated token sums of unpaired deliveries grouped by pairing exclusion reason. */
export type UnmeasuredReasonTokens = {
  missingMeasurement: number;
  unmatchedDelivery: number;
  conflict: number;
};

/** Per-band coverage and unmeasured reconciliation after pairing deliveries to readings. */
export type CoverageAfterPairingBand = {
  lowerInclusive: number;
  upperExclusive: number | null;
  measuredCount: number;
  unmeasuredCount: number;
  missingMeasurementCount: number;
  unmatchedDeliveryCount: number;
  conflictCount: number;
  measuredEstimatedTokens: number;
  unmeasuredEstimatedTokens: number;
  missingMeasurementEstimatedTokens: number;
  unmatchedDeliveryEstimatedTokens: number;
  conflictEstimatedTokens: number;
  hasMeasuredExample: boolean;
  /** True when at least one delivery falls in this band and none has a usable measurement. */
  lacksUsableMeasurement: boolean;
};

/** Per-source selection distribution, reconciled unmeasured totals, and paired errors. */
export type SourceCoverageAfterPairing = {
  source: string;
  measured: EstimateSelectionDistribution;
  unmeasured: EstimateSelectionDistribution;
  estimatedTokenMeasurementShare: number | null;
  unmeasuredCountsByReason: UnmeasuredReasonCounts;
  unmeasuredEstimatedTokensByReason: UnmeasuredReasonTokens;
  unmeasuredCountReconciled: boolean;
  unmeasuredEstimatedTokensReconciled: boolean;
  /** Sum of measuredTokens across unambiguously paired deliveries (including real zero). */
  measuredTokensTotal: number;
  /** Aggregate absolute error across unambiguously paired deliveries only. */
  totalAbsoluteError: number;
  /** Mean absolute error across unambiguously paired deliveries, or null when none are paired. */
  meanAbsoluteError: number | null;
  bands: CoverageAfterPairingBand[];
};

/** Combined pairing and size-selection report without any supplied context text. */
export type EstimateCoverageAfterPairingReport = {
  deliveryCount: number;
  measurementCount: number;
  /** Unambiguously paired deliveries with a known measured token count (including 0). */
  sampleCount: number;
  /** Unpaired deliveries (missingMeasurement + unmatchedDelivery + conflict). */
  unknownCount: number;
  unmeasuredCountsByReason: UnmeasuredReasonCounts;
  unmeasuredEstimatedTokensByReason: UnmeasuredReasonTokens;
  /** Measurement-only keys excluded from delivery totals and bands. */
  unmatchedMeasurementCount: number;
  /** Total distinct conflicting keys (delivery-side and measurement-only). */
  conflictCount: number;
  /** Conflicting keys without any delivery observation. */
  conflictingMeasurementOnlyKeyCount: number;
  /** Aggregate absolute error across unambiguously paired deliveries only. */
  totalAbsoluteError: number;
  /** Mean absolute error across unambiguously paired deliveries, or null when sampleCount is 0. */
  meanAbsoluteError: number | null;
  /** Per-delivery pairing results in original delivery order, without context text. */
  items: PairedEstimateItem[];
  unmatchedMeasurements: UnmatchedMeasurementReading[];
  conflicts: ConflictingReadingRecord[];
  bySource: SourceCoverageAfterPairing[];
};

function hasSameKey(left: PairingKey, right: PairingKey): boolean {
  return (
    left.source === right.source &&
    left.id === right.id &&
    left.revision === right.revision &&
    left.observationId === right.observationId
  );
}

function findBandIndex(value: number, bandEdges: readonly number[]): number {
  let index = 0;
  while (index < bandEdges.length && value >= bandEdges[index]!) {
    index += 1;
  }
  return index;
}

/**
 * Compose pairEstimateMeasurements with compareItemEstimateSelection to show
 * which delivery size bands lack usable measurements after matching observations
 * to readings.
 *
 * For each source and band, unmeasured totals reconcile with missing, unmatched,
 * and conflicting deliveries. Ambiguous deliveries stay out of measured errors,
 * measured zero stays distinct from missing data, and supplied context text is
 * never returned or echoed.
 */
export function analyzeEstimateCoverageAfterPairing(
  deliveries: readonly DeliveryObservation[],
  measurements: readonly MeasurementReading[],
  bandEdges: readonly number[],
): EstimateCoverageAfterPairingReport {
  const pairing = pairEstimateMeasurements(deliveries, measurements);

  const observations: ItemSizeObservation[] = [];
  for (let index = 0; index < deliveries.length; index += 1) {
    const delivery = deliveries[index]!;
    const item = pairing.items[index]!;

    if (!hasSameKey(delivery, item)) {
      throw new Error("Pairing result identity did not match delivery order");
    }

    observations.push({
      id: item.id,
      source: item.source,
      context: delivery.context,
      measuredTokens: item.status === "paired" ? item.measuredTokens : null,
    });
  }

  const selection = compareItemEstimateSelection(observations, bandEdges);

  const itemsBySource = new Map<string, PairedEstimateItem[]>();
  for (const item of pairing.items) {
    const group = itemsBySource.get(item.source);
    if (group) {
      group.push(item);
    } else {
      itemsBySource.set(item.source, [item]);
    }
  }

  const totalUnmeasuredCountsByReason: UnmeasuredReasonCounts = {
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  };
  const totalUnmeasuredEstimatedTokensByReason: UnmeasuredReasonTokens = {
    missingMeasurement: 0,
    unmatchedDelivery: 0,
    conflict: 0,
  };

  const bySource: SourceCoverageAfterPairing[] = selection.bySource.map(
    (sourceSelection) => {
      const sourceItems = itemsBySource.get(sourceSelection.source) ?? [];
      const bands: CoverageAfterPairingBand[] = sourceSelection.bands.map(
        (band) => ({
          lowerInclusive: band.lowerInclusive,
          upperExclusive: band.upperExclusive,
          measuredCount: 0,
          unmeasuredCount: 0,
          missingMeasurementCount: 0,
          unmatchedDeliveryCount: 0,
          conflictCount: 0,
          measuredEstimatedTokens: 0,
          unmeasuredEstimatedTokens: 0,
          missingMeasurementEstimatedTokens: 0,
          unmatchedDeliveryEstimatedTokens: 0,
          conflictEstimatedTokens: 0,
          hasMeasuredExample: band.hasMeasuredExample,
          lacksUsableMeasurement: false,
        }),
      );

      const unmeasuredCountsByReason: UnmeasuredReasonCounts = {
        missingMeasurement: 0,
        unmatchedDelivery: 0,
        conflict: 0,
      };
      const unmeasuredEstimatedTokensByReason: UnmeasuredReasonTokens = {
        missingMeasurement: 0,
        unmatchedDelivery: 0,
        conflict: 0,
      };

      let measuredTokensTotal = 0;
      let totalAbsoluteError = 0;

      for (const item of sourceItems) {
        const band = bands[findBandIndex(item.estimatedTokens, bandEdges)]!;
        if (item.status === "paired") {
          band.measuredCount += 1;
          band.measuredEstimatedTokens += item.estimatedTokens;
          measuredTokensTotal += item.measuredTokens;
          totalAbsoluteError += item.absoluteError;
          continue;
        }

        band.unmeasuredCount += 1;
        band.unmeasuredEstimatedTokens += item.estimatedTokens;

        if (item.status === "missing-measurement") {
          band.missingMeasurementCount += 1;
          band.missingMeasurementEstimatedTokens += item.estimatedTokens;
          unmeasuredCountsByReason.missingMeasurement += 1;
          unmeasuredEstimatedTokensByReason.missingMeasurement +=
            item.estimatedTokens;
        } else if (item.status === "unmatched-delivery") {
          band.unmatchedDeliveryCount += 1;
          band.unmatchedDeliveryEstimatedTokens += item.estimatedTokens;
          unmeasuredCountsByReason.unmatchedDelivery += 1;
          unmeasuredEstimatedTokensByReason.unmatchedDelivery +=
            item.estimatedTokens;
        } else {
          band.conflictCount += 1;
          band.conflictEstimatedTokens += item.estimatedTokens;
          unmeasuredCountsByReason.conflict += 1;
          unmeasuredEstimatedTokensByReason.conflict += item.estimatedTokens;
        }
      }

      for (let index = 0; index < bands.length; index += 1) {
        const band = bands[index]!;
        const selectionBand = sourceSelection.bands[index]!;
        if (
          band.measuredCount !== selectionBand.measuredCount ||
          band.unmeasuredCount !== selectionBand.unmeasuredCount
        ) {
          throw new Error(
            "Band counts did not reconcile with selection report",
          );
        }
        band.hasMeasuredExample = band.measuredCount > 0;
        band.lacksUsableMeasurement =
          band.unmeasuredCount > 0 && band.measuredCount === 0;
      }

      const reconciledCount =
        unmeasuredCountsByReason.missingMeasurement +
        unmeasuredCountsByReason.unmatchedDelivery +
        unmeasuredCountsByReason.conflict;
      const reconciledTokens =
        unmeasuredEstimatedTokensByReason.missingMeasurement +
        unmeasuredEstimatedTokensByReason.unmatchedDelivery +
        unmeasuredEstimatedTokensByReason.conflict;

      totalUnmeasuredCountsByReason.missingMeasurement +=
        unmeasuredCountsByReason.missingMeasurement;
      totalUnmeasuredCountsByReason.unmatchedDelivery +=
        unmeasuredCountsByReason.unmatchedDelivery;
      totalUnmeasuredCountsByReason.conflict +=
        unmeasuredCountsByReason.conflict;

      totalUnmeasuredEstimatedTokensByReason.missingMeasurement +=
        unmeasuredEstimatedTokensByReason.missingMeasurement;
      totalUnmeasuredEstimatedTokensByReason.unmatchedDelivery +=
        unmeasuredEstimatedTokensByReason.unmatchedDelivery;
      totalUnmeasuredEstimatedTokensByReason.conflict +=
        unmeasuredEstimatedTokensByReason.conflict;

      return {
        source: sourceSelection.source,
        measured: sourceSelection.measured,
        unmeasured: sourceSelection.unmeasured,
        estimatedTokenMeasurementShare:
          sourceSelection.estimatedTokenMeasurementShare,
        unmeasuredCountsByReason,
        unmeasuredEstimatedTokensByReason,
        unmeasuredCountReconciled:
          reconciledCount === sourceSelection.unmeasured.itemCount,
        unmeasuredEstimatedTokensReconciled:
          reconciledTokens === sourceSelection.unmeasured.estimatedTokens,
        measuredTokensTotal,
        totalAbsoluteError,
        meanAbsoluteError:
          sourceSelection.measured.itemCount === 0
            ? null
            : totalAbsoluteError / sourceSelection.measured.itemCount,
        bands,
      };
    },
  );

  const conflictingMeasurementOnlyKeyCount = pairing.conflicts.filter(
    (conflict) => !conflict.hasDelivery,
  ).length;

  return {
    deliveryCount: pairing.deliveryCount,
    measurementCount: pairing.measurementCount,
    sampleCount: pairing.sampleCount,
    unknownCount: pairing.unknownCount,
    unmeasuredCountsByReason: totalUnmeasuredCountsByReason,
    unmeasuredEstimatedTokensByReason: totalUnmeasuredEstimatedTokensByReason,
    unmatchedMeasurementCount: pairing.unmatchedMeasurementCount,
    conflictCount: pairing.conflictCount,
    conflictingMeasurementOnlyKeyCount,
    totalAbsoluteError: pairing.totalAbsoluteError,
    meanAbsoluteError: pairing.meanAbsoluteError,
    items: pairing.items,
    unmatchedMeasurements: pairing.unmatchedMeasurements,
    conflicts: pairing.conflicts,
    bySource,
  };
}
