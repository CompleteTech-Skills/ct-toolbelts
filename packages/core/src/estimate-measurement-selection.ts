import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type EstimateSelectionDistribution = {
  itemCount: number;
  estimatedTokens: number;
  medianEstimatedTokens: number | null;
  maximumEstimatedTokens: number | null;
};

export type EstimateSelectionBand = {
  lowerInclusive: number;
  upperExclusive: number | null;
  measuredCount: number;
  unmeasuredCount: number;
  hasMeasuredExample: boolean;
};

export type SourceEstimateSelection = {
  source: string;
  measured: EstimateSelectionDistribution;
  unmeasured: EstimateSelectionDistribution;
  estimatedTokenMeasurementShare: number | null;
  bands: EstimateSelectionBand[];
};

export type ItemEstimateSelectionReport = {
  bySource: SourceEstimateSelection[];
};

function distributionFromSorted(
  sorted: readonly number[],
): EstimateSelectionDistribution {
  const middle = Math.floor(sorted.length / 2);
  const medianEstimatedTokens =
    sorted.length === 0
      ? null
      : sorted.length % 2 === 1
        ? sorted[middle]!
        : (sorted[middle - 1]! + sorted[middle]!) / 2;
  let estimatedTokens = 0;
  for (const value of sorted) {
    estimatedTokens += value;
  }
  return {
    itemCount: sorted.length,
    estimatedTokens,
    medianEstimatedTokens,
    maximumEstimatedTokens: sorted.length === 0 ? null : sorted.at(-1)!,
  };
}

function advanceToBandStart(
  sorted: readonly number[],
  startIndex: number,
  lowerInclusive: number,
): number {
  let index = startIndex;
  while (index < sorted.length && sorted[index]! < lowerInclusive) {
    index += 1;
  }
  return index;
}

function advancePastBand(
  sorted: readonly number[],
  startIndex: number,
  upperExclusive: number | null,
): number {
  let index = startIndex;
  while (
    index < sorted.length &&
    (upperExclusive === null || sorted[index]! < upperExclusive)
  ) {
    index += 1;
  }
  return index;
}

function countSortedBands(
  sortedMeasured: readonly number[],
  sortedUnmeasured: readonly number[],
  edges: readonly number[],
): EstimateSelectionBand[] {
  const bands: EstimateSelectionBand[] = [];
  let measuredIndex = 0;
  let unmeasuredIndex = 0;

  for (let index = 0; index <= edges.length; index += 1) {
    const lowerInclusive = index === 0 ? 0 : edges[index - 1]!;
    const upperExclusive = index < edges.length ? edges[index]! : null;

    measuredIndex = advanceToBandStart(
      sortedMeasured,
      measuredIndex,
      lowerInclusive,
    );
    const measuredEnd = advancePastBand(
      sortedMeasured,
      measuredIndex,
      upperExclusive,
    );
    const measuredCount = measuredEnd - measuredIndex;
    measuredIndex = measuredEnd;

    unmeasuredIndex = advanceToBandStart(
      sortedUnmeasured,
      unmeasuredIndex,
      lowerInclusive,
    );
    const unmeasuredEnd = advancePastBand(
      sortedUnmeasured,
      unmeasuredIndex,
      upperExclusive,
    );
    const unmeasuredCount = unmeasuredEnd - unmeasuredIndex;
    unmeasuredIndex = unmeasuredEnd;

    bands.push({
      lowerInclusive,
      upperExclusive,
      measuredCount,
      unmeasuredCount,
      hasMeasuredExample: measuredCount > 0,
    });
  }

  return bands;
}

function validateBandEdges(edges: readonly number[]): number[] {
  if (!Array.isArray(edges)) {
    throw new TypeError("Band edges must be an array");
  }
  const result: number[] = [];
  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index];
    if (!Number.isSafeInteger(edge) || edge < 0) {
      throw new RangeError("Band edges must be non-negative safe integers");
    }
    if (index > 0 && edge <= result[index - 1]!) {
      throw new RangeError("Band edges must be strictly increasing");
    }
    result.push(edge);
  }
  return result;
}

/** Compare estimated size selection within each source without returning text. */
export function compareItemEstimateSelection(
  observations: readonly ItemSizeObservation[],
  bandEdges: readonly number[],
): ItemEstimateSelectionReport {
  const edges = validateBandEdges(bandEdges);
  const comparison = compareItemEstimates(observations);
  const sourceItems = new Map<string, typeof comparison.items>();
  for (const item of comparison.items) {
    const items = sourceItems.get(item.source) ?? [];
    items.push(item);
    sourceItems.set(item.source, items);
  }

  const bySource = [...sourceItems.keys()].sort().map((source) => {
    const items = sourceItems.get(source)!;
    const measured: number[] = [];
    const unmeasured: number[] = [];
    for (const item of items) {
      if (item.status === "measured") {
        measured.push(item.estimatedTokens);
      } else {
        unmeasured.push(item.estimatedTokens);
      }
    }
    measured.sort((a, b) => a - b);
    unmeasured.sort((a, b) => a - b);

    const measuredDistribution = distributionFromSorted(measured);
    const unmeasuredDistribution = distributionFromSorted(unmeasured);
    const totalEstimatedTokens =
      measuredDistribution.estimatedTokens +
      unmeasuredDistribution.estimatedTokens;
    const bands = countSortedBands(measured, unmeasured, edges);

    return {
      source,
      measured: measuredDistribution,
      unmeasured: unmeasuredDistribution,
      estimatedTokenMeasurementShare:
        totalEstimatedTokens === 0
          ? null
          : measuredDistribution.estimatedTokens / totalEstimatedTokens,
      bands,
    };
  });
  return { bySource };
}
