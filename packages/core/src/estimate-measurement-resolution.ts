import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type EstimateMeasurementRange = { min: number; max: number };

/** Repeated measurements for one item inside a shared estimate band. */
export type EstimateMeasurementResolutionItem = {
  id: string;
  knownCount: number;
  unknownCount: number;
  measuredRange: EstimateMeasurementRange | null;
  /** True when repeated known measurements for this item differ. */
  measurementsDisagree: boolean;
};

/** Items from one source that share the same rounded character estimate. */
export type EstimateMeasurementResolutionGroup = {
  source: string;
  estimatedTokens: number;
  itemCount: number;
  knownCount: number;
  unknownCount: number;
  measuredRange: EstimateMeasurementRange | null;
  /** True when any known measurements in the group differ, including repeats. */
  measurementsDisagree: boolean;
  /** True only when two different items have known measurements that differ. */
  distinctItemsDisagree: boolean;
  items: EstimateMeasurementResolutionItem[];
};

export type EstimateMeasurementResolutionReport = {
  observationCount: number;
  knownCount: number;
  unknownCount: number;
  /** Groups with at least two distinct item IDs, sorted by source and estimate. */
  groups: EstimateMeasurementResolutionGroup[];
};

type ItemAccumulator = {
  id: string;
  knownCount: number;
  unknownCount: number;
  minMeasured: number | null;
  maxMeasured: number | null;
};

type GroupAccumulator = {
  source: string;
  estimatedTokens: number;
  items: Map<string, ItemAccumulator>;
  minMeasured: number | null;
  maxMeasured: number | null;
  knownCount: number;
  unknownCount: number;
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function range(
  min: number | null,
  max: number | null,
): EstimateMeasurementRange | null {
  return min === null || max === null ? null : { min, max };
}

/**
 * Find distinct items hidden in the same source and ceil(character-count / 4)
 * band. Context text is never returned, and measurement sources stay separate.
 */
export function reportEstimateMeasurementResolution(
  observations: readonly ItemSizeObservation[],
): EstimateMeasurementResolutionReport {
  const comparison = compareItemEstimates(observations);
  const groups = new Map<string, GroupAccumulator>();

  for (const item of comparison.items) {
    const key = JSON.stringify([item.source, item.estimatedTokens]);
    let group = groups.get(key);
    if (!group) {
      group = {
        source: item.source,
        estimatedTokens: item.estimatedTokens,
        items: new Map(),
        minMeasured: null,
        maxMeasured: null,
        knownCount: 0,
        unknownCount: 0,
      };
      groups.set(key, group);
    }

    let itemGroup = group.items.get(item.id);
    if (!itemGroup) {
      itemGroup = {
        id: item.id,
        knownCount: 0,
        unknownCount: 0,
        minMeasured: null,
        maxMeasured: null,
      };
      group.items.set(item.id, itemGroup);
    }

    if (item.status === "unknown") {
      itemGroup.unknownCount += 1;
      group.unknownCount += 1;
      continue;
    }

    const measured = item.measuredTokens;
    itemGroup.knownCount += 1;
    group.knownCount += 1;
    if (itemGroup.minMeasured === null || measured < itemGroup.minMeasured) {
      itemGroup.minMeasured = measured;
    }
    if (itemGroup.maxMeasured === null || measured > itemGroup.maxMeasured) {
      itemGroup.maxMeasured = measured;
    }
    if (group.minMeasured === null || measured < group.minMeasured) {
      group.minMeasured = measured;
    }
    if (group.maxMeasured === null || measured > group.maxMeasured) {
      group.maxMeasured = measured;
    }
  }

  const resultGroups = [...groups.values()]
    .filter((group) => group.items.size > 1)
    .sort(
      (left, right) =>
        compareText(left.source, right.source) ||
        left.estimatedTokens - right.estimatedTokens,
    )
    .map((group): EstimateMeasurementResolutionGroup => {
      const items = [...group.items.values()]
        .sort((left, right) => compareText(left.id, right.id))
        .map((item): EstimateMeasurementResolutionItem => ({
          id: item.id,
          knownCount: item.knownCount,
          unknownCount: item.unknownCount,
          measuredRange: range(item.minMeasured, item.maxMeasured),
          measurementsDisagree:
            item.minMeasured !== null &&
            item.maxMeasured !== null &&
            item.minMeasured !== item.maxMeasured,
        }));
      const measuredRange = range(group.minMeasured, group.maxMeasured);
      const measuredItems = [...group.items.values()].filter(
        (item) => item.minMeasured !== null,
      );
      const distinctItemsDisagree = measuredItems.some((left, leftIndex) =>
        measuredItems
          .slice(leftIndex + 1)
          .some(
            (right) =>
              left.minMeasured !== right.minMeasured ||
              left.minMeasured !== right.maxMeasured ||
              left.maxMeasured !== right.minMeasured ||
              left.maxMeasured !== right.maxMeasured,
          ),
      );

      return {
        source: group.source,
        estimatedTokens: group.estimatedTokens,
        itemCount: group.items.size,
        knownCount: group.knownCount,
        unknownCount: group.unknownCount,
        measuredRange,
        measurementsDisagree:
          measuredRange !== null && measuredRange.min !== measuredRange.max,
        distinctItemsDisagree,
        items,
      };
    });

  return {
    observationCount: comparison.items.length,
    knownCount: comparison.sampleCount,
    unknownCount: comparison.unknownCount,
    groups: resultGroups,
  };
}
