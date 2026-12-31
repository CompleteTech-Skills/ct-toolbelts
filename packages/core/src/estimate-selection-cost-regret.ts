import {
  compareItemEstimates,
  type ItemSizeObservation,
  type MeasuredItemEstimateComparison,
} from "./item-estimate-comparison.ts";

/** Minimum and maximum values across all valid tie-breaks at the selection cutoff. */
export type EstimateSelectionRange = {
  min: number;
  max: number;
};

/** Selection cost regret summary when every observation has a known measured token count. */
export type CompleteEstimateSelectionCostRegret = {
  status: "complete";
  itemCount: number;
  measuredCount: number;
  unknownCount: 0;
  unknownIds: [];
  removeCount: number;
  totalMeasuredTokens: number;
  optimalFreedTokens: number;
  optimalRemainingTokens: number;
  /** Measured tokens freed by choosing the k largest estimates across tied cutoff orderings. */
  estimatedFreedTokens: EstimateSelectionRange;
  /** Measured tokens left in context by choosing the k largest estimates across tied cutoff orderings. */
  estimatedRemainingTokens: EstimateSelectionRange;
  /** Extra measured tokens left in context compared with the best possible k-item removal. */
  regretTokens: EstimateSelectionRange;
  /** True when estimate ties span both sides of the k-item cutoff, so row order could change the result. */
  tieCrossesCutoff: boolean;
  /** The kth largest estimated token count, or null when removeCount is 0 or equals itemCount. */
  cutoffEstimatedTokens: number | null;
  /** Number of remaining removal slots filled from items tied at the cutoff. */
  tiedSlots: number;
  /** Item ids strictly above the cutoff, always selected when removeCount > 0. */
  lockedInIds: string[];
  /** Item ids whose estimate equals the cutoff when 0 < removeCount < itemCount. */
  tiedAtCutoffIds: string[];
};

/** Summary returned when one or more observations lack a measured token count. */
export type IncompleteEstimateSelectionCostRegret = {
  status: "incomplete";
  itemCount: number;
  measuredCount: number;
  unknownCount: number;
  unknownIds: string[];
  removeCount: number;
  totalMeasuredTokens: null;
  optimalFreedTokens: null;
  optimalRemainingTokens: null;
  estimatedFreedTokens: null;
  estimatedRemainingTokens: null;
  regretTokens: null;
  tieCrossesCutoff: null;
  cutoffEstimatedTokens: null;
  tiedSlots: null;
  lockedInIds: [];
  tiedAtCutoffIds: [];
};

export type EstimateSelectionCostRegret =
  CompleteEstimateSelectionCostRegret | IncompleteEstimateSelectionCostRegret;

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

function addMeasuredTokens(total: number, tokens: number): number {
  const sum = total + tokens;
  if (!Number.isSafeInteger(sum)) {
    throw new RangeError("total measured tokens must be a safe integer");
  }
  return sum;
}

function sumMeasuredTokens(
  items: readonly MeasuredItemEstimateComparison[],
): number {
  let total = 0;
  for (const item of items) {
    total = addMeasuredTokens(total, item.measuredTokens);
  }
  return normalizeZero(total);
}

/**
 * Compare the measured tokens freed by choosing the k largest estimates from
 * compareItemEstimates against the best measured total for that same k.
 * Reports the min/max range across tied estimates so arbitrary row order cannot
 * masquerade as error. Returns status "incomplete" instead of treating unknown
 * measurements as zero. Never copies context text into the result.
 */
export function evaluateEstimateSelectionCostRegret(
  observations: readonly ItemSizeObservation[],
  removeCount: number,
): EstimateSelectionCostRegret {
  const comparison = compareItemEstimates(observations);

  if (
    typeof removeCount !== "number" ||
    !Number.isSafeInteger(removeCount) ||
    removeCount < 0
  ) {
    throw new RangeError("removeCount must be a non-negative safe integer");
  }

  const seenIds = new Set<string>();
  const unknownIds: string[] = [];
  const measuredItems: MeasuredItemEstimateComparison[] = [];

  for (const item of comparison.items) {
    if (seenIds.has(item.id)) {
      throw new RangeError(`Duplicate observation id: ${item.id}`);
    }
    seenIds.add(item.id);

    if (item.status === "unknown") {
      unknownIds.push(item.id);
    } else {
      measuredItems.push(item);
    }
  }

  const itemCount = comparison.items.length;
  if (removeCount > itemCount) {
    throw new RangeError(
      `removeCount (${removeCount}) cannot exceed inventory size (${itemCount})`,
    );
  }

  if (unknownIds.length > 0) {
    unknownIds.sort(compareCodeUnits);
    return {
      status: "incomplete",
      itemCount,
      measuredCount: measuredItems.length,
      unknownCount: unknownIds.length,
      unknownIds,
      removeCount: normalizeZero(removeCount),
      totalMeasuredTokens: null,
      optimalFreedTokens: null,
      optimalRemainingTokens: null,
      estimatedFreedTokens: null,
      estimatedRemainingTokens: null,
      regretTokens: null,
      tieCrossesCutoff: null,
      cutoffEstimatedTokens: null,
      tiedSlots: null,
      lockedInIds: [],
      tiedAtCutoffIds: [],
    };
  }

  const totalMeasuredTokens = sumMeasuredTokens(measuredItems);
  const measuredDesc = measuredItems
    .map((item) => item.measuredTokens)
    .sort((left, right) => right - left);
  let optimalFreedTokens = 0;
  for (let index = 0; index < removeCount; index += 1) {
    optimalFreedTokens = addMeasuredTokens(
      optimalFreedTokens,
      measuredDesc[index],
    );
  }
  optimalFreedTokens = normalizeZero(optimalFreedTokens);
  const optimalRemainingTokens = normalizeZero(
    totalMeasuredTokens - optimalFreedTokens,
  );

  if (removeCount === 0) {
    return {
      status: "complete",
      itemCount,
      measuredCount: measuredItems.length,
      unknownCount: 0,
      unknownIds: [],
      removeCount: 0,
      totalMeasuredTokens,
      optimalFreedTokens: 0,
      optimalRemainingTokens: totalMeasuredTokens,
      estimatedFreedTokens: { min: 0, max: 0 },
      estimatedRemainingTokens: {
        min: totalMeasuredTokens,
        max: totalMeasuredTokens,
      },
      regretTokens: { min: 0, max: 0 },
      tieCrossesCutoff: false,
      cutoffEstimatedTokens: null,
      tiedSlots: 0,
      lockedInIds: [],
      tiedAtCutoffIds: [],
    };
  }

  if (removeCount === itemCount) {
    return {
      status: "complete",
      itemCount,
      measuredCount: measuredItems.length,
      unknownCount: 0,
      unknownIds: [],
      removeCount: normalizeZero(removeCount),
      totalMeasuredTokens,
      optimalFreedTokens: totalMeasuredTokens,
      optimalRemainingTokens: 0,
      estimatedFreedTokens: {
        min: totalMeasuredTokens,
        max: totalMeasuredTokens,
      },
      estimatedRemainingTokens: { min: 0, max: 0 },
      regretTokens: { min: 0, max: 0 },
      tieCrossesCutoff: false,
      cutoffEstimatedTokens: null,
      tiedSlots: 0,
      lockedInIds: measuredItems.map((item) => item.id).sort(compareCodeUnits),
      tiedAtCutoffIds: [],
    };
  }

  const byEstimateDesc = [...measuredItems].sort(
    (left, right) => right.estimatedTokens - left.estimatedTokens,
  );
  const cutoffEstimatedTokens = normalizeZero(
    byEstimateDesc[removeCount - 1].estimatedTokens,
  );

  const lockedIn: MeasuredItemEstimateComparison[] = [];
  const tiedAtCutoff: MeasuredItemEstimateComparison[] = [];

  for (const item of measuredItems) {
    if (item.estimatedTokens > cutoffEstimatedTokens) {
      lockedIn.push(item);
    } else if (item.estimatedTokens === cutoffEstimatedTokens) {
      tiedAtCutoff.push(item);
    }
  }

  const tiedSlots = removeCount - lockedIn.length;
  const tieCrossesCutoff = tiedAtCutoff.length > tiedSlots;
  const lockedInFreedTokens = sumMeasuredTokens(lockedIn);
  const tiedMeasuredAsc = tiedAtCutoff
    .map((item) => item.measuredTokens)
    .sort((left, right) => left - right);

  let minTiedFreed = 0;
  let maxTiedFreed = 0;
  for (let index = 0; index < tiedSlots; index += 1) {
    minTiedFreed = addMeasuredTokens(minTiedFreed, tiedMeasuredAsc[index]);
    maxTiedFreed = addMeasuredTokens(
      maxTiedFreed,
      tiedMeasuredAsc[tiedAtCutoff.length - 1 - index],
    );
  }

  const minFreed = normalizeZero(
    addMeasuredTokens(lockedInFreedTokens, minTiedFreed),
  );
  const maxFreed = normalizeZero(
    addMeasuredTokens(lockedInFreedTokens, maxTiedFreed),
  );

  return {
    status: "complete",
    itemCount,
    measuredCount: measuredItems.length,
    unknownCount: 0,
    unknownIds: [],
    removeCount: normalizeZero(removeCount),
    totalMeasuredTokens,
    optimalFreedTokens,
    optimalRemainingTokens,
    estimatedFreedTokens: { min: minFreed, max: maxFreed },
    estimatedRemainingTokens: {
      min: normalizeZero(totalMeasuredTokens - maxFreed),
      max: normalizeZero(totalMeasuredTokens - minFreed),
    },
    regretTokens: {
      min: normalizeZero(optimalFreedTokens - maxFreed),
      max: normalizeZero(optimalFreedTokens - minFreed),
    },
    tieCrossesCutoff,
    cutoffEstimatedTokens,
    tiedSlots: normalizeZero(tiedSlots),
    lockedInIds: lockedIn.map((item) => item.id).sort(compareCodeUnits),
    tiedAtCutoffIds: tiedAtCutoff.map((item) => item.id).sort(compareCodeUnits),
  };
}
