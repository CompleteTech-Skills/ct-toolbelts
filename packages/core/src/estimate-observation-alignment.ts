import {
  compareItemEstimates,
  type ItemEstimateComparisonSummary,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One item context captured in a supplied snapshot. */
export type ContextSnapshotItem = {
  id: string;
  /** Exact identity of this observation, such as a snapshot or version ID. */
  observationId: string;
  context: string;
};

/** Contexts captured together from one measurement source. */
export type ContextSnapshot = {
  source: string;
  items: readonly ContextSnapshotItem[];
};

/** A supplied count associated with the same exact context observation. */
export type ItemMeasurement = {
  source: string;
  id: string;
  observationId: string;
  measuredTokens?: number | null;
};

export type ObservationAlignmentKey = {
  source: string;
  id: string;
  observationId: string;
};

export type AmbiguousObservationPair = ObservationAlignmentKey & {
  contextCount: number;
  measurementCount: number;
};

/** Alignment diagnostics and comparison of uniquely matched observations. */
export type EstimateObservationAlignment = {
  comparison: Omit<ItemEstimateComparisonSummary, "items"> & {
    items: (ItemEstimateComparisonSummary["items"][number] & {
      observationId: string;
    })[];
  };
  unmatchedContexts: ObservationAlignmentKey[];
  unmatchedMeasurements: ObservationAlignmentKey[];
  ambiguousPairs: AmbiguousObservationPair[];
  missingMeasurements: ObservationAlignmentKey[];
};

function validateKey(key: ObservationAlignmentKey): void {
  for (const field of ["source", "id", "observationId"] as const) {
    if (typeof key[field] !== "string" || key[field].trim().length === 0) {
      throw new TypeError(`Observation ${field} must be a non-empty string`);
    }
  }
}

function keyOf(key: ObservationAlignmentKey): string {
  return JSON.stringify([key.source, key.id, key.observationId]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortKeys(keys: ObservationAlignmentKey[]): ObservationAlignmentKey[] {
  return keys.sort(
    (left, right) =>
      compareText(left.source, right.source) ||
      compareText(left.id, right.id) ||
      compareText(left.observationId, right.observationId),
  );
}

/**
 * Align supplied context snapshots and measurements by source, item ID, and
 * exact observation ID before comparing. Duplicate keys are excluded from the
 * comparison, and context bodies are never included in the result.
 */
export function alignEstimateObservations(
  snapshots: readonly ContextSnapshot[],
  measurements: readonly ItemMeasurement[],
): EstimateObservationAlignment {
  if (!Array.isArray(snapshots) || !Array.isArray(measurements)) {
    throw new TypeError("Snapshots and measurements must be arrays");
  }

  const contexts = new Map<
    string,
    { key: ObservationAlignmentKey; contexts: string[] }
  >();
  for (const snapshot of snapshots) {
    if (typeof snapshot !== "object" || snapshot === null) {
      throw new TypeError("Each context snapshot must be an object");
    }
    if (typeof snapshot.source !== "string" || snapshot.source.trim() === "") {
      throw new TypeError("Snapshot source must be a non-empty string");
    }
    if (!Array.isArray(snapshot.items)) {
      throw new TypeError("Snapshot items must be an array");
    }
    for (const item of snapshot.items) {
      if (typeof item !== "object" || item === null) {
        throw new TypeError("Each snapshot item must be an object");
      }
      const key = {
        source: snapshot.source,
        id: item.id,
        observationId: item.observationId,
      };
      validateKey(key);
      if (typeof item.context !== "string") {
        throw new TypeError("Observation context must be a string");
      }
      const serialized = keyOf(key);
      const entry: { key: ObservationAlignmentKey; contexts: string[] } =
        contexts.get(serialized) ?? { key, contexts: [] };
      entry.contexts.push(item.context);
      contexts.set(serialized, entry);
    }
  }

  const countRows = new Map<
    string,
    { key: ObservationAlignmentKey; values: (number | null | undefined)[] }
  >();
  for (const measurement of measurements) {
    if (typeof measurement !== "object" || measurement === null) {
      throw new TypeError("Each measurement must be an object");
    }
    const key = {
      source: measurement.source,
      id: measurement.id,
      observationId: measurement.observationId,
    };
    validateKey(key);
    if (
      measurement.measuredTokens !== null &&
      measurement.measuredTokens !== undefined &&
      (typeof measurement.measuredTokens !== "number" ||
        !Number.isSafeInteger(measurement.measuredTokens) ||
        measurement.measuredTokens < 0)
    ) {
      throw new RangeError(
        "Measurement measuredTokens must be a non-negative safe integer or null/undefined",
      );
    }
    const serialized = keyOf(key);
    const entry: {
      key: ObservationAlignmentKey;
      values: (number | null | undefined)[];
    } = countRows.get(serialized) ?? { key, values: [] };
    entry.values.push(measurement.measuredTokens);
    countRows.set(serialized, entry);
  }

  const unmatchedContexts: ObservationAlignmentKey[] = [];
  const unmatchedMeasurements: ObservationAlignmentKey[] = [];
  const ambiguousPairs: AmbiguousObservationPair[] = [];
  const missingMeasurements: ObservationAlignmentKey[] = [];
  const aligned: (ItemSizeObservation & ObservationAlignmentKey)[] = [];

  for (const [serialized, entry] of contexts) {
    const counts = countRows.get(serialized);
    if (!counts) {
      unmatchedContexts.push(entry.key);
    } else if (entry.contexts.length !== 1 || counts.values.length !== 1) {
      ambiguousPairs.push({
        ...entry.key,
        contextCount: entry.contexts.length,
        measurementCount: counts.values.length,
      });
    } else {
      const measuredTokens = counts.values[0];
      if (measuredTokens === null || measuredTokens === undefined) {
        missingMeasurements.push(entry.key);
      }
      aligned.push({
        ...entry.key,
        context: entry.contexts[0],
        measuredTokens,
      });
    }
  }
  for (const [serialized, entry] of countRows) {
    if (!contexts.has(serialized)) unmatchedMeasurements.push(entry.key);
  }

  ambiguousPairs.sort((left, right) => compareText(keyOf(left), keyOf(right)));
  aligned.sort((left, right) => compareText(keyOf(left), keyOf(right)));
  const comparison = compareItemEstimates(aligned);
  return {
    comparison: {
      ...comparison,
      items: comparison.items.map((item, index) => ({
        ...item,
        observationId: aligned[index].observationId,
      })),
    },
    unmatchedContexts: sortKeys(unmatchedContexts),
    unmatchedMeasurements: sortKeys(unmatchedMeasurements),
    ambiguousPairs,
    missingMeasurements: sortKeys(missingMeasurements),
  };
}
