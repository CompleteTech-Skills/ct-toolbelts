import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** A measured-token range and its aggregate estimate comparison. */
export type RelativeSizeBiasRange = {
  /** Inclusive lower bound for measured tokens. */
  lowerInclusive: number;
  /** Exclusive upper bound, or null for the unbounded final range. */
  upperExclusive: number | null;
  sampleCount: number;
  overcounts: number;
  undercounts: number;
  exactMatches: number;
  totalEstimatedTokens: number;
  totalMeasuredTokens: number;
  /** Sum of estimate minus measurement. */
  totalSignedError: number;
  /** totalSignedError / totalMeasuredTokens, or null when volume is zero. */
  signedErrorRatio: number | null;
};

/** Unknown measurements are kept separate from measured-token ranges. */
export type UnknownRelativeSizeBias = {
  sampleCount: number;
  totalEstimatedTokens: number;
};

/** Pure size bias report grouped by caller supplied measured-token cut points. */
export type RelativeSizeBiasReport = {
  ranges: RelativeSizeBiasRange[];
  unknown: UnknownRelativeSizeBias;
};

type RangeAccumulator = {
  lowerInclusive: number;
  upperExclusive: number | null;
  sampleCount: number;
  overcounts: number;
  undercounts: number;
  exactMatches: number;
  totalEstimatedTokens: number;
  totalMeasuredTokens: number;
  totalSignedError: number;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Group estimate comparisons by measured token ranges defined by cutPoints.
 * Ranges are half open: [0, c1), [c1, c2), ..., [last, infinity). Cut points
 * must be strictly increasing positive safe integers. No context text is returned.
 */
export function reportEstimateRelativeSizeBias(
  observations: readonly ItemSizeObservation[],
  cutPoints: readonly number[],
): RelativeSizeBiasReport {
  if (!Array.isArray(cutPoints)) {
    throw new TypeError("Cut points must be an array");
  }

  let previous = 0;
  for (const cutPoint of cutPoints) {
    if (
      typeof cutPoint !== "number" ||
      !Number.isSafeInteger(cutPoint) ||
      cutPoint <= previous
    ) {
      throw new RangeError(
        "Cut points must be strictly increasing positive safe integers",
      );
    }
    previous = cutPoint;
  }

  const boundaries = [0, ...cutPoints];
  const ranges: RangeAccumulator[] = boundaries.map(
    (lowerInclusive, index) => ({
      lowerInclusive,
      upperExclusive: index < cutPoints.length ? cutPoints[index] : null,
      sampleCount: 0,
      overcounts: 0,
      undercounts: 0,
      exactMatches: 0,
      totalEstimatedTokens: 0,
      totalMeasuredTokens: 0,
      totalSignedError: 0,
    }),
  );
  const unknown: UnknownRelativeSizeBias = {
    sampleCount: 0,
    totalEstimatedTokens: 0,
  };

  for (const item of compareItemEstimates(observations).items) {
    if (item.status === "unknown") {
      unknown.sampleCount += 1;
      unknown.totalEstimatedTokens += item.estimatedTokens;
      continue;
    }

    let rangeIndex = 0;
    while (
      rangeIndex < cutPoints.length &&
      item.measuredTokens >= cutPoints[rangeIndex]
    ) {
      rangeIndex += 1;
    }
    const range = ranges[rangeIndex];
    range.sampleCount += 1;
    range.totalEstimatedTokens += item.estimatedTokens;
    range.totalMeasuredTokens += item.measuredTokens;
    range.totalSignedError += item.signedError;
    if (item.signedError > 0) range.overcounts += 1;
    else if (item.signedError < 0) range.undercounts += 1;
    else range.exactMatches += 1;
  }

  return {
    ranges: ranges.map((range) => {
      const totalSignedError = normalizeZero(range.totalSignedError);
      return {
        ...range,
        totalSignedError,
        signedErrorRatio:
          range.totalMeasuredTokens === 0
            ? null
            : normalizeZero(totalSignedError / range.totalMeasuredTokens),
      };
    }),
    unknown: {
      sampleCount: unknown.sampleCount,
      totalEstimatedTokens: unknown.totalEstimatedTokens,
    },
  };
}
