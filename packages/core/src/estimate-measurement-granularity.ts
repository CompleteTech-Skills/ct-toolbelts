import { estimateItemSize } from "./item-size.ts";

/** One constituent item in a delivery, with its current text and optional reading. */
export type GranularityItemObservation = {
  id: string;
  context: string;
  measuredTokens?: number | null;
};

/** Aggregate and constituent readings for one delivery from a measurement source. */
export type GranularityDeliveryObservation = {
  source: string;
  deliveryId: string;
  measuredTokens?: number | null;
  items: readonly GranularityItemObservation[];
};

export type GranularityItemComparison = {
  id: string;
  estimatedTokens: number;
  measuredTokens: number | null;
  signedError: number | null;
  absoluteError: number | null;
};

export type GranularityDeliveryComparison = {
  source: string;
  deliveryId: string;
  estimatedTokens: number;
  measuredTokens: number | null;
  /** Aggregate estimate minus the delivery reading, or null when absent. */
  signedError: number | null;
  absoluteError: number | null;
  items: GranularityItemComparison[];
  /** Aggregate reading minus summed item readings, only when all items are measured. */
  unexplainedDifference: number | null;
};

export type EstimateMeasurementGranularityComparison = {
  deliveries: GranularityDeliveryComparison[];
  deliverySampleCount: number;
  deliveryTotalAbsoluteError: number;
  itemSampleCount: number;
  itemTotalAbsoluteError: number;
};

function validateCount(value: unknown, label: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `${label} must be a non-negative safe integer or null/undefined`,
    );
  }
  return value === 0 ? 0 : value;
}

function validateName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

/**
 * Compare aggregate delivery readings and constituent item readings independently.
 * Each estimate uses estimateItemSize on current item text before summing, so
 * per-item rounding is preserved. Missing item readings never receive a share
 * of any aggregate residual. Context text is omitted from the result.
 */
export function compareEstimateMeasurementGranularity(
  observations: readonly GranularityDeliveryObservation[],
): EstimateMeasurementGranularityComparison {
  if (!Array.isArray(observations)) {
    throw new TypeError("Deliveries must be an array");
  }

  const seen = new Set<string>();
  let deliverySampleCount = 0;
  let deliveryTotalAbsoluteError = 0;
  let itemSampleCount = 0;
  let itemTotalAbsoluteError = 0;

  const deliveries = observations.map((delivery) => {
    if (typeof delivery !== "object" || delivery === null) {
      throw new TypeError("Each delivery must be an object");
    }
    const source = validateName(delivery.source, "Delivery source");
    const deliveryId = validateName(delivery.deliveryId, "Delivery id");
    const identity = JSON.stringify([source, deliveryId]);
    if (seen.has(identity))
      throw new TypeError(
        "Delivery identifiers must be unique within a source",
      );
    seen.add(identity);
    if (!Array.isArray(delivery.items))
      throw new TypeError("Delivery items must be an array");

    const measuredTokens = validateCount(
      delivery.measuredTokens,
      "Delivery measuredTokens",
    );
    const currentItems = new Map<string, GranularityItemObservation>();
    for (const item of delivery.items) {
      if (typeof item !== "object" || item === null) {
        throw new TypeError("Each delivery item must be an object");
      }
      const id = validateName(item.id, "Item id");
      if (typeof item.context !== "string")
        throw new TypeError("Item context must be a string");
      currentItems.set(id, item);
    }

    let estimatedTokens = 0;
    let measuredItemTotal = 0;
    let completeItems = true;

    const items = [...currentItems].map(([id, item]) => {
      const itemEstimate = estimateItemSize(item.context);
      const itemMeasured = validateCount(
        item.measuredTokens,
        "Item measuredTokens",
      );
      estimatedTokens += itemEstimate;
      if (itemMeasured === null) {
        completeItems = false;
        return {
          id,
          estimatedTokens: itemEstimate,
          measuredTokens: null,
          signedError: null,
          absoluteError: null,
        };
      }
      measuredItemTotal += itemMeasured;
      const signedError = itemEstimate - itemMeasured;
      itemSampleCount += 1;
      itemTotalAbsoluteError += Math.abs(signedError);
      return {
        id,
        estimatedTokens: itemEstimate,
        measuredTokens: itemMeasured,
        signedError,
        absoluteError: Math.abs(signedError),
      };
    });

    let signedError: number | null = null;
    let absoluteError: number | null = null;
    if (measuredTokens !== null) {
      signedError = estimatedTokens - measuredTokens;
      absoluteError = Math.abs(signedError);
      deliverySampleCount += 1;
      deliveryTotalAbsoluteError += absoluteError;
    }

    return {
      source,
      deliveryId,
      estimatedTokens,
      measuredTokens,
      signedError,
      absoluteError,
      items,
      unexplainedDifference:
        measuredTokens !== null && completeItems
          ? measuredTokens - measuredItemTotal
          : null,
    };
  });

  return {
    deliveries,
    deliverySampleCount,
    deliveryTotalAbsoluteError,
    itemSampleCount,
    itemTotalAbsoluteError,
  };
}
