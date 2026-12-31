import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Per-item leave-one-out influence result for a measured observation. */
export type MeasuredItemEstimateOutlierInfluence = {
  /** Zero-based position of the observation in the input array. */
  index: number;
  id: string;
  source: string;
  status: "measured";
  estimatedTokens: number;
  measuredTokens: number;
  /** estimate minus measured: positive overestimates, negative underestimates. */
  signedError: number;
  absoluteError: number;
  /** Mean absolute error with this observation omitted, or null if it is the sole measurement. */
  leaveOneOutMeanAbsoluteError: number | null;
  /** leaveOneOutMeanAbsoluteError minus meanAbsoluteError, or null when unavailable. */
  meanAbsoluteErrorDelta: number | null;
};

/** Per-item result for an observation whose measured token count is unknown. */
export type UnknownItemEstimateOutlierInfluence = {
  /** Zero-based position of the observation in the input array. */
  index: number;
  id: string;
  source: string;
  status: "unknown";
  estimatedTokens: number;
  measuredTokens: null;
  signedError: null;
  absoluteError: null;
  leaveOneOutMeanAbsoluteError: null;
  meanAbsoluteErrorDelta: null;
};

export type ItemEstimateOutlierInfluence =
  MeasuredItemEstimateOutlierInfluence | UnknownItemEstimateOutlierInfluence;

/** Aggregate summary paired with leave-one-out error influence per observation. */
export type ItemEstimateOutlierInfluenceReport = {
  items: ItemEstimateOutlierInfluence[];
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
 * Compute how strongly each measured observation affects mean absolute error
 * by omitting it in turn using aggregate totals from compareItemEstimates in a
 * single pass. Preserves input position for repeated IDs and separate sources
 * and never emits context text.
 */
export function analyzeEstimateOutlierInfluence(
  observations: readonly ItemSizeObservation[],
): ItemEstimateOutlierInfluenceReport {
  const comparison = compareItemEstimates(observations);
  const { sampleCount, unknownCount, totalAbsoluteError, meanAbsoluteError } =
    comparison;
  const items: ItemEstimateOutlierInfluence[] = [];

  for (let index = 0; index < comparison.items.length; index += 1) {
    const item = comparison.items[index];

    if (item.status === "unknown") {
      items.push({
        index,
        id: item.id,
        source: item.source,
        status: "unknown",
        estimatedTokens: item.estimatedTokens,
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
        leaveOneOutMeanAbsoluteError: null,
        meanAbsoluteErrorDelta: null,
      });
      continue;
    }

    const canOmit = sampleCount > 1 && meanAbsoluteError !== null;
    const leaveOneOutMeanAbsoluteError = canOmit
      ? normalizeZero(
          (totalAbsoluteError - item.absoluteError) / (sampleCount - 1),
        )
      : null;
    const meanAbsoluteErrorDelta =
      canOmit && leaveOneOutMeanAbsoluteError !== null
        ? normalizeZero(leaveOneOutMeanAbsoluteError - meanAbsoluteError)
        : null;

    items.push({
      index,
      id: item.id,
      source: item.source,
      status: "measured",
      estimatedTokens: item.estimatedTokens,
      measuredTokens: item.measuredTokens,
      signedError: item.signedError,
      absoluteError: item.absoluteError,
      leaveOneOutMeanAbsoluteError,
      meanAbsoluteErrorDelta,
    });
  }

  return {
    items,
    sampleCount,
    unknownCount,
    totalAbsoluteError,
    meanAbsoluteError,
  };
}
