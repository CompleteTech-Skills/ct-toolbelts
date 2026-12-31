import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One explicitly grouped load of item observations from a single measurement source. */
export type EstimateBatch = {
  /** Caller-supplied identifier for this batch/load. */
  batchId: string;
  /** Item observations belonging to this batch. */
  observations: readonly ItemSizeObservation[];
};

/** Largest underestimate (most negative estimated - measured total) for a batch size. */
export type LargestUnderestimate = {
  batchId: string;
  /** Magnitude of the underestimate (measuredTokens - estimatedTokens > 0). */
  shortfallTokens: number;
  /** Signed error (estimatedTokens - measuredTokens < 0). */
  signedError: number;
  estimatedTokens: number;
  measuredTokens: number;
};

/** Aggregated reliability metrics for one distinct batch size. */
export type BatchSizeErrorSummary = {
  batchSize: number;
  completeBatchCount: number;
  incompleteBatchCount: number;
  /** Mean of |estimatedTokens - measuredTokens| across complete batches, or null if none. */
  meanAbsoluteError: number | null;
  /** Most negative (estimatedTokens - measuredTokens) among complete batches, or null if no underestimate. */
  largestUnderestimate: LargestUnderestimate | null;
};

/** Summary for a batch that contains one or more missing measurements. */
export type IncompleteEstimateBatch = {
  batchId: string;
  source: string;
  batchSize: number;
  measuredCount: number;
  missingCount: number;
  estimatedTokens: number;
  measuredTokens: null;
  signedError: null;
  absoluteError: null;
};

/** Comparison of summed per-item estimates across distinct batch sizes without context text. */
export type EstimateErrorByBatchSizeReport = {
  totalBatchCount: number;
  completeBatchCount: number;
  incompleteBatchCount: number;
  byBatchSize: BatchSizeErrorSummary[];
  incompleteBatches: IncompleteEstimateBatch[];
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * Measure whether summing individually rounded item estimates becomes less
 * reliable as batch size grows. Reuses compareItemEstimates for per-item
 * rounding and validation, enforces one measurement source per batch, keeps
 * incomplete batches separate with missing counts, and omits context text.
 *
 * Real results should only be recorded from genuine supplied measurements.
 */
export function reportEstimateErrorByBatchSize(
  batches: readonly EstimateBatch[],
): EstimateErrorByBatchSizeReport {
  if (!Array.isArray(batches)) {
    throw new TypeError("Batches must be an array");
  }

  const seenBatchIds = new Set<string>();
  const incompleteBatches: IncompleteEstimateBatch[] = [];
  const sizeGroups = new Map<
    number,
    {
      completeBatchCount: number;
      incompleteBatchCount: number;
      totalAbsoluteError: number;
      largestUnderestimate: LargestUnderestimate | null;
    }
  >();

  let completeBatchCount = 0;

  for (const batch of batches) {
    if (typeof batch !== "object" || batch === null) {
      throw new TypeError("Each batch must be an object");
    }

    const { batchId, observations } = batch;
    if (typeof batchId !== "string" || batchId.trim().length === 0) {
      throw new TypeError("Batch batchId must be a non-empty string");
    }
    if (seenBatchIds.has(batchId)) {
      throw new TypeError("Batch identifiers must be unique");
    }
    seenBatchIds.add(batchId);

    const comparison = compareItemEstimates(observations);

    let batchSource: string | null = null;
    let estimatedTokens = 0;
    let measuredTokens = 0;

    for (const item of comparison.items) {
      if (batchSource === null) {
        batchSource = item.source;
      } else if (item.source !== batchSource) {
        throw new TypeError(
          "Each batch must contain observations from a single measurement source",
        );
      }

      estimatedTokens += item.estimatedTokens;
      if (item.status === "measured") {
        measuredTokens += item.measuredTokens;
      }
    }

    const batchSize = comparison.items.length;
    estimatedTokens = normalizeZero(estimatedTokens);

    let group = sizeGroups.get(batchSize);
    if (!group) {
      group = {
        completeBatchCount: 0,
        incompleteBatchCount: 0,
        totalAbsoluteError: 0,
        largestUnderestimate: null,
      };
      sizeGroups.set(batchSize, group);
    }

    if (comparison.unknownCount > 0) {
      group.incompleteBatchCount += 1;
      incompleteBatches.push({
        batchId,
        source: batchSource!,
        batchSize,
        measuredCount: comparison.sampleCount,
        missingCount: comparison.unknownCount,
        estimatedTokens,
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      });
      continue;
    }

    const normalizedMeasured = normalizeZero(measuredTokens);
    const signedError = normalizeZero(estimatedTokens - normalizedMeasured);
    const absoluteError = Math.abs(signedError);

    completeBatchCount += 1;
    group.completeBatchCount += 1;
    group.totalAbsoluteError += absoluteError;

    if (signedError < 0) {
      const current = group.largestUnderestimate;
      if (
        current === null ||
        signedError < current.signedError ||
        (signedError === current.signedError &&
          compareStrings(batchId, current.batchId) < 0)
      ) {
        group.largestUnderestimate = {
          batchId,
          shortfallTokens: Math.abs(signedError),
          signedError,
          estimatedTokens,
          measuredTokens: normalizedMeasured,
        };
      }
    }
  }

  const byBatchSize: BatchSizeErrorSummary[] = [...sizeGroups.entries()]
    .sort(([left], [right]) => left - right)
    .map(([batchSize, group]) => ({
      batchSize,
      completeBatchCount: group.completeBatchCount,
      incompleteBatchCount: group.incompleteBatchCount,
      meanAbsoluteError:
        group.completeBatchCount === 0
          ? null
          : normalizeZero(group.totalAbsoluteError / group.completeBatchCount),
      largestUnderestimate: group.largestUnderestimate,
    }));

  incompleteBatches.sort(
    (left, right) =>
      left.batchSize - right.batchSize ||
      compareStrings(left.batchId, right.batchId),
  );

  return {
    totalBatchCount: batches.length,
    completeBatchCount,
    incompleteBatchCount: incompleteBatches.length,
    byBatchSize,
    incompleteBatches,
  };
}
