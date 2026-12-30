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
  const measured = comparison.items.filter(
    (item) => item.status === "measured",
  );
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

  for (let leftIndex = 0; leftIndex < measured.length; leftIndex += 1) {
    const left = measured[leftIndex];
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < measured.length;
      rightIndex += 1
    ) {
      const right = measured[rightIndex];
      const estimateOrder = Math.sign(
        left.estimatedTokens - right.estimatedTokens,
      );
      const measuredOrder = Math.sign(
        left.measuredTokens - right.measuredTokens,
      );

      if (estimateOrder === 0) pairCounts.estimateTies += 1;
      if (measuredOrder === 0) pairCounts.measuredTies += 1;
      if (estimateOrder !== 0 && measuredOrder !== 0) {
        if (estimateOrder === measuredOrder) pairCounts.correctlyOrdered += 1;
        else pairCounts.reversed += 1;
      }
    }
  }

  const estimatedMaximum = measured.reduce(
    (maximum, item) => Math.max(maximum, item.estimatedTokens),
    -Infinity,
  );
  const measuredMaximum = measured.reduce(
    (maximum, item) => Math.max(maximum, item.measuredTokens),
    -Infinity,
  );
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
