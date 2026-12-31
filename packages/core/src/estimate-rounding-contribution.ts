import { estimateItemSize, type ContextItem } from "./item-size.ts";

/** A current-context item with an optional measured token count. */
export type RoundingContributionItem = ContextItem & {
  /** Measured token count, or null/undefined when it is unknown. */
  measuredTokens?: number | null;
};

/** Summary of per-item rounding compared with rounding the combined text once. */
export type EstimateRoundingContribution = {
  itemCount: number;
  totalCodePoints: number;
  perItemRoundedTotal: number;
  combinedRoundedTotal: number;
  /** Per-item rounded total minus the combined estimate. */
  roundingDifference: number;
  measuredItemCount: number;
  unknownItemCount: number;
  /** Null unless every final item has a supplied measurement. */
  measuredTokensTotal: number | null;
  /** Per-item rounded total minus measured total; null for incomplete measurements. */
  signedError: number | null;
  /** Combined estimate minus measured total; null for incomplete measurements. */
  remainingSignedError: number | null;
};

function codePointLength(context: string): number {
  let count = 0;
  for (const _ of context) count += 1;
  return count;
}

/**
 * Summarize how much of the per-item estimate comes from rounding each current
 * item separately. Repeated IDs use the last context and measurement, matching
 * estimateItemsSize. The summary never includes context text.
 */
export function estimateRoundingContribution(
  items: readonly RoundingContributionItem[],
): EstimateRoundingContribution {
  if (!Array.isArray(items)) {
    throw new TypeError("Items must be an array");
  }

  const currentItems = new Map<string, RoundingContributionItem>();
  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      throw new TypeError("Each item must be an object");
    }
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new TypeError("Item id must be a non-empty string");
    }
    if (typeof item.context !== "string") {
      throw new TypeError("Item context must be a string");
    }
    const measuredTokens = item.measuredTokens;
    if (
      measuredTokens !== null &&
      measuredTokens !== undefined &&
      (typeof measuredTokens !== "number" ||
        !Number.isSafeInteger(measuredTokens) ||
        measuredTokens < 0)
    ) {
      throw new RangeError(
        "Item measuredTokens must be a non-negative safe integer or null/undefined",
      );
    }
    currentItems.set(item.id, item);
  }

  let totalCodePoints = 0;
  let perItemRoundedTotal = 0;
  let measuredItemCount = 0;
  let measuredTokensTotal = 0;
  for (const item of currentItems.values()) {
    totalCodePoints += codePointLength(item.context);
    perItemRoundedTotal += estimateItemSize(item.context);
    if (item.measuredTokens === null || item.measuredTokens === undefined) {
      continue;
    }
    measuredItemCount += 1;
    measuredTokensTotal += item.measuredTokens;
  }

  const itemCount = currentItems.size;
  const unknownItemCount = itemCount - measuredItemCount;
  const completeMeasurements = itemCount > 0 && unknownItemCount === 0;
  const combinedRoundedTotal = Math.ceil(totalCodePoints / 4);
  const fullMeasuredTotal = completeMeasurements ? measuredTokensTotal : null;

  return {
    itemCount,
    totalCodePoints,
    perItemRoundedTotal,
    combinedRoundedTotal,
    roundingDifference: perItemRoundedTotal - combinedRoundedTotal,
    measuredItemCount,
    unknownItemCount,
    measuredTokensTotal: fullMeasuredTotal,
    signedError:
      fullMeasuredTotal === null
        ? null
        : perItemRoundedTotal - fullMeasuredTotal,
    remainingSignedError:
      fullMeasuredTotal === null
        ? null
        : combinedRoundedTotal - fullMeasuredTotal,
  };
}
