import {
  pairEstimateMeasurements,
  type DeliveryObservation,
  type EstimateMeasurementPairingSummary,
  type MeasurementReading,
  type PairingKey,
  type PairedEstimateItem,
} from "./estimate-measurement-pairing.ts";

export type ReadingWithdrawalStatus = PairedEstimateItem["status"];

/** Previously usable observation whose reading became missing, absent, or conflicting. */
export type LostReadingEvidenceRecord = PairingKey & {
  previousStatus: "paired";
  nextStatus: Exclude<ReadingWithdrawalStatus, "paired">;
  estimatedTokens: number;
  previousMeasuredTokens: number;
  previousAbsoluteError: number;
  sampleCountDelta: -1;
  totalAbsoluteErrorDelta: number;
};

/** Previously unusable delivery observation that became measurable. */
export type WithdrawalBecameMeasurableRecord = PairingKey & {
  previousStatus: Exclude<ReadingWithdrawalStatus, "paired">;
  nextStatus: "paired";
  estimatedTokens: number;
  measuredTokens: number;
  absoluteError: number;
  sampleCountDelta: 1;
  totalAbsoluteErrorDelta: number;
};

/** Per-source changes in usable paired samples and absolute error. */
export type ReadingWithdrawalSourceSummary = {
  source: string;
  sampleCountBefore: number;
  sampleCountDelta: number;
  sampleCountAfter: number;
  totalAbsoluteErrorBefore: number;
  totalAbsoluteErrorDelta: number;
  totalAbsoluteErrorAfter: number;
};

export type ReadingWithdrawalReconciliation = {
  deliveryCount: number;
  measurementCountBefore: number;
  measurementCountDelta: number;
  measurementCountAfter: number;
  sampleCountBefore: number;
  sampleCountDelta: number;
  sampleCountAfter: number;
  totalAbsoluteErrorBefore: number;
  totalAbsoluteErrorDelta: number;
  totalAbsoluteErrorAfter: number;
  meanAbsoluteErrorBefore: number | null;
  meanAbsoluteErrorAfter: number | null;
  reconciled: boolean;
};

export type EstimateReadingWithdrawalReport = {
  previous: EstimateMeasurementPairingSummary;
  next: EstimateMeasurementPairingSummary;
  lostEvidence: LostReadingEvidenceRecord[];
  becameMeasurable: WithdrawalBecameMeasurableRecord[];
  bySource: ReadingWithdrawalSourceSummary[];
  reconciliation: ReadingWithdrawalReconciliation;
  syntheticNote: string;
};

const SYNTHETIC_NOTE =
  "Synthetic data verifies arithmetic only; reserve real error claims for genuine supplied observations.";

function keyId(key: PairingKey): string {
  return JSON.stringify([key.source, key.id, key.revision, key.observationId]);
}

function copyKey(key: PairingKey): PairingKey {
  return {
    source: key.source,
    id: key.id,
    revision: key.revision,
    observationId: key.observationId,
  };
}

function emptySource(source: string): ReadingWithdrawalSourceSummary {
  return {
    source,
    sampleCountBefore: 0,
    sampleCountDelta: 0,
    sampleCountAfter: 0,
    totalAbsoluteErrorBefore: 0,
    totalAbsoluteErrorDelta: 0,
    totalAbsoluteErrorAfter: 0,
  };
}

function summarizeBySource(
  previous: EstimateMeasurementPairingSummary,
  next: EstimateMeasurementPairingSummary,
): ReadingWithdrawalSourceSummary[] {
  const bySource = new Map<string, ReadingWithdrawalSourceSummary>();
  for (const item of [...previous.items, ...next.items]) {
    if (!bySource.has(item.source))
      bySource.set(item.source, emptySource(item.source));
  }

  for (const item of previous.items) {
    if (item.status !== "paired") continue;
    const summary = bySource.get(item.source)!;
    summary.sampleCountBefore += 1;
    summary.totalAbsoluteErrorBefore += item.absoluteError;
  }
  for (const item of next.items) {
    if (item.status !== "paired") continue;
    const summary = bySource.get(item.source)!;
    summary.sampleCountAfter += 1;
    summary.totalAbsoluteErrorAfter += item.absoluteError;
  }

  for (const summary of bySource.values()) {
    summary.sampleCountDelta =
      summary.sampleCountAfter - summary.sampleCountBefore;
    summary.totalAbsoluteErrorDelta =
      summary.totalAbsoluteErrorAfter - summary.totalAbsoluteErrorBefore;
  }
  return [...bySource.values()].sort((left, right) =>
    left.source < right.source ? -1 : left.source > right.source ? 1 : 0,
  );
}

/** Compare two complete reading snapshots against one fixed delivery set. */
export function analyzeEstimateReadingWithdrawals(
  deliveries: readonly DeliveryObservation[],
  previousReadings: readonly MeasurementReading[],
  nextReadings: readonly MeasurementReading[],
): EstimateReadingWithdrawalReport {
  const previous = pairEstimateMeasurements(deliveries, previousReadings);
  const next = pairEstimateMeasurements(deliveries, nextReadings);
  const lostEvidence: LostReadingEvidenceRecord[] = [];
  const becameMeasurable: WithdrawalBecameMeasurableRecord[] = [];

  const nextByKey = new Map(next.items.map((item) => [keyId(item), item]));
  for (const before of previous.items) {
    const after = nextByKey.get(keyId(before));
    if (!after) {
      throw new Error("Pairing snapshots did not preserve the delivery set");
    }
    if (before.status === "paired" && after.status !== "paired") {
      lostEvidence.push({
        ...copyKey(before),
        previousStatus: "paired",
        nextStatus: after.status,
        estimatedTokens: before.estimatedTokens,
        previousMeasuredTokens: before.measuredTokens,
        previousAbsoluteError: before.absoluteError,
        sampleCountDelta: -1,
        totalAbsoluteErrorDelta: -before.absoluteError,
      });
    }
    if (before.status !== "paired" && after.status === "paired") {
      becameMeasurable.push({
        ...copyKey(after),
        previousStatus: before.status,
        nextStatus: "paired",
        estimatedTokens: after.estimatedTokens,
        measuredTokens: after.measuredTokens,
        absoluteError: after.absoluteError,
        sampleCountDelta: 1,
        totalAbsoluteErrorDelta: after.absoluteError,
      });
    }
  }

  const bySource = summarizeBySource(previous, next);
  const sampleCountDelta = next.sampleCount - previous.sampleCount;
  const totalAbsoluteErrorDelta =
    next.totalAbsoluteError - previous.totalAbsoluteError;
  const measurementCountDelta =
    next.measurementCount - previous.measurementCount;
  const sourceSampleDelta = bySource.reduce(
    (total, item) => total + item.sampleCountDelta,
    0,
  );
  const sourceErrorDelta = bySource.reduce(
    (total, item) => total + item.totalAbsoluteErrorDelta,
    0,
  );
  const reconciled =
    previous.deliveryCount === next.deliveryCount &&
    previous.sampleCount + sampleCountDelta === next.sampleCount &&
    previous.totalAbsoluteError + totalAbsoluteErrorDelta ===
      next.totalAbsoluteError &&
    previous.measurementCount + measurementCountDelta ===
      next.measurementCount &&
    sourceSampleDelta === sampleCountDelta &&
    sourceErrorDelta === totalAbsoluteErrorDelta &&
    bySource.every(
      (item) =>
        item.sampleCountBefore + item.sampleCountDelta ===
          item.sampleCountAfter &&
        item.totalAbsoluteErrorBefore + item.totalAbsoluteErrorDelta ===
          item.totalAbsoluteErrorAfter,
    );

  return {
    previous,
    next,
    lostEvidence,
    becameMeasurable,
    bySource,
    reconciliation: {
      deliveryCount: previous.deliveryCount,
      measurementCountBefore: previous.measurementCount,
      measurementCountDelta,
      measurementCountAfter: next.measurementCount,
      sampleCountBefore: previous.sampleCount,
      sampleCountDelta,
      sampleCountAfter: next.sampleCount,
      totalAbsoluteErrorBefore: previous.totalAbsoluteError,
      totalAbsoluteErrorDelta,
      totalAbsoluteErrorAfter: next.totalAbsoluteError,
      meanAbsoluteErrorBefore: previous.meanAbsoluteError,
      meanAbsoluteErrorAfter: next.meanAbsoluteError,
      reconciled,
    },
    syntheticNote: SYNTHETIC_NOTE,
  };
}
