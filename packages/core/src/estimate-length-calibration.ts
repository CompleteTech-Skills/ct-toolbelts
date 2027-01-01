import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type EstimateLengthInterval = {
  startInclusive: number;
  /** Exclusive upper bound, or null for an open-ended final interval. */
  endExclusive: number | null;
};

export type EstimateLengthCalibrationInterval = EstimateLengthInterval & {
  /** Number of observations in this interval with a known measurement. */
  measuredCount: number;
  /** Number of observations in this interval without a known measurement. */
  missingCount: number;
  /** Mean estimate among measured observations, or null when none are measured. */
  averageEstimatedTokens: number | null;
  /** Mean measured token count, or null when none are measured. */
  averageMeasuredTokens: number | null;
  /** Mean estimate minus measurement among paired observations. */
  signedBias: number | null;
};

export type SourceEstimateLengthCalibration = {
  source: string;
  intervals: EstimateLengthCalibrationInterval[];
};

export type EstimateLengthCalibrationReport = {
  /** Ascending boundaries that define [0, first), [first, second), ... */
  cutPoints: number[];
  intervals: EstimateLengthInterval[];
  sources: SourceEstimateLengthCalibration[];
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareSources(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function validateAndBuildIntervals(cutPoints: readonly number[]): {
  cutPoints: number[];
  intervals: EstimateLengthInterval[];
} {
  if (!Array.isArray(cutPoints)) {
    throw new TypeError("Cut points must be an array");
  }

  const validatedCutPoints: number[] = [];
  const intervals: EstimateLengthInterval[] = [];
  let startInclusive = 0;

  for (let i = 0; i < cutPoints.length; i += 1) {
    const cutPoint = cutPoints[i];
    if (
      typeof cutPoint !== "number" ||
      !Number.isSafeInteger(cutPoint) ||
      cutPoint <= startInclusive
    ) {
      throw new RangeError(
        "Cut points must be strictly increasing positive safe integers",
      );
    }
    validatedCutPoints.push(cutPoint);
    intervals.push({ startInclusive, endExclusive: cutPoint });
    startInclusive = cutPoint;
  }

  intervals.push({ startInclusive, endExclusive: null });
  return { cutPoints: validatedCutPoints, intervals };
}

function findIntervalIndex(
  cutPoints: readonly number[],
  estimatedTokens: number,
): number {
  let low = 0;
  let high = cutPoints.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (estimatedTokens >= cutPoints[mid]) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/**
 * Group compared estimates by source and caller-defined estimated-token ranges.
 * A cut point starts the next half-open interval; measured zero remains paired
 * while null and omitted measurements are counted as missing. Context is omitted.
 */
export function reportEstimateLengthCalibration(
  observations: readonly ItemSizeObservation[],
  cutPoints: readonly number[],
): EstimateLengthCalibrationReport {
  const { cutPoints: validatedCutPoints, intervals } =
    validateAndBuildIntervals(cutPoints);
  const comparison = compareItemEstimates(observations);
  const sourceGroups = new Map<
    string,
    Array<{
      measuredCount: number;
      missingCount: number;
      estimatedTotal: number;
      measuredTotal: number;
    }>
  >();

  for (const item of comparison.items) {
    let groups = sourceGroups.get(item.source);
    if (!groups) {
      groups = intervals.map(() => ({
        measuredCount: 0,
        missingCount: 0,
        estimatedTotal: 0,
        measuredTotal: 0,
      }));
      sourceGroups.set(item.source, groups);
    }

    const intervalIndex = findIntervalIndex(
      validatedCutPoints,
      item.estimatedTokens,
    );
    const group = groups[intervalIndex];

    if (item.status === "unknown") {
      group.missingCount += 1;
      continue;
    }

    group.measuredCount += 1;
    group.estimatedTotal += item.estimatedTokens;
    group.measuredTotal += item.measuredTokens;
  }

  const sources = [...sourceGroups.entries()]
    .sort(([left], [right]) => compareSources(left, right))
    .map(([source, groups]) => ({
      source,
      intervals: groups.map((group, index) => {
        const interval = intervals[index];
        if (group.measuredCount === 0) {
          return {
            ...interval,
            measuredCount: 0,
            missingCount: group.missingCount,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          };
        }

        const averageEstimatedTokens =
          group.estimatedTotal / group.measuredCount;
        const averageMeasuredTokens = group.measuredTotal / group.measuredCount;
        return {
          ...interval,
          measuredCount: group.measuredCount,
          missingCount: group.missingCount,
          averageEstimatedTokens: normalizeZero(averageEstimatedTokens),
          averageMeasuredTokens: normalizeZero(averageMeasuredTokens),
          signedBias: normalizeZero(
            averageEstimatedTokens - averageMeasuredTokens,
          ),
        };
      }),
    }));

  return {
    cutPoints: validatedCutPoints,
    intervals,
    sources,
  };
}
