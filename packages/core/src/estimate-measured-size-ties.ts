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

type MeasuredObservation = {
  itemId: string;
  observationIndex: number;
  measuredTokens: number;
};

type ItemStats = {
  total: number;
  measured: number;
  unknown: number;
  byValue: Map<number, number>;
};

type Group = {
  key: string;
  source: string;
  estimatedTokens: number;
  observationCount: number;
  measuredCount: number;
  unknownCount: number;
  equalMeasuredPairCount: number;
  unequalMeasuredPairCount: number;
  unresolvedPairCount: number;
  itemStats: Map<string, ItemStats>;
  valueCounts: Map<number, number>;
  minFirst: MeasuredObservation | null;
  minSecond: MeasuredObservation | null;
  maxFirst: MeasuredObservation | null;
  maxSecond: MeasuredObservation | null;
};

type SingleOwnerExtremeState = {
  group: Group;
  extremeItemId: string;
  minFirst: MeasuredObservation;
  maxFirst: MeasuredObservation;
  minNonExtreme: MeasuredObservation | null;
  maxNonExtreme: MeasuredObservation | null;
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function makeDifference(
  first: MeasuredObservation,
  second: MeasuredObservation,
): LargestMeasuredSizeDifference {
  const left =
    first.observationIndex <= second.observationIndex ? first : second;
  const right = left === first ? second : first;
  return {
    difference: Math.abs(left.measuredTokens - right.measuredTokens),
    leftItemId: left.itemId,
    rightItemId: right.itemId,
    leftObservationIndex: left.observationIndex,
    rightObservationIndex: right.observationIndex,
  };
}

function isBetterDifference(
  candidate: LargestMeasuredSizeDifference,
  current: LargestMeasuredSizeDifference | null,
): boolean {
  if (current === null) return true;
  if (candidate.difference !== current.difference) {
    return candidate.difference > current.difference;
  }
  if (candidate.leftObservationIndex !== current.leftObservationIndex) {
    return candidate.leftObservationIndex < current.leftObservationIndex;
  }
  return candidate.rightObservationIndex < current.rightObservationIndex;
}

function considerExtremePair(
  current: LargestMeasuredSizeDifference | null,
  first: MeasuredObservation | null,
  second: MeasuredObservation | null,
): LargestMeasuredSizeDifference | null {
  if (first === null || second === null || first.itemId === second.itemId) {
    return current;
  }
  const candidate = makeDifference(first, second);
  return isBetterDifference(candidate, current) ? candidate : current;
}

function findDirectLargestDifference(
  group: Group,
): LargestMeasuredSizeDifference | null {
  let best: LargestMeasuredSizeDifference | null = null;
  best = considerExtremePair(best, group.minFirst, group.maxFirst);
  best = considerExtremePair(best, group.minFirst, group.maxSecond);
  best = considerExtremePair(best, group.minSecond, group.maxFirst);
  best = considerExtremePair(best, group.minSecond, group.maxSecond);
  return best;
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
        key,
        source: comparison.source,
        estimatedTokens: comparison.estimatedTokens,
        observationCount: 0,
        measuredCount: 0,
        unknownCount: 0,
        equalMeasuredPairCount: 0,
        unequalMeasuredPairCount: 0,
        unresolvedPairCount: 0,
        itemStats: new Map(),
        valueCounts: new Map(),
        minFirst: null,
        minSecond: null,
        maxFirst: null,
        maxSecond: null,
      };
      groups.set(key, group);
    }

    let item = group.itemStats.get(comparison.id);
    if (!item) {
      item = {
        total: 0,
        measured: 0,
        unknown: 0,
        byValue: new Map(),
      };
      group.itemStats.set(comparison.id, item);
    }

    if (comparison.status !== "measured") {
      group.unresolvedPairCount += group.observationCount - item.total;
      group.unknownCount += 1;
      item.unknown += 1;
      group.observationCount += 1;
      item.total += 1;
      return;
    }

    const value = comparison.measuredTokens;
    const sameValueTotal = group.valueCounts.get(value) ?? 0;
    const sameValueSameItem = item.byValue.get(value) ?? 0;
    const equalPairs = sameValueTotal - sameValueSameItem;
    const measuredOtherItems = group.measuredCount - item.measured;

    group.unresolvedPairCount += group.unknownCount - item.unknown;
    group.equalMeasuredPairCount += equalPairs;
    group.unequalMeasuredPairCount += measuredOtherItems - equalPairs;

    group.valueCounts.set(value, sameValueTotal + 1);
    item.byValue.set(value, sameValueSameItem + 1);
    group.measuredCount += 1;
    item.measured += 1;
    group.observationCount += 1;
    item.total += 1;

    const measuredObs: MeasuredObservation = {
      itemId: comparison.id,
      observationIndex,
      measuredTokens: value,
    };

    if (group.minFirst === null || value < group.minFirst.measuredTokens) {
      group.minFirst = measuredObs;
      group.minSecond = null;
    } else if (
      value === group.minFirst.measuredTokens &&
      group.minSecond === null &&
      comparison.id !== group.minFirst.itemId
    ) {
      group.minSecond = measuredObs;
    }

    if (group.maxFirst === null || value > group.maxFirst.measuredTokens) {
      group.maxFirst = measuredObs;
      group.maxSecond = null;
    } else if (
      value === group.maxFirst.measuredTokens &&
      group.maxSecond === null &&
      comparison.id !== group.maxFirst.itemId
    ) {
      group.maxSecond = measuredObs;
    }
  });

  const sortedGroups = [...groups.values()].sort(
    (left, right) =>
      compareText(left.source, right.source) ||
      left.estimatedTokens - right.estimatedTokens,
  );

  const largestByKey = new Map<string, LargestMeasuredSizeDifference | null>();
  const singleOwnerGroups = new Map<string, SingleOwnerExtremeState>();

  for (const group of sortedGroups) {
    const direct = findDirectLargestDifference(group);
    if (
      direct === null &&
      group.minFirst !== null &&
      group.maxFirst !== null &&
      group.minFirst.measuredTokens < group.maxFirst.measuredTokens
    ) {
      singleOwnerGroups.set(group.key, {
        group,
        extremeItemId: group.minFirst.itemId,
        minFirst: group.minFirst,
        maxFirst: group.maxFirst,
        minNonExtreme: null,
        maxNonExtreme: null,
      });
    } else {
      largestByKey.set(group.key, direct);
    }
  }

  if (singleOwnerGroups.size > 0) {
    comparisons.items.forEach((comparison, observationIndex) => {
      if (comparison.status !== "measured") return;
      const key = JSON.stringify([
        comparison.source,
        comparison.estimatedTokens,
      ]);
      const state = singleOwnerGroups.get(key);
      if (!state || comparison.id === state.extremeItemId) return;

      const value = comparison.measuredTokens;
      const obs: MeasuredObservation = {
        itemId: comparison.id,
        observationIndex,
        measuredTokens: value,
      };
      if (
        state.minNonExtreme === null ||
        value < state.minNonExtreme.measuredTokens
      ) {
        state.minNonExtreme = obs;
      }
      if (
        state.maxNonExtreme === null ||
        value > state.maxNonExtreme.measuredTokens
      ) {
        state.maxNonExtreme = obs;
      }
    });

    for (const [key, state] of singleOwnerGroups) {
      let best: LargestMeasuredSizeDifference | null = null;
      best = considerExtremePair(best, state.minFirst, state.maxNonExtreme);
      best = considerExtremePair(best, state.maxFirst, state.minNonExtreme);
      largestByKey.set(key, best);
    }
  }

  return sortedGroups.map((group) => ({
    source: group.source,
    estimatedTokens: group.estimatedTokens,
    observationCount: group.observationCount,
    distinctItemCount: group.itemStats.size,
    equalMeasuredPairCount: group.equalMeasuredPairCount,
    unequalMeasuredPairCount: group.unequalMeasuredPairCount,
    unresolvedPairCount: group.unresolvedPairCount,
    largestMeasuredDifference: largestByKey.get(group.key) ?? null,
  }));
}
