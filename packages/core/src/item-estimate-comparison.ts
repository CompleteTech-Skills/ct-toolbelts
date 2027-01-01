import { estimateItemSize } from "./item-size.ts";

/** One supplied observation pairing item context text with an optional measured token count. */
export type ItemSizeObservation = {
  id: string;
  context: string;
  /** Measured token count, or null/undefined when the measurement is unknown. */
  measuredTokens?: number | null;
  /** Identifies where the measurement (or synthetic sample) came from. */
  source: string;
};

/** Per-item comparison result for an observation with a known measured token count. */
export type MeasuredItemEstimateComparison = {
  id: string;
  source: string;
  status: "measured";
  estimatedTokens: number;
  measuredTokens: number;
  /** estimate minus measured: positive overestimates, negative underestimates. */
  signedError: number;
  absoluteError: number;
};

/** Per-item comparison result for an observation whose measured token count is unknown. */
export type UnknownItemEstimateComparison = {
  id: string;
  source: string;
  status: "unknown";
  estimatedTokens: number;
  measuredTokens: null;
  signedError: null;
  absoluteError: null;
};

export type ItemEstimateComparison =
  MeasuredItemEstimateComparison | UnknownItemEstimateComparison;

/** Aggregate summary of comparing estimateItemSize against supplied observations. */
export type ItemEstimateComparisonSummary = {
  items: ItemEstimateComparison[];
  /** Number of observations with a known measured token count (including 0). */
  sampleCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  unknownCount: number;
  totalAbsoluteError: number;
  meanAbsoluteError: number | null;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Compare estimateItemSize against supplied observations without returning context text.
 * Unknown measurements (null or undefined) are tracked separately from measured zero.
 */
export function compareItemEstimates(
  observations: readonly ItemSizeObservation[],
): ItemEstimateComparisonSummary {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }

  const estimatesByContext = new Map<string, number>();
  const items: ItemEstimateComparison[] = [];
  let sampleCount = 0;
  let unknownCount = 0;
  let totalAbsoluteError = 0;

  for (const observation of observations) {
    if (typeof observation !== "object" || observation === null) {
      throw new TypeError("Each observation must be an object");
    }

    const { id, context, measuredTokens, source } = observation;

    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError("Observation id must be a non-empty string");
    }
    if (typeof context !== "string") {
      throw new TypeError("Observation context must be a string");
    }
    if (typeof source !== "string" || source.trim().length === 0) {
      throw new TypeError("Observation source must be a non-empty string");
    }

    let estimatedTokens = estimatesByContext.get(context);
    if (estimatedTokens === undefined) {
      estimatedTokens = estimateItemSize(context);
      estimatesByContext.set(context, estimatedTokens);
    }

    if (measuredTokens === null || measuredTokens === undefined) {
      unknownCount += 1;
      items.push({
        id,
        source,
        status: "unknown",
        estimatedTokens,
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      });
      continue;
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

    const normalizedMeasured = normalizeZero(measuredTokens);
    const signedError = normalizeZero(estimatedTokens - normalizedMeasured);
    const absoluteError = Math.abs(signedError);

    if (absoluteError > Number.MAX_SAFE_INTEGER - totalAbsoluteError) {
      throw new RangeError(
        "Aggregate absolute error exceeds safe integer precision",
      );
    }

    sampleCount += 1;
    totalAbsoluteError += absoluteError;
    items.push({
      id,
      source,
      status: "measured",
      estimatedTokens,
      measuredTokens: normalizedMeasured,
      signedError,
      absoluteError,
    });
  }

  return {
    items,
    sampleCount,
    unknownCount,
    totalAbsoluteError,
    meanAbsoluteError:
      sampleCount === 0 ? null : totalAbsoluteError / sampleCount,
  };
}
