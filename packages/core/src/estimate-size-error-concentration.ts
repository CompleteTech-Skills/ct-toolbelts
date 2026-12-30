import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Identifies a distinct item within a measurement source. */
export type ItemIdentity = {
  source: string;
  id: string;
};

/** Status distinguishing missing measurements from measured zero error. */
export type EstimateErrorConcentrationStatus =
  "measured-error" | "zero-error" | "no-evidence";

/** Per-(source, id) error concentration metrics across separate observations. */
export type ItemErrorConcentrationGroup = ItemIdentity & {
  status: EstimateErrorConcentrationStatus;
  /** Total observations recorded for this (source, id). */
  observationCount: number;
  /** Observations with a known measured token count (including 0). */
  measuredCount: number;
  /** Observations with missing measured token count (null or undefined). */
  unmeasuredCount: number;
  /** Number of distinct context strings observed for this (source, id). */
  distinctContextCount: number;
  /** Sum of (estimatedTokens - measuredTokens), or null without measurements. */
  totalSignedError: number | null;
  /** Sum of |estimatedTokens - measuredTokens|, or null without measurements. */
  totalAbsoluteError: number | null;
  /** Mean signed error across measured observations, or null without measurements. */
  meanSignedError: number | null;
  /** Mean absolute error across measured observations, or null without measurements. */
  meanAbsoluteError: number | null;
  /** Fraction of totalAbsoluteError contributed by this item, or null when totalAbsoluteError is 0 or unmeasured. */
  errorShare: number | null;
};

/** Explicit description of the tie structure at the half-total-absolute-error cutoff. */
export type CutoffTieDetails = {
  /** True when multiple distinct minimal item subsets can reach half the total absolute error. */
  ambiguous: boolean;
  /** Per-item total absolute error at the cutoff position. */
  cutoffAbsoluteError: number;
  /** Number of distinct items with total absolute error strictly above cutoffAbsoluteError. */
  strictlyAboveCutoffCount: number;
  /** Number of items from the cutoff tie tier needed to reach half the total absolute error. */
  requiredFromTierCount: number;
  /** All distinct items sharing cutoffAbsoluteError, ordered by (source, id). */
  itemsAtCutoff: ItemIdentity[];
};

/** Summary of how recorded absolute estimation error concentrates across distinct (source, id) items. */
export type EstimateSizeErrorConcentrationSummary = {
  status: EstimateErrorConcentrationStatus;
  /** Total observations supplied across all items. */
  observationCount: number;
  /** Observations with a known measured token count (including 0). */
  measuredObservationCount: number;
  /** Observations with a missing measured token count (null or undefined). */
  unmeasuredObservationCount: number;
  /** Total distinct (source, id) items observed. */
  itemCount: number;
  /** Distinct items with at least one known measurement. */
  measuredItemCount: number;
  /** Distinct items with no known measurements (all null/undefined). */
  unmeasuredItemCount: number;
  /** Distinct items with both known and missing measurements. */
  partiallyUnmeasuredItemCount: number;
  /** Distinct items with known measurements and totalAbsoluteError === 0. */
  zeroErrorItemCount: number;
  /** Distinct items with known measurements and totalAbsoluteError > 0. */
  positiveErrorItemCount: number;
  /** Sum of absolute errors across all measured observations. */
  totalAbsoluteError: number;
  /** Half of totalAbsoluteError, or null when there is no measured evidence. */
  halfErrorThreshold: number | null;
  /**
   * Smallest number of distinct items whose combined totalAbsoluteError reaches at least
   * half of totalAbsoluteError. Null when there is no measured evidence; 0 when measured error is 0.
   */
  minItemsForHalfError: number | null;
  /** Deterministic prefix of length minItemsForHalfError (ordered by error desc, source asc, id asc). */
  topItemsForHalfError: ItemIdentity[];
  /** Sum of totalAbsoluteError across topItemsForHalfError. */
  topItemsAbsoluteError: number;
  /** Share of totalAbsoluteError accounted for by topItemsForHalfError, or null when totalAbsoluteError is 0 or no evidence. */
  topItemsErrorShare: number | null;
  /** Tie structure at the half-error cutoff, or null when status is not "measured-error". */
  cutoffTie: CutoffTieDetails | null;
  /** Per-item summaries ordered by totalAbsoluteError desc (unmeasured last), then source asc, id asc. */
  items: ItemErrorConcentrationGroup[];
};

type GroupAccumulator = {
  source: string;
  id: string;
  observationCount: number;
  measuredCount: number;
  unmeasuredCount: number;
  distinctContexts: Set<string>;
  totalSignedError: number;
  totalAbsoluteError: number;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareIdentity(left: ItemIdentity, right: ItemIdentity): number {
  return (
    compareCodeUnits(left.source, right.source) ||
    compareCodeUnits(left.id, right.id)
  );
}

function makeGroupKey(source: string, id: string): string {
  return JSON.stringify([source, id]);
}

function reachesHalf(cumulative: number, total: number): boolean {
  return cumulative >= total - cumulative;
}

/**
 * Summarize how much of the recorded absolute estimation error comes from
 * repeatedly measuring the same few (source, id) items.
 *
 * Uses compareItemEstimates without modifying production estimates and never
 * returns supplied context text. Different observed contexts stay separate
 * observations within their (source, id) group. No evidence (zero measured
 * observations) is distinguished from measured zero error.
 */
export function summarizeEstimateSizeErrorConcentration(
  observations: readonly ItemSizeObservation[],
): EstimateSizeErrorConcentrationSummary {
  const comparison = compareItemEstimates(observations);
  const groupMap = new Map<string, GroupAccumulator>();

  for (let index = 0; index < comparison.items.length; index += 1) {
    const compared = comparison.items[index];
    const context = observations[index].context;
    const key = makeGroupKey(compared.source, compared.id);

    let group = groupMap.get(key);
    if (!group) {
      group = {
        source: compared.source,
        id: compared.id,
        observationCount: 0,
        measuredCount: 0,
        unmeasuredCount: 0,
        distinctContexts: new Set<string>(),
        totalSignedError: 0,
        totalAbsoluteError: 0,
      };
      groupMap.set(key, group);
    }

    group.observationCount += 1;
    group.distinctContexts.add(context);

    if (compared.status === "unknown") {
      group.unmeasuredCount += 1;
      continue;
    }

    group.measuredCount += 1;
    group.totalSignedError += compared.signedError;
    group.totalAbsoluteError += compared.absoluteError;
  }

  const totalAbsoluteError = normalizeZero(comparison.totalAbsoluteError);
  let measuredItemCount = 0;
  let unmeasuredItemCount = 0;
  let partiallyUnmeasuredItemCount = 0;
  let zeroErrorItemCount = 0;
  let positiveErrorItemCount = 0;

  const items: ItemErrorConcentrationGroup[] = [...groupMap.values()].map(
    (group) => {
      if (group.measuredCount === 0) {
        unmeasuredItemCount += 1;
        return {
          source: group.source,
          id: group.id,
          status: "no-evidence",
          observationCount: group.observationCount,
          measuredCount: 0,
          unmeasuredCount: group.unmeasuredCount,
          distinctContextCount: group.distinctContexts.size,
          totalSignedError: null,
          totalAbsoluteError: null,
          meanSignedError: null,
          meanAbsoluteError: null,
          errorShare: null,
        };
      }

      measuredItemCount += 1;
      if (group.unmeasuredCount > 0) {
        partiallyUnmeasuredItemCount += 1;
      }

      const itemSignedError = normalizeZero(group.totalSignedError);
      const itemAbsoluteError = normalizeZero(group.totalAbsoluteError);

      if (itemAbsoluteError === 0) {
        zeroErrorItemCount += 1;
      } else {
        positiveErrorItemCount += 1;
      }

      return {
        source: group.source,
        id: group.id,
        status: itemAbsoluteError === 0 ? "zero-error" : "measured-error",
        observationCount: group.observationCount,
        measuredCount: group.measuredCount,
        unmeasuredCount: group.unmeasuredCount,
        distinctContextCount: group.distinctContexts.size,
        totalSignedError: itemSignedError,
        totalAbsoluteError: itemAbsoluteError,
        meanSignedError: normalizeZero(itemSignedError / group.measuredCount),
        meanAbsoluteError: normalizeZero(
          itemAbsoluteError / group.measuredCount,
        ),
        errorShare:
          totalAbsoluteError === 0
            ? null
            : normalizeZero(itemAbsoluteError / totalAbsoluteError),
      };
    },
  );

  items.sort((left, right) => {
    if (left.totalAbsoluteError === null && right.totalAbsoluteError === null) {
      return compareIdentity(left, right);
    }
    if (left.totalAbsoluteError === null) {
      return 1;
    }
    if (right.totalAbsoluteError === null) {
      return -1;
    }
    if (right.totalAbsoluteError !== left.totalAbsoluteError) {
      return right.totalAbsoluteError - left.totalAbsoluteError;
    }
    return compareIdentity(left, right);
  });

  const baseCounts = {
    observationCount: comparison.items.length,
    measuredObservationCount: comparison.sampleCount,
    unmeasuredObservationCount: comparison.unknownCount,
    itemCount: items.length,
    measuredItemCount,
    unmeasuredItemCount,
    partiallyUnmeasuredItemCount,
    zeroErrorItemCount,
    positiveErrorItemCount,
    totalAbsoluteError,
  };

  if (comparison.sampleCount === 0) {
    return {
      status: "no-evidence",
      ...baseCounts,
      halfErrorThreshold: null,
      minItemsForHalfError: null,
      topItemsForHalfError: [],
      topItemsAbsoluteError: 0,
      topItemsErrorShare: null,
      cutoffTie: null,
      items,
    };
  }

  if (totalAbsoluteError === 0) {
    return {
      status: "zero-error",
      ...baseCounts,
      halfErrorThreshold: 0,
      minItemsForHalfError: 0,
      topItemsForHalfError: [],
      topItemsAbsoluteError: 0,
      topItemsErrorShare: null,
      cutoffTie: null,
      items,
    };
  }

  const positiveItems = items.filter(
    (
      item,
    ): item is ItemErrorConcentrationGroup & { totalAbsoluteError: number } =>
      item.totalAbsoluteError !== null && item.totalAbsoluteError > 0,
  );

  let cumulative = 0;
  let cutoffIndex = positiveItems.length - 1;
  for (let index = 0; index < positiveItems.length; index += 1) {
    cumulative += positiveItems[index].totalAbsoluteError;
    if (reachesHalf(cumulative, totalAbsoluteError)) {
      cutoffIndex = index;
      break;
    }
  }

  const cutoffAbsoluteError = positiveItems[cutoffIndex].totalAbsoluteError;
  const minItemsForHalfError = cutoffIndex + 1;
  const topItemsForHalfError: ItemIdentity[] = positiveItems
    .slice(0, minItemsForHalfError)
    .map((item) => ({ source: item.source, id: item.id }));

  const strictlyAboveCutoffCount = positiveItems.filter(
    (item) => item.totalAbsoluteError > cutoffAbsoluteError,
  ).length;
  const itemsAtCutoff: ItemIdentity[] = positiveItems
    .filter((item) => item.totalAbsoluteError === cutoffAbsoluteError)
    .map((item) => ({ source: item.source, id: item.id }))
    .sort(compareIdentity);

  const requiredFromTierCount = minItemsForHalfError - strictlyAboveCutoffCount;
  const ambiguous = itemsAtCutoff.length > requiredFromTierCount;

  return {
    status: "measured-error",
    ...baseCounts,
    halfErrorThreshold: normalizeZero(totalAbsoluteError / 2),
    minItemsForHalfError,
    topItemsForHalfError,
    topItemsAbsoluteError: normalizeZero(cumulative),
    topItemsErrorShare: normalizeZero(cumulative / totalAbsoluteError),
    cutoffTie: {
      ambiguous,
      cutoffAbsoluteError,
      strictlyAboveCutoffCount,
      requiredFromTierCount,
      itemsAtCutoff,
    },
    items,
  };
}
