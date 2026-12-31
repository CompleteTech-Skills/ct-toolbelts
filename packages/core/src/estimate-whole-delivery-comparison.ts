import { estimateItemsSize, type ContextItem } from "./item-size.ts";

/** One item text present in the supplied delivery snapshot. */
export type WholeDeliveryItem = ContextItem;

/** A delivery and, when available, a count measured for that exact delivery. */
export type WholeDeliveryEstimateObservation = {
  source: string;
  items: readonly WholeDeliveryItem[];
  measuredTokens?: number | null;
};

/** Aggregate comparison for one delivery; item level measurements are not inferred. */
export type WholeDeliveryEstimateComparison = {
  source: string;
  /** Number of distinct item identities in the supplied delivery snapshot. */
  itemCount: number;
  status: "measured" | "unknown";
  estimatedTokens: number;
  /** The observed total, or null when the delivery has not been measured. */
  measuredTokens: number | null;
  /** Estimated total minus measured total, or null when unknown. */
  signedError: number | null;
  /** Absolute difference between aggregate totals, or null when unknown. */
  absoluteError: number | null;
};

/**
 * Compare the shared estimate with an optional count for the same complete
 * delivery. Repeated identities use their last supplied context, matching
 * estimateItemsSize. The result reports only aggregate error.
 */
export function compareWholeDeliveryEstimate(
  observation: WholeDeliveryEstimateObservation,
): WholeDeliveryEstimateComparison {
  if (typeof observation !== "object" || observation === null) {
    throw new TypeError("Observation must be an object");
  }

  const { source, items, measuredTokens } = observation;
  if (typeof source !== "string" || source.trim().length === 0) {
    throw new TypeError("Observation source must be a non-empty string");
  }
  if (!Array.isArray(items)) {
    throw new TypeError("Observation items must be an array");
  }
  for (const item of items) {
    if (typeof item !== "object" || item === null) {
      throw new TypeError("Each delivered item must be an object");
    }
    if (typeof item.id !== "string" || item.id.trim().length === 0) {
      throw new TypeError("Delivered item id must be a non-empty string");
    }
    if (typeof item.context !== "string") {
      throw new TypeError("Delivered item context must be a string");
    }
  }

  const estimatedTokens = estimateItemsSize(items);
  const itemCount = new Set(items.map(({ id }) => id)).size;
  if (measuredTokens === null || measuredTokens === undefined) {
    return {
      source,
      itemCount,
      status: "unknown",
      estimatedTokens,
      measuredTokens: null,
      signedError: null,
      absoluteError: null,
    };
  }

  if (
    typeof measuredTokens !== "number" ||
    !Number.isSafeInteger(measuredTokens) ||
    measuredTokens < 0
  ) {
    throw new RangeError(
      "Observation measuredTokens must be a non-negative safe integer or null/undefined",
    );
  }

  const signedError = estimatedTokens - measuredTokens;
  return {
    source,
    itemCount,
    status: "measured",
    estimatedTokens,
    measuredTokens,
    signedError,
    absoluteError: Math.abs(signedError),
  };
}
