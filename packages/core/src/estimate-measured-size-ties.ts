import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type MeasuredSizeTieObservation = ItemSizeObservation;

export type LargestMeasuredSizeDifference = {
  difference: number;
  leftItemId: string;
  rightItemId: string;
  /** Zero-based positions in the supplied observation array. */
  leftObservationIndex: number;
  rightObservationIndex: number;
};

export type MeasuredSizeTieGroup = {
  source: string;
  estimatedTokens: number;
  observationCount: number;
  distinctItemCount: number;
  equalMeasuredPairCount: number;
  unequalMeasuredPairCount: number;
  unresolvedPairCount: number;
  largestMeasuredDifference: LargestMeasuredSizeDifference | null;
};

type ComparedObservation = {
  itemId: string;
  observationIndex: number;
  measuredTokens: number | null;
};

type Group = {
  source: string;
  estimatedTokens: number;
  observations: ComparedObservation[];
  itemIds: Set<string>;
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Count how often equal per-item estimates hide different measured sizes.
 * Groups are source-local and keyed by estimate. Every observation is retained;
 * each unordered observation pair with different item IDs is counted once.
 * Pairs involving an absent reading are unresolved. Context text is omitted.
 */
export function estimateMeasuredSizeTies(
  observations: readonly MeasuredSizeTieObservation[],
): MeasuredSizeTieGroup[] {
  const comparisons = compareItemEstimates(observations);
  const groups = new Map<string, Group>();

  comparisons.items.forEach((comparison, observationIndex) => {
    const key = JSON.stringify([comparison.source, comparison.estimatedTokens]);
    let group = groups.get(key);
    if (!group) {
      group = {
        source: comparison.source,
        estimatedTokens: comparison.estimatedTokens,
        observations: [],
        itemIds: new Set(),
      };
      groups.set(key, group);
    }
    group.itemIds.add(comparison.id);
    group.observations.push({
      itemId: comparison.id,
      observationIndex,
      measuredTokens:
        comparison.status === "measured" ? comparison.measuredTokens : null,
    });
  });

  return [...groups.values()]
    .sort(
      (left, right) =>
        compareText(left.source, right.source) ||
        left.estimatedTokens - right.estimatedTokens,
    )
    .map((group) => {
      let equalMeasuredPairCount = 0;
      let unequalMeasuredPairCount = 0;
      let unresolvedPairCount = 0;
      let largestMeasuredDifference: LargestMeasuredSizeDifference | null =
        null;

      for (
        let leftIndex = 0;
        leftIndex < group.observations.length;
        leftIndex += 1
      ) {
        const left = group.observations[leftIndex];
        for (
          let rightIndex = leftIndex + 1;
          rightIndex < group.observations.length;
          rightIndex += 1
        ) {
          const right = group.observations[rightIndex];
          if (left.itemId === right.itemId) continue;
          if (left.measuredTokens === null || right.measuredTokens === null) {
            unresolvedPairCount += 1;
            continue;
          }

          const difference = Math.abs(
            left.measuredTokens - right.measuredTokens,
          );
          if (difference === 0) equalMeasuredPairCount += 1;
          else unequalMeasuredPairCount += 1;

          const candidate: LargestMeasuredSizeDifference = {
            difference,
            leftItemId: left.itemId,
            rightItemId: right.itemId,
            leftObservationIndex: left.observationIndex,
            rightObservationIndex: right.observationIndex,
          };
          if (
            largestMeasuredDifference === null ||
            difference > largestMeasuredDifference.difference
          ) {
            largestMeasuredDifference = candidate;
          }
        }
      }

      return {
        source: group.source,
        estimatedTokens: group.estimatedTokens,
        observationCount: group.observations.length,
        distinctItemCount: group.itemIds.size,
        equalMeasuredPairCount,
        unequalMeasuredPairCount,
        unresolvedPairCount,
        largestMeasuredDifference,
      };
    });
}
