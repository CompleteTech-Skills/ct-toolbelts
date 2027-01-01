import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
  type MeasuredItemEstimateComparison,
} from "./item-estimate-comparison.ts";

/** Classification of how the character estimate ranks the largest item in one observation group. */
export type LargestFirstOutcome =
  | "exact-first"
  | "strict-reversal"
  | "estimated-tie"
  | "measured-tie"
  | "missing-evidence"
  | "insufficient-items";

/** Pairwise ordering counts across unordered pairs within the same observation group. */
export type PairOrderCounts = {
  totalPairs: number;
  concordantPairs: number;
  strictReversalPairs: number;
  estimatedTiePairs: number;
  measuredTiePairs: number;
  missingEvidencePairs: number;
};

/** A measured item that shares the highest estimate while measuring strictly smaller than the actual largest. */
export type DisplacingItem = {
  id: string;
  estimatedTokens: number;
  measuredTokens: number;
  /** Actual maximum measuredTokens minus this item's measuredTokens (always > 0). */
  measuredDifference: number;
};

/** Largest-first ordering report for a single supplied observation group (by source). */
export type ObservationGroupOrderReport = {
  source: string;
  itemCount: number;
  sampleCount: number;
  unknownCount: number;
  outcome: LargestFirstOutcome;
  maxEstimatedTokens: number | null;
  maxMeasuredTokens: number | null;
  estimatedFirstIds: string[];
  actualLargestIds: string[];
  displacingItems: DisplacingItem[];
  maxMeasuredDifference: number;
  pairCounts: PairOrderCounts;
};

/** Summary of estimate largest-first ordering errors across all supplied observation groups. */
export type EstimateSizeOrderErrorSummary = {
  groupCount: number;
  strictReversalGroups: number;
  estimatedTieGroups: number;
  measuredTieGroups: number;
  missingEvidenceGroups: number;
  insufficientItemGroups: number;
  exactFirstGroups: number;
  pairCounts: PairOrderCounts;
  groups: ObservationGroupOrderReport[];
};

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function emptyPairCounts(): PairOrderCounts {
  return {
    totalPairs: 0,
    concordantPairs: 0,
    strictReversalPairs: 0,
    estimatedTiePairs: 0,
    measuredTiePairs: 0,
    missingEvidencePairs: 0,
  };
}

function addPairCounts(target: PairOrderCounts, delta: PairOrderCounts): void {
  target.totalPairs += delta.totalPairs;
  target.concordantPairs += delta.concordantPairs;
  target.strictReversalPairs += delta.strictReversalPairs;
  target.estimatedTiePairs += delta.estimatedTiePairs;
  target.measuredTiePairs += delta.measuredTiePairs;
  target.missingEvidencePairs += delta.missingEvidencePairs;
}

function countPairs(items: readonly ItemEstimateComparison[]): PairOrderCounts {
  const counts = emptyPairCounts();
  const measured = items.filter(
    (item): item is MeasuredItemEstimateComparison =>
      item.status === "measured",
  );
  const chooseTwo = (count: number): number => (count * (count - 1)) / 2;
  counts.totalPairs = chooseTwo(items.length);
  const knownPairs = chooseTwo(measured.length);
  counts.missingEvidencePairs = counts.totalPairs - knownPairs;

  const measuredCounts = new Map<number, number>();
  const estimatedCounts = new Map<number, number>();
  const doubleTieCounts = new Map<string, number>();
  for (const item of measured) {
    measuredCounts.set(
      item.measuredTokens,
      (measuredCounts.get(item.measuredTokens) ?? 0) + 1,
    );
    estimatedCounts.set(
      item.estimatedTokens,
      (estimatedCounts.get(item.estimatedTokens) ?? 0) + 1,
    );
    const key = `${item.estimatedTokens}\0${item.measuredTokens}`;
    doubleTieCounts.set(key, (doubleTieCounts.get(key) ?? 0) + 1);
  }

  for (const count of measuredCounts.values()) {
    counts.measuredTiePairs += chooseTwo(count);
  }
  for (const count of estimatedCounts.values()) {
    counts.estimatedTiePairs += chooseTwo(count);
  }
  for (const count of doubleTieCounts.values()) {
    counts.estimatedTiePairs -= chooseTwo(count);
  }

  // Sorting by estimate makes every prior estimate smaller. Delay each estimate
  // group’s insertion so equal estimates are never counted as reversals.
  const measuredRanks = [...measuredCounts.keys()].sort(
    (left, right) => left - right,
  );
  const measuredRank = new Map(
    measuredRanks.map((value, index) => [value, index]),
  );
  const tree = new Array<number>(measuredRanks.length + 1).fill(0);
  const add = (index: number): void => {
    for (
      let cursor = index + 1;
      cursor < tree.length;
      cursor += cursor & -cursor
    ) {
      tree[cursor] += 1;
    }
  };
  const prefixSum = (end: number): number => {
    let sum = 0;
    for (let cursor = end; cursor > 0; cursor -= cursor & -cursor) {
      sum += tree[cursor];
    }
    return sum;
  };
  measured.sort((left, right) => left.estimatedTokens - right.estimatedTokens);
  let inserted = 0;
  for (let start = 0; start < measured.length;) {
    let end = start + 1;
    while (
      end < measured.length &&
      measured[end].estimatedTokens === measured[start].estimatedTokens
    ) {
      end += 1;
    }
    for (let index = start; index < end; index += 1) {
      const rank = measuredRank.get(measured[index].measuredTokens)!;
      counts.strictReversalPairs += inserted - prefixSum(rank + 1);
    }
    for (let index = start; index < end; index += 1) {
      add(measuredRank.get(measured[index].measuredTokens)!);
    }
    inserted += end - start;
    start = end;
  }

  counts.concordantPairs =
    knownPairs -
    counts.measuredTiePairs -
    counts.estimatedTiePairs -
    counts.strictReversalPairs;

  return counts;
}

function sortedIds(items: readonly ItemEstimateComparison[]): string[] {
  return items.map((item) => item.id).sort(compareCodeUnits);
}

function buildGroupReport(
  source: string,
  items: readonly ItemEstimateComparison[],
): ObservationGroupOrderReport {
  const measuredItems: MeasuredItemEstimateComparison[] = [];
  let unknownCount = 0;
  let maxEstimatedTokens: number | null = null;
  let maxMeasuredTokens: number | null = null;

  for (const item of items) {
    if (
      maxEstimatedTokens === null ||
      item.estimatedTokens > maxEstimatedTokens
    ) {
      maxEstimatedTokens = normalizeZero(item.estimatedTokens);
    }

    if (item.status === "unknown") {
      unknownCount += 1;
      continue;
    }

    measuredItems.push(item);
    if (maxMeasuredTokens === null || item.measuredTokens > maxMeasuredTokens) {
      maxMeasuredTokens = normalizeZero(item.measuredTokens);
    }
  }

  const estimatedFirstItems =
    maxEstimatedTokens === null
      ? []
      : items.filter((item) => item.estimatedTokens === maxEstimatedTokens);
  const actualLargestItems =
    maxMeasuredTokens === null
      ? []
      : measuredItems.filter(
          (item) => item.measuredTokens === maxMeasuredTokens,
        );

  const pairCounts = countPairs(items);
  const estimatedFirstIds = sortedIds(estimatedFirstItems);
  const actualLargestIds = sortedIds(actualLargestItems);

  if (unknownCount > 0) {
    return {
      source,
      itemCount: items.length,
      sampleCount: measuredItems.length,
      unknownCount,
      outcome: "missing-evidence",
      maxEstimatedTokens,
      maxMeasuredTokens,
      estimatedFirstIds,
      actualLargestIds,
      displacingItems: [],
      maxMeasuredDifference: 0,
      pairCounts,
    };
  }

  if (measuredItems.length < 2 || maxMeasuredTokens === null) {
    return {
      source,
      itemCount: items.length,
      sampleCount: measuredItems.length,
      unknownCount,
      outcome: "insufficient-items",
      maxEstimatedTokens,
      maxMeasuredTokens,
      estimatedFirstIds,
      actualLargestIds,
      displacingItems: [],
      maxMeasuredDifference: 0,
      pairCounts,
    };
  }

  const measuredFirstItems = estimatedFirstItems.filter(
    (item): item is MeasuredItemEstimateComparison =>
      item.status === "measured",
  );
  const displacingItems: DisplacingItem[] = measuredFirstItems
    .filter((item) => item.measuredTokens < maxMeasuredTokens)
    .map((item) => ({
      id: item.id,
      estimatedTokens: normalizeZero(item.estimatedTokens),
      measuredTokens: normalizeZero(item.measuredTokens),
      measuredDifference: normalizeZero(
        maxMeasuredTokens - item.measuredTokens,
      ),
    }))
    .sort((left, right) => {
      if (left.measuredDifference !== right.measuredDifference) {
        return right.measuredDifference - left.measuredDifference;
      }
      if (left.estimatedTokens !== right.estimatedTokens) {
        return right.estimatedTokens - left.estimatedTokens;
      }
      return compareCodeUnits(left.id, right.id);
    });

  const hasActualLargestInEstimatedFirst = measuredFirstItems.some(
    (item) => item.measuredTokens === maxMeasuredTokens,
  );

  let outcome: LargestFirstOutcome;
  if (displacingItems.length > 0) {
    outcome = hasActualLargestInEstimatedFirst
      ? "estimated-tie"
      : "strict-reversal";
  } else if (actualLargestItems.length > 1) {
    outcome = "measured-tie";
  } else {
    outcome = "exact-first";
  }

  return {
    source,
    itemCount: items.length,
    sampleCount: measuredItems.length,
    unknownCount,
    outcome,
    maxEstimatedTokens,
    maxMeasuredTokens,
    estimatedFirstIds,
    actualLargestIds,
    displacingItems,
    maxMeasuredDifference:
      displacingItems.length === 0 ? 0 : displacingItems[0].measuredDifference,
    pairCounts,
  };
}

/**
 * Measure when compareItemEstimates would place the wrong item first in a
 * largest-first list. Pairs are compared only within the same supplied source
 * group, groups are returned in deterministic code-unit order, and context text
 * is never copied into the report.
 */
export function measureEstimateSizeOrderErrors(
  observations: readonly ItemSizeObservation[],
): EstimateSizeOrderErrorSummary {
  const comparison = compareItemEstimates(observations);
  const grouped = new Map<string, ItemEstimateComparison[]>();

  for (const item of comparison.items) {
    let list = grouped.get(item.source);
    if (!list) {
      list = [];
      grouped.set(item.source, list);
    }
    list.push(item);
  }

  const groups = [...grouped.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([source, items]) => buildGroupReport(source, items));

  const pairCounts = emptyPairCounts();
  let strictReversalGroups = 0;
  let estimatedTieGroups = 0;
  let measuredTieGroups = 0;
  let missingEvidenceGroups = 0;
  let insufficientItemGroups = 0;
  let exactFirstGroups = 0;

  for (const group of groups) {
    addPairCounts(pairCounts, group.pairCounts);
    switch (group.outcome) {
      case "strict-reversal":
        strictReversalGroups += 1;
        break;
      case "estimated-tie":
        estimatedTieGroups += 1;
        break;
      case "measured-tie":
        measuredTieGroups += 1;
        break;
      case "missing-evidence":
        missingEvidenceGroups += 1;
        break;
      case "insufficient-items":
        insufficientItemGroups += 1;
        break;
      case "exact-first":
        exactFirstGroups += 1;
        break;
    }
  }

  return {
    groupCount: groups.length,
    strictReversalGroups,
    estimatedTieGroups,
    measuredTieGroups,
    missingEvidenceGroups,
    insufficientItemGroups,
    exactFirstGroups,
    pairCounts,
    groups,
  };
}
