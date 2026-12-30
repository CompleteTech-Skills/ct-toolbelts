import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** High-level classification of measurement coverage over estimated token weight. */
export type EstimateMeasurementCoverageStatus =
  "empty" | "zero-estimated-weight" | "zero-coverage" | "partial" | "complete";

/** Missing (unmeasured) observation IDs and estimated token weight grouped by source. */
export type MissingObservationsBySource = {
  source: string;
  ids: string[];
  /** Number of unmeasured observations recorded for this source. */
  count: number;
  /** Sum of estimatedTokens for the unmeasured observations in this source. */
  estimatedTokens: number;
};

/** Pure coverage summary over compareItemEstimates without returning context text. */
export type EstimateMeasurementCoverageSummary = {
  coverageStatus: EstimateMeasurementCoverageStatus;
  /**
   * Fraction of total estimated tokens belonging to measured observations (0..1),
   * or null when totalEstimatedTokens is 0 (empty input or zero estimated weight).
   */
  estimatedWeightCoverage: number | null;
  totalObservations: number;
  /** Number of observations with a known measured token count (including 0). */
  sampleCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  unknownCount: number;
  /** Sum of estimatedTokens across all observations (measured and unknown). */
  totalEstimatedTokens: number;
  /** Sum of estimatedTokens across observations with known measured counts. */
  measuredEstimatedTokens: number;
  /** Sum of estimatedTokens across observations with unknown measured counts. */
  unknownEstimatedTokens: number;
  /** Sum of measuredTokens across observations with known measured counts. */
  measuredTokensTotal: number;
  totalAbsoluteError: number;
  meanAbsoluteError: number | null;
  /** Missing observation IDs grouped by source, sorted deterministically by source. */
  missingBySource: MissingObservationsBySource[];
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Summarize how much of compareItemEstimates' estimated token total is backed
 * by measured counts, keeping measured zero distinct from unknown counts and
 * zero estimated weight distinct from zero coverage.
 */
export function summarizeEstimateMeasurementCoverage(
  observations: readonly ItemSizeObservation[],
): EstimateMeasurementCoverageSummary {
  const comparison = compareItemEstimates(observations);

  let totalEstimatedTokens = 0;
  let measuredEstimatedTokens = 0;
  let unknownEstimatedTokens = 0;
  let measuredTokensTotal = 0;

  const missingMap = new Map<string, MissingObservationsBySource>();

  for (const item of comparison.items) {
    totalEstimatedTokens += item.estimatedTokens;

    if (item.status === "measured") {
      measuredEstimatedTokens += item.estimatedTokens;
      measuredTokensTotal += item.measuredTokens;
      continue;
    }

    unknownEstimatedTokens += item.estimatedTokens;
    let group = missingMap.get(item.source);
    if (!group) {
      group = {
        source: item.source,
        ids: [],
        count: 0,
        estimatedTokens: 0,
      };
      missingMap.set(item.source, group);
    }
    group.ids.push(item.id);
    group.count += 1;
    group.estimatedTokens += item.estimatedTokens;
  }

  const totalObservations = comparison.items.length;
  const missingBySource = Array.from(missingMap.values()).sort((a, b) =>
    compareCodeUnits(a.source, b.source),
  );

  let coverageStatus: EstimateMeasurementCoverageStatus;
  let estimatedWeightCoverage: number | null;

  if (totalObservations === 0) {
    coverageStatus = "empty";
    estimatedWeightCoverage = null;
  } else if (totalEstimatedTokens === 0) {
    coverageStatus = "zero-estimated-weight";
    estimatedWeightCoverage = null;
  } else if (measuredEstimatedTokens === 0) {
    coverageStatus = "zero-coverage";
    estimatedWeightCoverage = 0;
  } else if (comparison.unknownCount > 0) {
    coverageStatus = "partial";
    estimatedWeightCoverage = measuredEstimatedTokens / totalEstimatedTokens;
  } else {
    coverageStatus = "complete";
    estimatedWeightCoverage = 1;
  }

  return {
    coverageStatus,
    estimatedWeightCoverage,
    totalObservations,
    sampleCount: comparison.sampleCount,
    unknownCount: comparison.unknownCount,
    totalEstimatedTokens,
    measuredEstimatedTokens,
    unknownEstimatedTokens,
    measuredTokensTotal,
    totalAbsoluteError: comparison.totalAbsoluteError,
    meanAbsoluteError: comparison.meanAbsoluteError,
    missingBySource,
  };
}
