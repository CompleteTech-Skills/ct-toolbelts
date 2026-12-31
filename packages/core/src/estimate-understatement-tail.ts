import type { ItemEstimateComparisonSummary } from "./item-estimate-comparison.ts";

/** One measured observation contributing to the largest-shortfall tail. */
export type EstimateUnderstatement = {
  source: string;
  id: string;
  /** One-based occurrence of this source/id pair in the comparison result. */
  occurrence: number;
  shortfallTokens: number;
};

/** Underestimation totals and the smallest largest-shortfall set covering half. */
export type EstimateUnderstatementTailReport = {
  sampleCount: number;
  unknownCount: number;
  meanAbsoluteError: number | null;
  underestimatedCount: number;
  totalMissingTokens: number;
  largestShortfalls: EstimateUnderstatement[];
};

function compareCodeUnits(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/**
 * Summarize estimate shortfalls from compareItemEstimates without carrying context.
 * The tail includes every observation tied at the cutoff that first covers half
 * of all missing tokens.
 */
export function summarizeEstimateUnderstatementTail(
  comparison: ItemEstimateComparisonSummary,
): EstimateUnderstatementTailReport {
  const occurrences = new Map<string, number>();
  const shortfalls: EstimateUnderstatement[] = [];
  let underestimatedCount = 0;
  let totalMissingTokens = 0;

  for (const item of comparison.items) {
    const key = JSON.stringify([item.source, item.id]);
    const occurrence = (occurrences.get(key) ?? 0) + 1;
    occurrences.set(key, occurrence);

    if (item.status !== "measured" || item.signedError >= 0) {
      continue;
    }

    const shortfallTokens = -item.signedError;
    underestimatedCount += 1;
    totalMissingTokens += shortfallTokens;
    shortfalls.push({
      source: item.source,
      id: item.id,
      occurrence,
      shortfallTokens,
    });
  }

  shortfalls.sort(
    (left, right) =>
      right.shortfallTokens - left.shortfallTokens ||
      compareCodeUnits(left.source, right.source) ||
      compareCodeUnits(left.id, right.id) ||
      left.occurrence - right.occurrence,
  );

  const largestShortfalls: EstimateUnderstatement[] = [];
  if (totalMissingTokens > 0) {
    const target = totalMissingTokens / 2;
    let accumulated = 0;
    let cutoff: number | undefined;
    for (const shortfall of shortfalls) {
      largestShortfalls.push(shortfall);
      accumulated += shortfall.shortfallTokens;
      if (accumulated >= target) {
        cutoff = shortfall.shortfallTokens;
        break;
      }
    }
    if (cutoff !== undefined) {
      while (
        largestShortfalls.length < shortfalls.length &&
        shortfalls[largestShortfalls.length].shortfallTokens === cutoff
      ) {
        largestShortfalls.push(shortfalls[largestShortfalls.length]);
      }
    }
  }

  return {
    sampleCount: comparison.sampleCount,
    unknownCount: comparison.unknownCount,
    meanAbsoluteError: comparison.meanAbsoluteError,
    underestimatedCount,
    totalMissingTokens,
    largestShortfalls,
  };
}
