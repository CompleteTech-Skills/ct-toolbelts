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

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MIN_SAFE = BigInt(Number.MIN_SAFE_INTEGER);

function validateCount(value: unknown, label: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `${label} must be a non-negative safe integer or null/undefined`,
    );
  }
  return value === 0 ? 0 : value;
}

function toSafeInteger(value: bigint, label: string): number {
  if (value > MAX_SAFE || value < MIN_SAFE) {
    throw new RangeError(`${label} exceeds safe integer precision`);
  }
  return Number(value);
}

function addAbsoluteError(
  total: bigint,
  absoluteError: bigint,
  label: string,
): bigint {
  const next = total + absoluteError;
  if (next > MAX_SAFE) {
    throw new RangeError(`${label} exceeds safe integer precision`);
  }
  return next;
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
 * per-item rounding is preserved. Exact intermediate integer arithmetic prevents
 * rounding and cancellation errors; results outside safe integer precision throw
 * a RangeError. Missing item readings never receive a share of any aggregate
 * residual. Context text is omitted from the result.
 */
export function compareEstimateMeasurementGranularity(
  observations: readonly GranularityDeliveryObservation[],
): EstimateMeasurementGranularityComparison {
  if (!Array.isArray(observations)) {
    throw new TypeError("Deliveries must be an array");
  }

  const seen = new Set<string>();
  let deliverySampleCount = 0;
  let deliveryTotalAbsoluteError = 0n;
  let itemSampleCount = 0;
  let itemTotalAbsoluteError = 0n;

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

    let estimatedTokens = 0n;
    let measuredItemTotal = 0n;
    let completeItems = true;

    const items = [...currentItems].map(([id, item]) => {
      const itemEstimate = estimateItemSize(item.context);
      const itemMeasured = validateCount(
        item.measuredTokens,
        "Item measuredTokens",
      );
      estimatedTokens += BigInt(itemEstimate);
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
      measuredItemTotal += BigInt(itemMeasured);
      const itemSignedError = BigInt(itemEstimate) - BigInt(itemMeasured);
      const itemAbsoluteError =
        itemSignedError < 0n ? -itemSignedError : itemSignedError;
      itemSampleCount += 1;
      itemTotalAbsoluteError = addAbsoluteError(
        itemTotalAbsoluteError,
        itemAbsoluteError,
        "Aggregate item absolute error",
      );
      return {
        id,
        estimatedTokens: itemEstimate,
        measuredTokens: itemMeasured,
        signedError: toSafeInteger(itemSignedError, "Item signedError"),
        absoluteError: toSafeInteger(itemAbsoluteError, "Item absoluteError"),
      };
    });

    const deliveryEstimatedTokens = toSafeInteger(
      estimatedTokens,
      "Delivery estimatedTokens",
    );

    let signedError: number | null = null;
    let absoluteError: number | null = null;
    if (measuredTokens !== null) {
      const deliverySignedError = estimatedTokens - BigInt(measuredTokens);
      const deliveryAbsoluteError =
        deliverySignedError < 0n ? -deliverySignedError : deliverySignedError;
      signedError = toSafeInteger(deliverySignedError, "Delivery signedError");
      absoluteError = toSafeInteger(
        deliveryAbsoluteError,
        "Delivery absoluteError",
      );
      deliverySampleCount += 1;
      deliveryTotalAbsoluteError = addAbsoluteError(
        deliveryTotalAbsoluteError,
        deliveryAbsoluteError,
        "Aggregate delivery absolute error",
      );
    }

    return {
      source,
      deliveryId,
      estimatedTokens: deliveryEstimatedTokens,
      measuredTokens,
      signedError,
      absoluteError,
      items,
      unexplainedDifference:
        measuredTokens !== null && completeItems
          ? toSafeInteger(
              BigInt(measuredTokens) - measuredItemTotal,
              "Unexplained difference",
            )
          : null,
    };
  });

  return {
    deliveries,
    deliverySampleCount,
    deliveryTotalAbsoluteError: toSafeInteger(
      deliveryTotalAbsoluteError,
      "Aggregate delivery absolute error",
    ),
    itemSampleCount,
    itemTotalAbsoluteError: toSafeInteger(
      itemTotalAbsoluteError,
      "Aggregate item absolute error",
    ),
  };
}
