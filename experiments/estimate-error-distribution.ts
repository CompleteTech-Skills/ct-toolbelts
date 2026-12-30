import type { ItemEstimateComparisonSummary } from "../packages/core/src/item-estimate-comparison.ts";

/**
 * Percentile rank convention used for median (50th) and 95th percentile absolute errors.
 *
 * Given `n >= 1` measured absolute errors sorted ascending as `sorted[0..n-1]`,
 * the 1-based nearest-rank index for percentile `p` in `(0, 100]` is:
 *
 *   rank = Math.ceil((p * n) / 100)
 *
 * and the percentile value is `sorted[rank - 1]`.
 *
 * Using integer multiplication `(p * n) / 100` avoids binary floating-point drift
 * (for example, `95 * 60 / 100 === 57` rather than `0.95 * 60`).
 */
export const PERCENTILE_METHOD = "nearest-rank" as const;

/** Aggregate distribution of absolute estimation errors in tokens across measured items only. */
export type ErrorDistributionSummary = {
  /** Number of measured items included in every denominator (including measured 0). */
  sampleCount: number;
  /** Number of unknown measurements excluded from every denominator. */
  missingCount: number;
  /** Arithmetic mean of absolute errors in tokens across measured items, or null if none. */
  meanAbsoluteError: number | null;
  /** Median (50th percentile) absolute error in tokens (nearest-rank), or null if none. */
  medianAbsoluteError: number | null;
  /** 95th percentile absolute error in tokens (nearest-rank), or null if none. */
  p95AbsoluteError: number | null;
  /** Maximum absolute error in tokens across measured items, or null if none. */
  maxAbsoluteError: number | null;
  /** Unit of every error metric. */
  unit: "tokens";
  /** Percentile rank convention applied to median and p95. */
  percentileMethod: typeof PERCENTILE_METHOD;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function nearestRankPercentile(
  sorted: readonly number[],
  percentile: 50 | 95,
): number {
  const rank = Math.ceil((percentile * sorted.length) / 100);
  const index = Math.min(Math.max(rank, 1), sorted.length) - 1;
  return sorted[index];
}

/**
 * Summarize the absolute error distribution from `compareItemEstimates` output.
 *
 * Unknown measurements (`status === "unknown"`) are counted in `missingCount` and
 * excluded from every denominator (`meanAbsoluteError`, `medianAbsoluteError`,
 * `p95AbsoluteError`, and `maxAbsoluteError`). Measured zero values are retained.
 *
 * No item identifiers, sources, or input text are copied into the returned summary.
 */
export function summarizeErrorDistribution(
  comparison: ItemEstimateComparisonSummary,
): ErrorDistributionSummary {
  if (
    typeof comparison !== "object" ||
    comparison === null ||
    !Array.isArray(comparison.items)
  ) {
    throw new TypeError(
      "Comparison summary must be an object with an items array",
    );
  }

  const absoluteErrors: number[] = [];
  let missingCount = 0;
  let totalAbsoluteError = 0;

  for (const item of comparison.items) {
    if (typeof item !== "object" || item === null) {
      throw new TypeError("Each comparison item must be an object");
    }

    if (item.status === "unknown") {
      missingCount += 1;
      continue;
    }

    if (item.status !== "measured") {
      throw new TypeError(
        'Comparison item status must be "measured" or "unknown"',
      );
    }

    const { absoluteError } = item;
    if (
      typeof absoluteError !== "number" ||
      !Number.isSafeInteger(absoluteError) ||
      absoluteError < 0
    ) {
      throw new RangeError(
        "Measured item absoluteError must be a non-negative safe integer",
      );
    }

    const normalized = normalizeZero(absoluteError);
    absoluteErrors.push(normalized);
    totalAbsoluteError += normalized;
  }

  const sampleCount = absoluteErrors.length;
  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      missingCount,
      meanAbsoluteError: null,
      medianAbsoluteError: null,
      p95AbsoluteError: null,
      maxAbsoluteError: null,
      unit: "tokens",
      percentileMethod: PERCENTILE_METHOD,
    };
  }

  const sorted = absoluteErrors.toSorted((a, b) => a - b);

  return {
    sampleCount,
    missingCount,
    meanAbsoluteError: totalAbsoluteError / sampleCount,
    medianAbsoluteError: nearestRankPercentile(sorted, 50),
    p95AbsoluteError: nearestRankPercentile(sorted, 95),
    maxAbsoluteError: sorted[sampleCount - 1],
    unit: "tokens",
    percentileMethod: PERCENTILE_METHOD,
  };
}

function formatMetric(value: number | null, unit: "tokens"): string {
  return value === null ? "n/a" : `${value} ${unit}`;
}

/**
 * Format an `ErrorDistributionSummary` as plain text in tokens.
 * States the percentile rank convention and notes that unknown measurements
 * are excluded from every denominator. Contains no item text or accuracy claims.
 */
export function formatErrorDistributionReport(
  summary: ErrorDistributionSummary,
): string {
  return [
    "Estimate error distribution (tokens, nearest-rank percentiles)",
    "Unknown measurements are excluded from every denominator.",
    `Sample count: ${summary.sampleCount}`,
    `Missing count: ${summary.missingCount}`,
    `Mean absolute error: ${formatMetric(summary.meanAbsoluteError, summary.unit)}`,
    `Median absolute error: ${formatMetric(summary.medianAbsoluteError, summary.unit)}`,
    `P95 absolute error: ${formatMetric(summary.p95AbsoluteError, summary.unit)}`,
    `Max absolute error: ${formatMetric(summary.maxAbsoluteError, summary.unit)}`,
  ].join("\n");
}
