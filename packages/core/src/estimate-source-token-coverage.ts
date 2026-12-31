import {
  reportEstimateErrorsBySource,
  type SourceEstimateErrorGroup,
} from "./estimate-errors-by-source.ts";
import {
  summarizeEstimateMeasurementCoverage,
  type EstimateMeasurementCoverageStatus,
} from "./estimate-measurement-coverage.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

/** Coverage and measured totals for one supplied observation source. */
export type EstimateSourceTokenCoverage = {
  source: string;
  totalObservations: number;
  sampleCount: number;
  unknownCount: number;
  totalEstimatedTokens: number;
  measuredEstimatedTokens: number;
  unknownEstimatedTokens: number;
  /** Measured estimated-token weight divided by total weight, or null at zero weight. */
  estimatedWeightCoverage: number | null;
  /** Measured rows divided by supplied rows, or null when no rows were supplied. */
  sampleCoverage: number | null;
  /** Sum of actual measured tokens, or null when this source has no measured rows. */
  measuredTokensTotal: number | null;
  /** Sum of estimated minus measured tokens, or null when this source has no measured rows. */
  totalSignedError: number | null;
};

/** Global and per-source reconciliation of estimated token volume and sample counts. */
export type EstimateSourceTokenCoverageReport = {
  coverageStatus: EstimateMeasurementCoverageStatus;
  totalObservations: number;
  sampleCount: number;
  unknownCount: number;
  totalEstimatedTokens: number;
  measuredEstimatedTokens: number;
  unknownEstimatedTokens: number;
  /** Fraction of estimated token volume backed by measured rows; null at zero weight. */
  estimatedWeightCoverage: number | null;
  /** Fraction of rows measured; null when no rows were supplied. */
  sampleCoverage: number | null;
  /** Actual measured token sum across rows, including measured zero. */
  measuredTokensTotal: number;
  sources: EstimateSourceTokenCoverage[];
};

type SourceTotals = {
  totalObservations: number;
  measuredEstimatedTokens: number;
  unknownEstimatedTokens: number;
  measuredTokensTotal: number;
};

function sourceErrorMap(
  groups: readonly SourceEstimateErrorGroup[],
): Map<string, SourceEstimateErrorGroup> {
  return new Map(groups.map((group) => [group.source, group]));
}

/**
 * Reconcile global measurement coverage with per-source estimates and errors.
 * The report contains only identifiers and numeric summaries, never context text.
 */
export function summarizeEstimateSourceTokenCoverage(
  observations: readonly ItemSizeObservation[],
): EstimateSourceTokenCoverageReport {
  const coverage = summarizeEstimateMeasurementCoverage(observations);
  const errors = reportEstimateErrorsBySource(observations);
  const totalsBySource = new Map<string, SourceTotals>();

  for (const item of errors.items) {
    let totals = totalsBySource.get(item.source);
    if (!totals) {
      totals = {
        totalObservations: 0,
        measuredEstimatedTokens: 0,
        unknownEstimatedTokens: 0,
        measuredTokensTotal: 0,
      };
      totalsBySource.set(item.source, totals);
    }

    totals.totalObservations += 1;
    if (item.status === "measured") {
      totals.measuredEstimatedTokens += item.estimatedTokens;
      totals.measuredTokensTotal += item.measuredTokens;
    } else {
      totals.unknownEstimatedTokens += item.estimatedTokens;
    }
  }

  const errorBySource = sourceErrorMap(errors.sources);
  const sources = [...totalsBySource.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([source, totals]): EstimateSourceTokenCoverage => {
      const error = errorBySource.get(source);
      const sampleCount = error?.sampleCount ?? 0;
      const totalEstimatedTokens =
        totals.measuredEstimatedTokens + totals.unknownEstimatedTokens;
      return {
        source,
        totalObservations: totals.totalObservations,
        sampleCount,
        unknownCount: error?.unknownCount ?? 0,
        totalEstimatedTokens,
        measuredEstimatedTokens: totals.measuredEstimatedTokens,
        unknownEstimatedTokens: totals.unknownEstimatedTokens,
        estimatedWeightCoverage:
          totalEstimatedTokens === 0
            ? null
            : totals.measuredEstimatedTokens / totalEstimatedTokens,
        sampleCoverage:
          totals.totalObservations === 0
            ? null
            : sampleCount / totals.totalObservations,
        measuredTokensTotal:
          sampleCount === 0 ? null : totals.measuredTokensTotal,
        totalSignedError:
          sampleCount === 0 ? null : (error?.totalSignedError ?? 0),
      };
    });

  return {
    coverageStatus: coverage.coverageStatus,
    totalObservations: coverage.totalObservations,
    sampleCount: coverage.sampleCount,
    unknownCount: coverage.unknownCount,
    totalEstimatedTokens: coverage.totalEstimatedTokens,
    measuredEstimatedTokens: coverage.measuredEstimatedTokens,
    unknownEstimatedTokens: coverage.unknownEstimatedTokens,
    estimatedWeightCoverage: coverage.estimatedWeightCoverage,
    sampleCoverage:
      coverage.totalObservations === 0
        ? null
        : coverage.sampleCount / coverage.totalObservations,
    measuredTokensTotal: coverage.measuredTokensTotal,
    sources,
  };
}
