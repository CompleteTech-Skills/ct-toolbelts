import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Largest underestimate (most negative signedError) observed in a group or source. */
export type WorstUnderestimate = {
  id: string;
  source: string;
  estimatedTokens: number;
  measuredTokens: number;
  /** estimate minus measured (always negative for an underestimate). */
  signedError: number;
  /** measured minus estimate (always positive for an underestimate). */
  shortfallTokens: number;
};

/**
 * Error and coverage metrics for a single group of observations.
 * Unmeasured items (null or undefined) remain visible in `items` and are
 * counted in `unknownCount` without being scored as zero.
 */
export type UnseenGroupErrorMetrics = {
  /** Total observations in this group (measured + unknown). */
  observationCount: number;
  /** Observations with a known measured token count (including measured 0). */
  measuredCount: number;
  /** Observations with a missing measured token count (null or undefined). */
  unknownCount: number;
  /** Distinct (source, id) identities represented in this group. */
  distinctItemCount: number;
  /** Distinct (source, id) identities with at least one measured observation. */
  distinctMeasuredItemCount: number;
  /** Distinct (source, id) identities with only missing observations. */
  unknownOnlyItemCount: number;
  /** measuredCount / observationCount, or null when observationCount is 0. */
  measuredCoverage: number | null;
  /** Sum of (estimatedTokens - measuredTokens) across measured items, or null if none. */
  totalSignedError: number | null;
  /** Sum of |estimatedTokens - measuredTokens| across measured items, or null if none. */
  totalAbsoluteError: number | null;
  /** Mean of (estimatedTokens - measuredTokens) across measured items, or null if none. */
  meanSignedError: number | null;
  /** Mean of |estimatedTokens - measuredTokens| across measured items, or null if none. */
  meanAbsoluteError: number | null;
  /** Worst underestimate (most negative signedError) across measured items, or null if none. */
  worstUnderestimate: WorstUnderestimate | null;
  /** Evaluated comparison entries in input order, without context text. */
  items: ItemEstimateComparison[];
};

/** Per-source metrics within a group. */
export type SourceUnseenGroupErrorMetrics = UnseenGroupErrorMetrics & {
  source: string;
};

/** Error metrics for one classification group, overall and broken down by source. */
export type UnseenGroupSummary = UnseenGroupErrorMetrics & {
  /** Per-source breakdown sorted deterministically in code-unit order by source. */
  sources: SourceUnseenGroupErrorMetrics[];
};

/** Counts describing the first observation set used to define seen identities. */
export type FirstObservationSetSummary = {
  observationCount: number;
  measuredCount: number;
  unknownCount: number;
  /** Distinct (source, id) identities seen in the first observation set. */
  distinctItemCount: number;
};

/**
 * Comparison separating follow-up readings of previously seen items from
 * first readings of new items and repeated readings of new items.
 *
 * Item identity is strictly `(source, id)`; context text is never used to
 * infer identity and is never returned.
 */
export type UnseenItemEstimateErrorReport = {
  firstSet: FirstObservationSetSummary;
  /** Readings in the second set for items whose (source, id) appeared in the first set. */
  followUp: UnseenGroupSummary;
  /** First reading in the second set for each item not seen in the first set. */
  newFirst: UnseenGroupSummary;
  /** Subsequent readings in the second set for items first seen in the second set. */
  newRepeat: UnseenGroupSummary;
};

type GroupAccumulator = {
  items: ItemEstimateComparison[];
  measuredCount: number;
  unknownCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
  allItemKeys: Set<string>;
  measuredItemKeys: Set<string>;
  worstUnderestimate: WorstUnderestimate | null;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function itemIdentityKey(source: string, id: string): string {
  return JSON.stringify([source, id]);
}

function createAccumulator(): GroupAccumulator {
  return {
    items: [],
    measuredCount: 0,
    unknownCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    allItemKeys: new Set<string>(),
    measuredItemKeys: new Set<string>(),
    worstUnderestimate: null,
  };
}

function addObservation(
  accumulator: GroupAccumulator,
  item: ItemEstimateComparison,
  key: string,
): void {
  accumulator.items.push(item);
  accumulator.allItemKeys.add(key);

  if (item.status === "unknown") {
    accumulator.unknownCount += 1;
    return;
  }

  if (
    item.absoluteError >
    Number.MAX_SAFE_INTEGER - accumulator.totalAbsoluteError
  ) {
    throw new RangeError(
      "Aggregate absolute error exceeds safe integer precision",
    );
  }
  const nextSigned = accumulator.totalSignedError + item.signedError;
  if (!Number.isSafeInteger(nextSigned)) {
    throw new RangeError(
      "Aggregate signed error exceeds safe integer precision",
    );
  }

  accumulator.measuredCount += 1;
  accumulator.measuredItemKeys.add(key);
  accumulator.totalSignedError = normalizeZero(nextSigned);
  accumulator.totalAbsoluteError = normalizeZero(
    accumulator.totalAbsoluteError + item.absoluteError,
  );

  if (
    item.signedError < 0 &&
    (accumulator.worstUnderestimate === null ||
      item.signedError < accumulator.worstUnderestimate.signedError)
  ) {
    accumulator.worstUnderestimate = {
      id: item.id,
      source: item.source,
      estimatedTokens: item.estimatedTokens,
      measuredTokens: item.measuredTokens,
      signedError: item.signedError,
      shortfallTokens: normalizeZero(-item.signedError),
    };
  }
}

function finalizeMetrics(
  accumulator: GroupAccumulator,
): UnseenGroupErrorMetrics {
  const observationCount = accumulator.measuredCount + accumulator.unknownCount;
  const distinctItemCount = accumulator.allItemKeys.size;
  const distinctMeasuredItemCount = accumulator.measuredItemKeys.size;
  const unknownOnlyItemCount = distinctItemCount - distinctMeasuredItemCount;

  if (accumulator.measuredCount === 0) {
    return {
      observationCount,
      measuredCount: 0,
      unknownCount: accumulator.unknownCount,
      distinctItemCount,
      distinctMeasuredItemCount: 0,
      unknownOnlyItemCount,
      measuredCoverage: observationCount === 0 ? null : 0,
      totalSignedError: null,
      totalAbsoluteError: null,
      meanSignedError: null,
      meanAbsoluteError: null,
      worstUnderestimate: null,
      items: accumulator.items,
    };
  }

  return {
    observationCount,
    measuredCount: accumulator.measuredCount,
    unknownCount: accumulator.unknownCount,
    distinctItemCount,
    distinctMeasuredItemCount,
    unknownOnlyItemCount,
    measuredCoverage: accumulator.measuredCount / observationCount,
    totalSignedError: normalizeZero(accumulator.totalSignedError),
    totalAbsoluteError: normalizeZero(accumulator.totalAbsoluteError),
    meanSignedError: normalizeZero(
      accumulator.totalSignedError / accumulator.measuredCount,
    ),
    meanAbsoluteError: normalizeZero(
      accumulator.totalAbsoluteError / accumulator.measuredCount,
    ),
    worstUnderestimate: accumulator.worstUnderestimate,
    items: accumulator.items,
  };
}

function finalizeGroup(
  overall: GroupAccumulator,
  bySource: Map<string, GroupAccumulator>,
): UnseenGroupSummary {
  const sources: SourceUnseenGroupErrorMetrics[] = [...bySource.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([source, accumulator]) => ({
      source,
      ...finalizeMetrics(accumulator),
    }));

  return {
    ...finalizeMetrics(overall),
    sources,
  };
}

function recordInGroup(
  overall: GroupAccumulator,
  bySource: Map<string, GroupAccumulator>,
  item: ItemEstimateComparison,
  key: string,
): void {
  addObservation(overall, item, key);
  let sourceAccumulator = bySource.get(item.source);
  if (!sourceAccumulator) {
    sourceAccumulator = createAccumulator();
    bySource.set(item.source, sourceAccumulator);
  }
  addObservation(sourceAccumulator, item, key);
}

/**
 * Reuse `compareItemEstimates` on two ordered observation sets to measure how
 * well the existing size estimate holds up on previously unseen items.
 *
 * Every observation in `secondObservations` is placed into exactly one group:
 * - `followUp`: items whose explicit `(source, id)` identity appeared in `firstObservations`
 * - `newFirst`: the first reading of each `(source, id)` not seen in `firstObservations`
 * - `newRepeat`: subsequent readings in `secondObservations` for items first seen there
 *
 * Unmeasured observations (`null` or `undefined`) stay visible without being
 * scored as zero, and measured zero is kept distinct from missing measurements.
 */
export function compareUnseenItemEstimateErrors(
  firstObservations: readonly ItemSizeObservation[],
  secondObservations: readonly ItemSizeObservation[],
): UnseenItemEstimateErrorReport {
  const firstComparison = compareItemEstimates(firstObservations);
  const secondComparison = compareItemEstimates(secondObservations);

  const seenKeys = new Set<string>();
  for (const item of firstComparison.items) {
    seenKeys.add(itemIdentityKey(item.source, item.id));
  }

  const firstNewKeys = new Set<string>();

  const followUpOverall = createAccumulator();
  const followUpBySource = new Map<string, GroupAccumulator>();
  const newFirstOverall = createAccumulator();
  const newFirstBySource = new Map<string, GroupAccumulator>();
  const newRepeatOverall = createAccumulator();
  const newRepeatBySource = new Map<string, GroupAccumulator>();

  for (const item of secondComparison.items) {
    const key = itemIdentityKey(item.source, item.id);
    if (seenKeys.has(key)) {
      recordInGroup(followUpOverall, followUpBySource, item, key);
    } else if (!firstNewKeys.has(key)) {
      firstNewKeys.add(key);
      recordInGroup(newFirstOverall, newFirstBySource, item, key);
    } else {
      recordInGroup(newRepeatOverall, newRepeatBySource, item, key);
    }
  }

  return {
    firstSet: {
      observationCount:
        firstComparison.sampleCount + firstComparison.unknownCount,
      measuredCount: firstComparison.sampleCount,
      unknownCount: firstComparison.unknownCount,
      distinctItemCount: seenKeys.size,
    },
    followUp: finalizeGroup(followUpOverall, followUpBySource),
    newFirst: finalizeGroup(newFirstOverall, newFirstBySource),
    newRepeat: finalizeGroup(newRepeatOverall, newRepeatBySource),
  };
}
