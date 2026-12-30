import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One ordered snapshot of the identified items currently in a working set. */
export type EstimateWindowSnapshot = {
  id: string;
  items: readonly ItemSizeObservation[];
};

/** Snapshot total error record for a largest overestimate or underestimate. */
export type EstimateWindowExtremum = {
  snapshotId: string;
  itemCount: number;
  totalEstimatedTokens: number;
  totalMeasuredTokens: number;
  /** totalEstimatedTokens - totalMeasuredTokens: positive overestimates, negative underestimates. */
  totalSignedError: number;
};

/** Result for a snapshot where every item in the working set has a known measured count. */
export type CompleteEstimateWindowSnapshotResult = {
  snapshotId: string;
  status: "complete";
  itemCount: number;
  totalEstimatedTokens: number;
  totalMeasuredTokens: number;
  /** totalEstimatedTokens - totalMeasuredTokens: positive overestimates, negative underestimates. */
  totalSignedError: number;
};

/** Result for a snapshot where at least one item in the working set lacks a measured count. */
export type IncompleteEstimateWindowSnapshotResult = {
  snapshotId: string;
  status: "incomplete";
  itemCount: number;
  unknownCount: number;
  totalEstimatedTokens: number;
  totalMeasuredTokens: null;
  totalSignedError: null;
};

export type EstimateWindowSnapshotResult =
  CompleteEstimateWindowSnapshotResult | IncompleteEstimateWindowSnapshotResult;

/** Summary of total estimation error across ordered working-set snapshots. */
export type EstimateWindowErrorReport = {
  /** Shared measurement source across all observed items, or null if no items were supplied. */
  source: string | null;
  snapshotCount: number;
  completeCount: number;
  incompleteCount: number;
  snapshots: EstimateWindowSnapshotResult[];
  /** Largest positive totalSignedError across complete snapshots (first on tie), or null if none. */
  maxOverestimate: EstimateWindowExtremum | null;
  /** Most negative totalSignedError across complete snapshots (first on tie), or null if none. */
  maxUnderestimate: EstimateWindowExtremum | null;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Evaluate how total estimation error evolves across ordered working-set snapshots
 * from a single supplied measurement source. Reuses compareItemEstimates and never
 * returns context text.
 */
export function measureEstimateWindowError(
  snapshots: readonly EstimateWindowSnapshot[],
): EstimateWindowErrorReport {
  if (!Array.isArray(snapshots)) {
    throw new TypeError("Snapshots must be an array");
  }

  let source: string | null = null;
  let completeCount = 0;
  let incompleteCount = 0;
  let maxOverestimate: EstimateWindowExtremum | null = null;
  let maxUnderestimate: EstimateWindowExtremum | null = null;
  const seenSnapshotIds = new Set<string>();
  const results: EstimateWindowSnapshotResult[] = [];

  for (const snapshot of snapshots) {
    if (typeof snapshot !== "object" || snapshot === null) {
      throw new TypeError("Each snapshot must be an object");
    }

    const { id: snapshotId, items } = snapshot;

    if (typeof snapshotId !== "string" || snapshotId.trim().length === 0) {
      throw new TypeError("Snapshot id must be a non-empty string");
    }
    if (seenSnapshotIds.has(snapshotId)) {
      throw new RangeError("Duplicate snapshot id");
    }
    seenSnapshotIds.add(snapshotId);

    if (!Array.isArray(items)) {
      throw new TypeError("Snapshot items must be an array");
    }

    const compared = compareItemEstimates(items);
    const activeItems = new Map<string, ItemEstimateComparison>();

    for (const item of compared.items) {
      if (source === null) {
        source = item.source;
      } else if (item.source !== source) {
        throw new RangeError(
          "All observations must come from a single measurement source",
        );
      }

      // Repeated observations of the same item id replace prior sizes.
      activeItems.set(item.id, item);
    }

    let totalEstimatedTokens = 0;
    let totalMeasuredTokens = 0;
    let unknownCount = 0;

    for (const item of activeItems.values()) {
      totalEstimatedTokens += item.estimatedTokens;
      if (item.status === "unknown") {
        unknownCount += 1;
      } else {
        totalMeasuredTokens += item.measuredTokens;
      }
    }

    const normalizedEstimated = normalizeZero(totalEstimatedTokens);
    const itemCount = activeItems.size;

    if (unknownCount > 0) {
      incompleteCount += 1;
      results.push({
        snapshotId,
        status: "incomplete",
        itemCount,
        unknownCount,
        totalEstimatedTokens: normalizedEstimated,
        totalMeasuredTokens: null,
        totalSignedError: null,
      });
      continue;
    }

    const normalizedMeasured = normalizeZero(totalMeasuredTokens);
    const totalSignedError = normalizeZero(
      normalizedEstimated - normalizedMeasured,
    );

    completeCount += 1;
    results.push({
      snapshotId,
      status: "complete",
      itemCount,
      totalEstimatedTokens: normalizedEstimated,
      totalMeasuredTokens: normalizedMeasured,
      totalSignedError,
    });

    if (
      totalSignedError > 0 &&
      (maxOverestimate === null ||
        totalSignedError > maxOverestimate.totalSignedError)
    ) {
      maxOverestimate = {
        snapshotId,
        itemCount,
        totalEstimatedTokens: normalizedEstimated,
        totalMeasuredTokens: normalizedMeasured,
        totalSignedError,
      };
    }

    if (
      totalSignedError < 0 &&
      (maxUnderestimate === null ||
        totalSignedError < maxUnderestimate.totalSignedError)
    ) {
      maxUnderestimate = {
        snapshotId,
        itemCount,
        totalEstimatedTokens: normalizedEstimated,
        totalMeasuredTokens: normalizedMeasured,
        totalSignedError,
      };
    }
  }

  return {
    source,
    snapshotCount: results.length,
    completeCount,
    incompleteCount,
    snapshots: results,
    maxOverestimate,
    maxUnderestimate,
  };
}
