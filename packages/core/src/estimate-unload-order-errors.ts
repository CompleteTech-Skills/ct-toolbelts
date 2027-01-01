import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Pairwise ordering and largest-item misses for supplied observations. */
export type EstimateUnloadOrderAnalysis = {
  measuredItemCount: number;
  unknownObservationCount: number;
  unknownIds: string[];
  pairCounts: {
    total: number;
    correctlyOrdered: number;
    reversed: number;
    estimateTies: number;
    measuredTies: number;
  };
  estimatedLeaderIds: string[];
  measuredLeaderIds: string[];
  missedMeasuredLeaderIds: string[];
};

/**
 * Analyze estimated versus measured item ordering without returning context text.
 * Unknown measurements do not participate in pairs or leader selection.
 */
export function analyzeEstimateUnloadOrder(
  observations: readonly ItemSizeObservation[],
): EstimateUnloadOrderAnalysis {
  const comparison = compareItemEstimates(observations);
  const measured = comparison.items
    .filter((item) => item.status === "measured")
    .sort((a, b) => a.estimatedTokens - b.estimatedTokens);
  const unknownIds = comparison.items
    .filter((item) => item.status === "unknown")
    .map((item) => item.id)
    .sort();

  const pairCounts = {
    total: (measured.length * (measured.length - 1)) / 2,
    correctlyOrdered: 0,
    reversed: 0,
    estimateTies: 0,
    measuredTies: 0,
  };

  // Rank the distinct measurements from 1 so the Fenwick tree uses O(n)
  // space and counts pairs in O(n log n) time even for sparse token counts.
  const measuredSizes = [
    ...new Set(measured.map((item) => item.measuredTokens)),
  ].sort((a, b) => a - b);
  const ranks = new Map(measuredSizes.map((size, index) => [size, index + 1]));
  const tree = new Uint32Array(ranks.size + 1);
  const frequencies = new Uint32Array(ranks.size + 1);

  function countBelow(rank: number): number {
    let count = 0;
    for (let i = rank - 1; i > 0; i -= i & -i) count += tree[i];
    return count;
  }

  function insert(rank: number): void {
    frequencies[rank] += 1;
    for (let i = rank; i < tree.length; i += i & -i) tree[i] += 1;
  }

  let start = 0;
  while (start < measured.length) {
    // Delay insertion until the whole group has been queried. The index
    // contains exactly the items before start, all with smaller estimates.
    let end = start;
    while (
      end < measured.length &&
      measured[end].estimatedTokens === measured[start].estimatedTokens
    ) {
      const rank = ranks.get(measured[end].measuredTokens)!;
      const smaller = countBelow(rank);
      pairCounts.correctlyOrdered += smaller;
      pairCounts.reversed += start - smaller - frequencies[rank];
      end += 1;
    }
    const groupSize = end - start;
    pairCounts.estimateTies += (groupSize * (groupSize - 1)) / 2;

    for (let i = start; i < end; i += 1) {
      const rank = ranks.get(measured[i].measuredTokens)!;
      // Count equal measurements even within this estimate group.
      pairCounts.measuredTies += frequencies[rank];
      insert(rank);
    }
    start = end;
  }

  const estimatedMaximum = measured.at(-1)?.estimatedTokens;
  const measuredMaximum = measuredSizes.at(-1);
  const estimatedLeaderIds = measured
    .filter((item) => item.estimatedTokens === estimatedMaximum)
    .map((item) => item.id)
    .sort();
  const measuredLeaderIds = measured
    .filter((item) => item.measuredTokens === measuredMaximum)
    .map((item) => item.id)
    .sort();
  const estimatedLeaderSet = new Set(estimatedLeaderIds);

  return {
    measuredItemCount: measured.length,
    unknownObservationCount: unknownIds.length,
    unknownIds,
    pairCounts,
    estimatedLeaderIds,
    measuredLeaderIds,
    missedMeasuredLeaderIds: measuredLeaderIds.filter(
      (id) => !estimatedLeaderSet.has(id),
    ),
  };
}
