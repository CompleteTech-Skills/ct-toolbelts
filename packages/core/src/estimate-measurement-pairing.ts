import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Exact composite identity used to pair a delivered item with a measurement reading. */
export type PairingKey = {
  source: string;
  id: string;
  revision: string;
  observationId: string;
};

/** One delivered context observation from a delivery log. */
export type DeliveryObservation = PairingKey & {
  context: string;
};

/** One measurement reading from a separate measurement feed. */
export type MeasurementReading = PairingKey & {
  /** Measured token count (including 0), or null/undefined when missing. */
  measuredTokens?: number | null;
};

/** Pairing status for a delivery entry in the returned summary. */
export type PairingItemStatus =
  "paired" | "missing-measurement" | "unmatched-delivery" | "conflict";

/** Reason a composite pairing key was excluded from unambiguous pairing. */
export type PairingConflictReason =
  "conflicting-measurements" | "conflicting-deliveries" | "duplicate-delivery";

/** Unambiguously paired delivery compared with its measured token count. */
export type PairedItemEstimate = PairingKey & {
  status: "paired";
  estimatedTokens: number;
  measuredTokens: number;
  /** estimate minus measured: positive overestimates, negative underestimates. */
  signedError: number;
  absoluteError: number;
};

/** Delivery whose measurement reading was missing (null/undefined) or absent. */
export type UnpairedDeliveryEstimate = PairingKey & {
  status: "missing-measurement" | "unmatched-delivery";
  estimatedTokens: number;
  measuredTokens: null;
  signedError: null;
  absoluteError: null;
};

/** Delivery excluded from pairing due to conflicting or duplicate records. */
export type ConflictingDeliveryEstimate = PairingKey & {
  status: "conflict";
  conflictReason: PairingConflictReason;
  estimatedTokens: number;
  measuredTokens: null;
  signedError: null;
  absoluteError: null;
};

export type PairedEstimateItem =
  PairedItemEstimate | UnpairedDeliveryEstimate | ConflictingDeliveryEstimate;

/** Measurement reading whose key did not appear in the delivery log (without conflicts). */
export type UnmatchedMeasurementReading = PairingKey & {
  /** Number of identical measurement entries received for this key. */
  readingCount: number;
  measurementStatus: "measured" | "missing";
  measuredTokens: number | null;
};

/** Record describing a key excluded because of conflicting readings or ambiguous deliveries. */
export type ConflictingReadingRecord = PairingKey & {
  reason: PairingConflictReason;
  hasDelivery: boolean;
  deliveryCount: number;
  measurementCount: number;
  /** Distinct normalized measured token counts seen (null represents missing), sorted with null last. */
  distinctMeasuredTokens: Array<number | null>;
};

/** Summary returned by pairEstimateMeasurements without any supplied context text. */
export type EstimateMeasurementPairingSummary = {
  /** One result per delivery entry, preserving original delivery order. */
  items: PairedEstimateItem[];
  /** Measurement entries whose key did not appear in deliveries (without conflicts). */
  unmatchedMeasurements: UnmatchedMeasurementReading[];
  /** Keys with conflicting measurement readings or ambiguous/conflicting deliveries. */
  conflicts: ConflictingReadingRecord[];
  /** Total delivery entries received. */
  deliveryCount: number;
  /** Total measurement entries received. */
  measurementCount: number;
  /** Unambiguously paired deliveries with a known measured token count (including 0). */
  sampleCount: number;
  /** Total deliveries passed to compareItemEstimates without a known measurement. */
  unknownCount: number;
  /** Deliveries matching a measurement entry whose measuredTokens was null/undefined. */
  missingMeasurementCount: number;
  /** Deliveries with no matching measurement entry. */
  unmatchedDeliveryCount: number;
  /** Deliveries excluded from pairing due to a conflict or duplicate delivery key. */
  conflictingDeliveryCount: number;
  /** Measurement-only keys (no matching delivery, no conflict). */
  unmatchedMeasurementCount: number;
  /** Total distinct conflicting keys (delivery-side and measurement-only). */
  conflictCount: number;
  /** Aggregate absolute error across unambiguously paired items only. */
  totalAbsoluteError: number;
  /** Mean absolute error across unambiguously paired items, or null when sampleCount is 0. */
  meanAbsoluteError: number | null;
};

type DeliveryGroup = {
  key: PairingKey;
  count: number;
  firstContext: string;
  hasContextConflict: boolean;
};

type MeasurementGroup = {
  key: PairingKey;
  count: number;
  distinctValues: Set<number | null>;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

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

function assertNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function validateKey(
  entry: Record<string, unknown>,
  label: string,
): PairingKey {
  return {
    source: assertNonEmptyString(entry.source, `${label} source`),
    id: assertNonEmptyString(entry.id, `${label} id`),
    revision: assertNonEmptyString(entry.revision, `${label} revision`),
    observationId: assertNonEmptyString(
      entry.observationId,
      `${label} observationId`,
    ),
  };
}

function validateMeasuredTokens(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      "Measurement measuredTokens must be a non-negative safe integer or null/undefined",
    );
  }
  return normalizeZero(value);
}

function sortDistinctValues(values: Set<number | null>): Array<number | null> {
  return [...values].sort((left, right) => {
    if (left === null && right === null) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return left - right;
  });
}

function classifyConflictReason(
  deliveryGroup: DeliveryGroup | undefined,
  measurementGroup: MeasurementGroup | undefined,
): PairingConflictReason | null {
  if (deliveryGroup?.hasContextConflict) {
    return "conflicting-deliveries";
  }
  if (measurementGroup && measurementGroup.distinctValues.size > 1) {
    return "conflicting-measurements";
  }
  if (deliveryGroup && deliveryGroup.count > 1) {
    return "duplicate-delivery";
  }
  return null;
}

/**
 * Purely join a delivery log and a measurement feed by exact
 * (source, id, revision, observationId) before calling compareItemEstimates.
 *
 * Only unambiguous observations are paired. Delivery order is preserved,
 * unmatched and conflicting readings are reported separately, measured zero
 * remains distinct from missing data, and supplied context text is never
 * returned in results or error messages.
 */
export function pairEstimateMeasurements(
  deliveries: readonly DeliveryObservation[],
  measurements: readonly MeasurementReading[],
): EstimateMeasurementPairingSummary {
  if (!Array.isArray(deliveries)) {
    throw new TypeError("Deliveries must be an array");
  }
  if (!Array.isArray(measurements)) {
    throw new TypeError("Measurements must be an array");
  }

  const deliveryGroups = new Map<string, DeliveryGroup>();
  const validatedDeliveries: Array<{
    keyId: string;
    key: PairingKey;
    context: string;
  }> = [];

  for (const entry of deliveries) {
    if (typeof entry !== "object" || entry === null) {
      throw new TypeError("Each delivery must be an object");
    }
    const key = validateKey(entry as Record<string, unknown>, "Delivery");
    if (typeof entry.context !== "string") {
      throw new TypeError("Delivery context must be a string");
    }
    const keyId = makeKeyId(key);
    validatedDeliveries.push({ keyId, key, context: entry.context });

    const existing = deliveryGroups.get(keyId);
    if (existing) {
      existing.count += 1;
      if (existing.firstContext !== entry.context) {
        existing.hasContextConflict = true;
      }
    } else {
      deliveryGroups.set(keyId, {
        key,
        count: 1,
        firstContext: entry.context,
        hasContextConflict: false,
      });
    }
  }

  const measurementGroups = new Map<string, MeasurementGroup>();

  for (const entry of measurements) {
    if (typeof entry !== "object" || entry === null) {
      throw new TypeError("Each measurement must be an object");
    }
    const key = validateKey(entry as Record<string, unknown>, "Measurement");
    const measuredTokens = validateMeasuredTokens(entry.measuredTokens);
    const keyId = makeKeyId(key);

    const existing = measurementGroups.get(keyId);
    if (existing) {
      existing.count += 1;
      existing.distinctValues.add(measuredTokens);
    } else {
      measurementGroups.set(keyId, {
        key,
        count: 1,
        distinctValues: new Set<number | null>([measuredTokens]),
      });
    }
  }

  const conflictReasonByKey = new Map<string, PairingConflictReason>();
  const conflicts: ConflictingReadingRecord[] = [];

  const allKeyIds = new Set<string>([
    ...deliveryGroups.keys(),
    ...measurementGroups.keys(),
  ]);

  const unmatchedMeasurements: UnmatchedMeasurementReading[] = [];

  for (const keyId of allKeyIds) {
    const deliveryGroup = deliveryGroups.get(keyId);
    const measurementGroup = measurementGroups.get(keyId);
    const reason = classifyConflictReason(deliveryGroup, measurementGroup);

    if (reason !== null) {
      const key = deliveryGroup?.key ?? measurementGroup!.key;
      conflictReasonByKey.set(keyId, reason);
      conflicts.push({
        source: key.source,
        id: key.id,
        revision: key.revision,
        observationId: key.observationId,
        reason,
        hasDelivery: deliveryGroup !== undefined,
        deliveryCount: deliveryGroup?.count ?? 0,
        measurementCount: measurementGroup?.count ?? 0,
        distinctMeasuredTokens: measurementGroup
          ? sortDistinctValues(measurementGroup.distinctValues)
          : [],
      });
      continue;
    }

    if (deliveryGroup === undefined && measurementGroup !== undefined) {
      const [onlyValue] = measurementGroup.distinctValues;
      unmatchedMeasurements.push({
        source: measurementGroup.key.source,
        id: measurementGroup.key.id,
        revision: measurementGroup.key.revision,
        observationId: measurementGroup.key.observationId,
        readingCount: measurementGroup.count,
        measurementStatus: onlyValue === null ? "missing" : "measured",
        measuredTokens: onlyValue,
      });
    }
  }

  conflicts.sort(compareKeys);
  unmatchedMeasurements.sort(compareKeys);

  const joinedObservations: ItemSizeObservation[] = [];
  const itemPlans: Array<{
    key: PairingKey;
    status: PairingItemStatus;
    conflictReason?: PairingConflictReason;
  }> = [];

  let missingMeasurementCount = 0;
  let unmatchedDeliveryCount = 0;
  let conflictingDeliveryCount = 0;

  for (const delivery of validatedDeliveries) {
    const conflictReason = conflictReasonByKey.get(delivery.keyId);
    if (conflictReason !== undefined) {
      conflictingDeliveryCount += 1;
      itemPlans.push({
        key: delivery.key,
        status: "conflict",
        conflictReason,
      });
      joinedObservations.push({
        id: delivery.key.id,
        source: delivery.key.source,
        context: delivery.context,
        measuredTokens: null,
      });
      continue;
    }

    const measurementGroup = measurementGroups.get(delivery.keyId);
    if (measurementGroup === undefined) {
      unmatchedDeliveryCount += 1;
      itemPlans.push({
        key: delivery.key,
        status: "unmatched-delivery",
      });
      joinedObservations.push({
        id: delivery.key.id,
        source: delivery.key.source,
        context: delivery.context,
        measuredTokens: null,
      });
      continue;
    }

    const [onlyValue] = measurementGroup.distinctValues;
    if (onlyValue === null) {
      missingMeasurementCount += 1;
      itemPlans.push({
        key: delivery.key,
        status: "missing-measurement",
      });
      joinedObservations.push({
        id: delivery.key.id,
        source: delivery.key.source,
        context: delivery.context,
        measuredTokens: null,
      });
      continue;
    }

    itemPlans.push({
      key: delivery.key,
      status: "paired",
    });
    joinedObservations.push({
      id: delivery.key.id,
      source: delivery.key.source,
      context: delivery.context,
      measuredTokens: onlyValue,
    });
  }

  const comparison = compareItemEstimates(joinedObservations);

  const items: PairedEstimateItem[] = itemPlans.map((plan, index) => {
    const compared = comparison.items[index];
    const base: PairingKey = {
      source: plan.key.source,
      id: plan.key.id,
      revision: plan.key.revision,
      observationId: plan.key.observationId,
    };

    if (plan.status === "paired" && compared.status === "measured") {
      return {
        ...base,
        status: "paired",
        estimatedTokens: compared.estimatedTokens,
        measuredTokens: compared.measuredTokens,
        signedError: compared.signedError,
        absoluteError: compared.absoluteError,
      };
    }

    if (plan.status === "conflict") {
      return {
        ...base,
        status: "conflict",
        conflictReason: plan.conflictReason!,
        estimatedTokens: compared.estimatedTokens,
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      };
    }

    return {
      ...base,
      status:
        plan.status === "missing-measurement"
          ? "missing-measurement"
          : "unmatched-delivery",
      estimatedTokens: compared.estimatedTokens,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
    };
  });

  return {
    items,
    unmatchedMeasurements,
    conflicts,
    deliveryCount: deliveries.length,
    measurementCount: measurements.length,
    sampleCount: comparison.sampleCount,
    unknownCount: comparison.unknownCount,
    missingMeasurementCount,
    unmatchedDeliveryCount,
    conflictingDeliveryCount,
    unmatchedMeasurementCount: unmatchedMeasurements.length,
    conflictCount: conflicts.length,
    totalAbsoluteError: comparison.totalAbsoluteError,
    meanAbsoluteError: comparison.meanAbsoluteError,
  };
}
