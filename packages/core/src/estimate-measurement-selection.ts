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

function distribution(values: number[]): EstimateSelectionDistribution {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianEstimatedTokens =
    sorted.length === 0
      ? null
      : sorted.length % 2 === 1
        ? sorted[middle]!
        : (sorted[middle - 1]! + sorted[middle]!) / 2;
  return {
    itemCount: sorted.length,
    estimatedTokens: sorted.reduce((sum, value) => sum + value, 0),
    medianEstimatedTokens,
    maximumEstimatedTokens: sorted.length === 0 ? null : sorted.at(-1)!,
  };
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
    const measured = items
      .filter((item) => item.status === "measured")
      .map((item) => item.estimatedTokens);
    const unmeasured = items
      .filter((item) => item.status === "unknown")
      .map((item) => item.estimatedTokens);
    const measuredDistribution = distribution(measured);
    const unmeasuredDistribution = distribution(unmeasured);
    const totalEstimatedTokens =
      measuredDistribution.estimatedTokens +
      unmeasuredDistribution.estimatedTokens;
    const boundaries = [0, ...edges];
    const bands = boundaries.map((lowerInclusive, index) => {
      const upperExclusive = edges[index] ?? null;
      const inBand = (value: number): boolean =>
        value >= lowerInclusive &&
        (upperExclusive === null || value < upperExclusive);
      const measuredCount = measured.filter(inBand).length;
      return {
        lowerInclusive,
        upperExclusive,
        measuredCount,
        unmeasuredCount: unmeasured.filter(inBand).length,
        hasMeasuredExample: measuredCount > 0,
      };
    });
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
