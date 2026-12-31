import {
  pairEstimateMeasurements,
  type ConflictingReadingRecord,
  type DeliveryObservation,
  type EstimateMeasurementPairingSummary,
  type MeasurementReading,
  type PairingConflictReason,
  type PairingKey,
  type UnmatchedMeasurementReading,
} from "./estimate-measurement-pairing.ts";

export type {
  ConflictingReadingRecord,
  DeliveryObservation,
  EstimateMeasurementPairingSummary,
  MeasurementReading,
  PairingConflictReason,
  PairingKey,
  UnmatchedMeasurementReading,
};

/** Delivery observation that transitioned from unpaired to unambiguously paired. */
export type BecameMeasurableRecord = PairingKey & {
  previousStatus: "unmatched-delivery" | "missing-measurement";
  nextStatus: "paired";
  estimatedTokens: number;
  previousMeasuredTokens: null;
  measuredTokens: number;
  signedError: number;
  absoluteError: number;
  sampleCountDelta: 1;
  totalAbsoluteErrorDelta: number;
};

/** Earlier paired delivery observation that became conflicting after adding late readings. */
export type BecameDisputedRecord = PairingKey & {
  previousStatus: "paired";
  nextStatus: "conflict";
  conflictReason: PairingConflictReason;
  estimatedTokens: number;
  previousMeasuredTokens: number;
  previousSignedError: number;
  previousAbsoluteError: number;
  distinctMeasuredTokens: Array<number | null>;
  deliveryCount: number;
  measurementCount: number;
  sampleCountDelta: -1;
  totalAbsoluteErrorDelta: number;
};

/** Delivery observation that was unpaired (not paired) and became conflicting. */
export type UnpairedBecameConflictingRecord = PairingKey & {
  previousStatus: "unmatched-delivery" | "missing-measurement";
  nextStatus: "conflict";
  conflictReason: PairingConflictReason;
  estimatedTokens: number;
  distinctMeasuredTokens: Array<number | null>;
  deliveryCount: number;
  measurementCount: number;
  sampleCountDelta: 0;
  totalAbsoluteErrorDelta: 0;
};

/** Delivery observation that moved from unmatched-delivery to missing-measurement. */
export type UnmatchedBecameMissingRecord = PairingKey & {
  previousStatus: "unmatched-delivery";
  nextStatus: "missing-measurement";
  estimatedTokens: number;
  sampleCountDelta: 0;
  totalAbsoluteErrorDelta: 0;
};

/** Delivery observation whose repeated late reading matched the existing reading with no conflict. */
export type ConfirmedReadingRecord = PairingKey & {
  status: "paired" | "missing-measurement";
  previousMeasurementCount: number;
  nextMeasurementCount: number;
  addedReadingCount: number;
  measuredTokens: number | null;
  sampleCountDelta: 0;
  totalAbsoluteErrorDelta: 0;
};

/** Kind of transition observed for a measurement-only key (no matching delivery). */
export type UnmatchedMeasurementChangeKind =
  "added" | "confirmed" | "became-conflicting" | "conflict-updated";

/** Transition record for a measurement key that does not appear in the delivery log. */
export type UnmatchedMeasurementChangeRecord = PairingKey & {
  kind: UnmatchedMeasurementChangeKind;
  previousMeasurementStatus: "absent" | "measured" | "missing" | "conflict";
  nextMeasurementStatus: "measured" | "missing" | "conflict";
  previousReadingCount: number;
  nextReadingCount: number;
  addedReadingCount: number;
  measuredTokens: number | null;
  distinctMeasuredTokens: Array<number | null>;
};

/** Reconciliation linking the before and after pairing summaries. */
export type LateReadingReconciliation = {
  deliveryCountBefore: number;
  deliveryCountAfter: number;
  measurementCountBefore: number;
  lateMeasurementCount: number;
  measurementCountAfter: number;
  sampleCountBefore: number;
  sampleCountDeltaFromMeasurable: number;
  sampleCountDeltaFromDisputed: number;
  sampleCountDelta: number;
  sampleCountAfter: number;
  totalAbsoluteErrorBefore: number;
  totalAbsoluteErrorDeltaFromMeasurable: number;
  totalAbsoluteErrorDeltaFromDisputed: number;
  totalAbsoluteErrorDelta: number;
  totalAbsoluteErrorAfter: number;
  meanAbsoluteErrorBefore: number | null;
  meanAbsoluteErrorAfter: number | null;
  unknownCountBefore: number;
  unknownCountDelta: number;
  unknownCountAfter: number;
  missingMeasurementCountBefore: number;
  missingMeasurementCountDelta: number;
  missingMeasurementCountAfter: number;
  unmatchedDeliveryCountBefore: number;
  unmatchedDeliveryCountDelta: number;
  unmatchedDeliveryCountAfter: number;
  conflictingDeliveryCountBefore: number;
  conflictingDeliveryCountDelta: number;
  conflictingDeliveryCountAfter: number;
  unmatchedMeasurementCountBefore: number;
  unmatchedMeasurementCountDelta: number;
  unmatchedMeasurementCountAfter: number;
  conflictCountBefore: number;
  conflictCountDelta: number;
  conflictCountAfter: number;
  reconciled: boolean;
};

/** Complete report comparing pairing results before and after combining late measurement readings. */
export type EstimateLateReadingCorrectionReport = {
  before: EstimateMeasurementPairingSummary;
  after: EstimateMeasurementPairingSummary;
  becameMeasurable: BecameMeasurableRecord[];
  becameDisputed: BecameDisputedRecord[];
  unpairedBecameConflicting: UnpairedBecameConflictingRecord[];
  unmatchedBecameMissing: UnmatchedBecameMissingRecord[];
  confirmedReadings: ConfirmedReadingRecord[];
  unmatchedMeasurementChanges: UnmatchedMeasurementChangeRecord[];
  reconciliation: LateReadingReconciliation;
  syntheticNote: string;
};

const SYNTHETIC_NOTE =
  "Synthetic data verifies arithmetic only; reserve real error claims for genuine supplied observations.";

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareKeys(left: PairingKey, right: PairingKey): number {
  return (
    compareCodeUnits(left.source, right.source) ||
    compareCodeUnits(left.id, right.id) ||
    compareCodeUnits(left.revision, right.revision) ||
    compareCodeUnits(left.observationId, right.observationId)
  );
}

function makeKeyId(key: PairingKey): string {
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

function countByKey(
  measurements: readonly MeasurementReading[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of measurements) {
    const keyId = makeKeyId(entry);
    counts.set(keyId, (counts.get(keyId) ?? 0) + 1);
  }
  return counts;
}

/**
 * Compare pairing outcomes before and after combining an initial measurement
 * batch with a late batch, using pairEstimateMeasurements for both passes.
 *
 * Reports which exact observations became measurable, which earlier paired
 * measurements became disputed, repeated identical readings vs conflicts, and
 * measurement-only changes. Reconciles every delta against the two complete
 * summaries and never returns supplied context text.
 */
export function analyzeLateReadingCorrections(
  deliveries: readonly DeliveryObservation[],
  initialMeasurements: readonly MeasurementReading[],
  lateMeasurements: readonly MeasurementReading[],
): EstimateLateReadingCorrectionReport {
  if (!Array.isArray(lateMeasurements)) {
    throw new TypeError("Late measurements must be an array");
  }
  if (!Array.isArray(initialMeasurements)) {
    throw new TypeError("Initial measurements must be an array");
  }

  const before = pairEstimateMeasurements(deliveries, initialMeasurements);
  const combinedMeasurements = [...initialMeasurements, ...lateMeasurements];
  const after = pairEstimateMeasurements(deliveries, combinedMeasurements);

  const initialCounts = countByKey(initialMeasurements);
  const lateCounts = countByKey(lateMeasurements);

  const afterConflictByKey = new Map<string, ConflictingReadingRecord>();
  for (const conflict of after.conflicts) {
    afterConflictByKey.set(makeKeyId(conflict), conflict);
  }

  const becameMeasurable: BecameMeasurableRecord[] = [];
  const becameDisputed: BecameDisputedRecord[] = [];
  const unpairedBecameConflicting: UnpairedBecameConflictingRecord[] = [];
  const unmatchedBecameMissing: UnmatchedBecameMissingRecord[] = [];
  const confirmedReadings: ConfirmedReadingRecord[] = [];

  let sampleCountDeltaFromMeasurable = 0;
  let sampleCountDeltaFromDisputed = 0;
  let totalAbsoluteErrorDeltaFromMeasurable = 0;
  let totalAbsoluteErrorDeltaFromDisputed = 0;

  for (let index = 0; index < before.items.length; index += 1) {
    const prev = before.items[index];
    const next = after.items[index];
    const keyId = makeKeyId(prev);
    const addedReadingCount = lateCounts.get(keyId) ?? 0;

    if (
      (prev.status === "unmatched-delivery" ||
        prev.status === "missing-measurement") &&
      next.status === "paired"
    ) {
      becameMeasurable.push({
        ...copyKey(prev),
        previousStatus: prev.status,
        nextStatus: "paired",
        estimatedTokens: next.estimatedTokens,
        previousMeasuredTokens: null,
        measuredTokens: next.measuredTokens,
        signedError: next.signedError,
        absoluteError: next.absoluteError,
        sampleCountDelta: 1,
        totalAbsoluteErrorDelta: next.absoluteError,
      });
      sampleCountDeltaFromMeasurable += 1;
      totalAbsoluteErrorDeltaFromMeasurable += next.absoluteError;
      continue;
    }

    if (prev.status === "paired" && next.status === "conflict") {
      const conflict = afterConflictByKey.get(keyId);
      becameDisputed.push({
        ...copyKey(prev),
        previousStatus: "paired",
        nextStatus: "conflict",
        conflictReason: next.conflictReason,
        estimatedTokens: prev.estimatedTokens,
        previousMeasuredTokens: prev.measuredTokens,
        previousSignedError: prev.signedError,
        previousAbsoluteError: prev.absoluteError,
        distinctMeasuredTokens: conflict
          ? [...conflict.distinctMeasuredTokens]
          : [],
        deliveryCount: conflict?.deliveryCount ?? 1,
        measurementCount: conflict?.measurementCount ?? 0,
        sampleCountDelta: -1,
        totalAbsoluteErrorDelta: -prev.absoluteError,
      });
      sampleCountDeltaFromDisputed -= 1;
      totalAbsoluteErrorDeltaFromDisputed -= prev.absoluteError;
      continue;
    }

    if (
      (prev.status === "unmatched-delivery" ||
        prev.status === "missing-measurement") &&
      next.status === "conflict"
    ) {
      const conflict = afterConflictByKey.get(keyId);
      unpairedBecameConflicting.push({
        ...copyKey(prev),
        previousStatus: prev.status,
        nextStatus: "conflict",
        conflictReason: next.conflictReason,
        estimatedTokens: next.estimatedTokens,
        distinctMeasuredTokens: conflict
          ? [...conflict.distinctMeasuredTokens]
          : [],
        deliveryCount: conflict?.deliveryCount ?? 1,
        measurementCount: conflict?.measurementCount ?? 0,
        sampleCountDelta: 0,
        totalAbsoluteErrorDelta: 0,
      });
      continue;
    }

    if (
      prev.status === "unmatched-delivery" &&
      next.status === "missing-measurement"
    ) {
      unmatchedBecameMissing.push({
        ...copyKey(prev),
        previousStatus: "unmatched-delivery",
        nextStatus: "missing-measurement",
        estimatedTokens: next.estimatedTokens,
        sampleCountDelta: 0,
        totalAbsoluteErrorDelta: 0,
      });
      continue;
    }

    if (
      (prev.status === "paired" && next.status === "paired") ||
      (prev.status === "missing-measurement" &&
        next.status === "missing-measurement")
    ) {
      if (addedReadingCount > 0) {
        const previousMeasurementCount = initialCounts.get(keyId) ?? 0;
        confirmedReadings.push({
          ...copyKey(prev),
          status: next.status,
          previousMeasurementCount,
          nextMeasurementCount: previousMeasurementCount + addedReadingCount,
          addedReadingCount,
          measuredTokens: next.status === "paired" ? next.measuredTokens : null,
          sampleCountDelta: 0,
          totalAbsoluteErrorDelta: 0,
        });
      }
    }
  }

  const beforeUnmatchedByKey = new Map<string, UnmatchedMeasurementReading>();
  for (const reading of before.unmatchedMeasurements) {
    beforeUnmatchedByKey.set(makeKeyId(reading), reading);
  }
  const afterUnmatchedByKey = new Map<string, UnmatchedMeasurementReading>();
  for (const reading of after.unmatchedMeasurements) {
    afterUnmatchedByKey.set(makeKeyId(reading), reading);
  }
  const beforeOrphanConflictByKey = new Map<string, ConflictingReadingRecord>();
  for (const conflict of before.conflicts) {
    if (!conflict.hasDelivery) {
      beforeOrphanConflictByKey.set(makeKeyId(conflict), conflict);
    }
  }
  const afterOrphanConflictByKey = new Map<string, ConflictingReadingRecord>();
  for (const conflict of after.conflicts) {
    if (!conflict.hasDelivery) {
      afterOrphanConflictByKey.set(makeKeyId(conflict), conflict);
    }
  }

  const orphanKeyIds = new Set<string>([
    ...beforeUnmatchedByKey.keys(),
    ...afterUnmatchedByKey.keys(),
    ...beforeOrphanConflictByKey.keys(),
    ...afterOrphanConflictByKey.keys(),
  ]);

  const unmatchedMeasurementChanges: UnmatchedMeasurementChangeRecord[] = [];

  for (const keyId of orphanKeyIds) {
    const prevUnmatched = beforeUnmatchedByKey.get(keyId);
    const nextUnmatched = afterUnmatchedByKey.get(keyId);
    const prevConflict = beforeOrphanConflictByKey.get(keyId);
    const nextConflict = afterOrphanConflictByKey.get(keyId);

    const addedReadingCount = lateCounts.get(keyId) ?? 0;

    if (!prevUnmatched && !prevConflict && nextUnmatched) {
      unmatchedMeasurementChanges.push({
        ...copyKey(nextUnmatched),
        kind: "added",
        previousMeasurementStatus: "absent",
        nextMeasurementStatus: nextUnmatched.measurementStatus,
        previousReadingCount: 0,
        nextReadingCount: nextUnmatched.readingCount,
        addedReadingCount,
        measuredTokens: nextUnmatched.measuredTokens,
        distinctMeasuredTokens: [nextUnmatched.measuredTokens],
      });
      continue;
    }

    if (!prevUnmatched && !prevConflict && nextConflict) {
      unmatchedMeasurementChanges.push({
        ...copyKey(nextConflict),
        kind: "added",
        previousMeasurementStatus: "absent",
        nextMeasurementStatus: "conflict",
        previousReadingCount: 0,
        nextReadingCount: nextConflict.measurementCount,
        addedReadingCount,
        measuredTokens: null,
        distinctMeasuredTokens: [...nextConflict.distinctMeasuredTokens],
      });
      continue;
    }

    if (prevUnmatched && nextUnmatched && addedReadingCount > 0) {
      unmatchedMeasurementChanges.push({
        ...copyKey(nextUnmatched),
        kind: "confirmed",
        previousMeasurementStatus: prevUnmatched.measurementStatus,
        nextMeasurementStatus: nextUnmatched.measurementStatus,
        previousReadingCount: prevUnmatched.readingCount,
        nextReadingCount: nextUnmatched.readingCount,
        addedReadingCount,
        measuredTokens: nextUnmatched.measuredTokens,
        distinctMeasuredTokens: [nextUnmatched.measuredTokens],
      });
      continue;
    }

    if (prevUnmatched && nextConflict) {
      unmatchedMeasurementChanges.push({
        ...copyKey(nextConflict),
        kind: "became-conflicting",
        previousMeasurementStatus: prevUnmatched.measurementStatus,
        nextMeasurementStatus: "conflict",
        previousReadingCount: prevUnmatched.readingCount,
        nextReadingCount: nextConflict.measurementCount,
        addedReadingCount,
        measuredTokens: null,
        distinctMeasuredTokens: [...nextConflict.distinctMeasuredTokens],
      });
      continue;
    }

    if (prevConflict && nextConflict && addedReadingCount > 0) {
      unmatchedMeasurementChanges.push({
        ...copyKey(nextConflict),
        kind: "conflict-updated",
        previousMeasurementStatus: "conflict",
        nextMeasurementStatus: "conflict",
        previousReadingCount: prevConflict.measurementCount,
        nextReadingCount: nextConflict.measurementCount,
        addedReadingCount,
        measuredTokens: null,
        distinctMeasuredTokens: [...nextConflict.distinctMeasuredTokens],
      });
    }
  }

  unmatchedMeasurementChanges.sort(compareKeys);

  const sampleCountDelta = after.sampleCount - before.sampleCount;
  const totalAbsoluteErrorDelta =
    after.totalAbsoluteError - before.totalAbsoluteError;
  const unknownCountDelta = after.unknownCount - before.unknownCount;
  const missingMeasurementCountDelta =
    after.missingMeasurementCount - before.missingMeasurementCount;
  const unmatchedDeliveryCountDelta =
    after.unmatchedDeliveryCount - before.unmatchedDeliveryCount;
  const conflictingDeliveryCountDelta =
    after.conflictingDeliveryCount - before.conflictingDeliveryCount;
  const unmatchedMeasurementCountDelta =
    after.unmatchedMeasurementCount - before.unmatchedMeasurementCount;
  const conflictCountDelta = after.conflictCount - before.conflictCount;

  const reconciled =
    before.deliveryCount === after.deliveryCount &&
    before.measurementCount + lateMeasurements.length ===
      after.measurementCount &&
    before.sampleCount +
      sampleCountDeltaFromMeasurable +
      sampleCountDeltaFromDisputed ===
      after.sampleCount &&
    sampleCountDeltaFromMeasurable + sampleCountDeltaFromDisputed ===
      sampleCountDelta &&
    before.totalAbsoluteError +
      totalAbsoluteErrorDeltaFromMeasurable +
      totalAbsoluteErrorDeltaFromDisputed ===
      after.totalAbsoluteError &&
    totalAbsoluteErrorDeltaFromMeasurable +
      totalAbsoluteErrorDeltaFromDisputed ===
      totalAbsoluteErrorDelta &&
    before.unknownCount + unknownCountDelta === after.unknownCount &&
    before.missingMeasurementCount + missingMeasurementCountDelta ===
      after.missingMeasurementCount &&
    before.unmatchedDeliveryCount + unmatchedDeliveryCountDelta ===
      after.unmatchedDeliveryCount &&
    before.conflictingDeliveryCount + conflictingDeliveryCountDelta ===
      after.conflictingDeliveryCount &&
    before.unmatchedMeasurementCount + unmatchedMeasurementCountDelta ===
      after.unmatchedMeasurementCount &&
    before.conflictCount + conflictCountDelta === after.conflictCount &&
    after.sampleCount + after.unknownCount === after.deliveryCount &&
    after.missingMeasurementCount +
      after.unmatchedDeliveryCount +
      after.conflictingDeliveryCount ===
      after.unknownCount;

  return {
    before,
    after,
    becameMeasurable,
    becameDisputed,
    unpairedBecameConflicting,
    unmatchedBecameMissing,
    confirmedReadings,
    unmatchedMeasurementChanges,
    reconciliation: {
      deliveryCountBefore: before.deliveryCount,
      deliveryCountAfter: after.deliveryCount,
      measurementCountBefore: before.measurementCount,
      lateMeasurementCount: lateMeasurements.length,
      measurementCountAfter: after.measurementCount,
      sampleCountBefore: before.sampleCount,
      sampleCountDeltaFromMeasurable,
      sampleCountDeltaFromDisputed,
      sampleCountDelta,
      sampleCountAfter: after.sampleCount,
      totalAbsoluteErrorBefore: before.totalAbsoluteError,
      totalAbsoluteErrorDeltaFromMeasurable,
      totalAbsoluteErrorDeltaFromDisputed,
      totalAbsoluteErrorDelta,
      totalAbsoluteErrorAfter: after.totalAbsoluteError,
      meanAbsoluteErrorBefore: before.meanAbsoluteError,
      meanAbsoluteErrorAfter: after.meanAbsoluteError,
      unknownCountBefore: before.unknownCount,
      unknownCountDelta,
      unknownCountAfter: after.unknownCount,
      missingMeasurementCountBefore: before.missingMeasurementCount,
      missingMeasurementCountDelta,
      missingMeasurementCountAfter: after.missingMeasurementCount,
      unmatchedDeliveryCountBefore: before.unmatchedDeliveryCount,
      unmatchedDeliveryCountDelta,
      unmatchedDeliveryCountAfter: after.unmatchedDeliveryCount,
      conflictingDeliveryCountBefore: before.conflictingDeliveryCount,
      conflictingDeliveryCountDelta,
      conflictingDeliveryCountAfter: after.conflictingDeliveryCount,
      unmatchedMeasurementCountBefore: before.unmatchedMeasurementCount,
      unmatchedMeasurementCountDelta,
      unmatchedMeasurementCountAfter: after.unmatchedMeasurementCount,
      conflictCountBefore: before.conflictCount,
      conflictCountDelta,
      conflictCountAfter: after.conflictCount,
      reconciled,
    },
    syntheticNote: SYNTHETIC_NOTE,
  };
}
