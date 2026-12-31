import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type EstimateBatch = {
  id: string;
  observations: readonly ItemSizeObservation[];
};

export type BatchErrorFigures = {
  /** Sum of estimated minus measured tokens, preserving direction. */
  signedTotalError: number;
  /** Absolute value of signedTotalError. */
  totalErrorMagnitude: number;
  /** Sum of each measured item's absolute error. */
  sumAbsoluteItemErrors: number;
};

export type EstimateBatchCancellation = {
  id: string;
  totalItems: number;
  measuredItems: number;
  unknownItems: number;
  /** measuredItems / totalItems, or null for an empty group. */
  coverage: number | null;
  /** Present only when every item in the load has a measurement. */
  fullLoad: BatchErrorFigures | null;
  /** Figures for measured items only, even when fullLoad is unknown. */
  measuredOnly: BatchErrorFigures;
};

function figures(
  signedErrors: readonly number[],
  sumAbsoluteItemErrors: number,
): BatchErrorFigures {
  const signedTotalError = signedErrors.reduce((sum, error) => sum + error, 0);
  return {
    signedTotalError,
    totalErrorMagnitude: Math.abs(signedTotalError),
    sumAbsoluteItemErrors,
  };
}

/** Compare whole-load error with item error for each supplied observation group. */
export function compareEstimateBatchCancellation(
  batches: readonly EstimateBatch[],
): EstimateBatchCancellation[] {
  if (!Array.isArray(batches)) {
    throw new TypeError("Batches must be an array");
  }

  return batches.map((batch) => {
    if (typeof batch !== "object" || batch === null) {
      throw new TypeError("Each batch must be an object");
    }
    if (typeof batch.id !== "string" || batch.id.trim().length === 0) {
      throw new TypeError("Batch id must be a non-empty string");
    }

    const comparison = compareItemEstimates(batch.observations);
    const measuredErrors = comparison.items.flatMap((item) =>
      item.status === "measured" ? [item.signedError] : [],
    );
    const measuredOnly = figures(measuredErrors, comparison.totalAbsoluteError);

    return {
      id: batch.id,
      totalItems: comparison.items.length,
      measuredItems: comparison.sampleCount,
      unknownItems: comparison.unknownCount,
      coverage:
        comparison.items.length === 0
          ? null
          : comparison.sampleCount / comparison.items.length,
      fullLoad: comparison.unknownCount === 0 ? measuredOnly : null,
      measuredOnly,
    };
  });
}
