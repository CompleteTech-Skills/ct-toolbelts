import {
  compareItemEstimates,
  type ItemEstimateComparisonSummary,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Per-source aggregate of item estimate comparison results. */
export type SourceEstimateErrorGroup = {
  source: string;
  /** Number of observations with a known measured token count (including 0). */
  sampleCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  unknownCount: number;
  /** Sum of (estimatedTokens - measuredTokens) across measured observations. */
  totalSignedError: number;
  /** Sum of |estimatedTokens - measuredTokens| across measured observations. */
  totalAbsoluteError: number;
  /** Mean of (estimatedTokens - measuredTokens), or null without measured samples. */
  meanSignedError: number | null;
  /** Mean of |estimatedTokens - measuredTokens|, or null without measured samples. */
  meanAbsoluteError: number | null;
};

/** Estimate comparison summary with errors broken down by observation source. */
export type ItemEstimateErrorsBySourceReport = ItemEstimateComparisonSummary & {
  sources: SourceEstimateErrorGroup[];
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareSources(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * Reuse compareItemEstimates and group per-observation errors by source.
 * Groups are returned in deterministic code-unit order and never include context text.
 */
export function reportEstimateErrorsBySource(
  observations: readonly ItemSizeObservation[],
): ItemEstimateErrorsBySourceReport {
  const summary = compareItemEstimates(observations);
  const groups = new Map<
    string,
    {
      sampleCount: number;
      unknownCount: number;
      totalSignedError: number;
      totalAbsoluteError: number;
    }
  >();

  for (const item of summary.items) {
    let group = groups.get(item.source);
    if (!group) {
      group = {
        sampleCount: 0,
        unknownCount: 0,
        totalSignedError: 0,
        totalAbsoluteError: 0,
      };
      groups.set(item.source, group);
    }

    if (item.status === "unknown") {
      group.unknownCount += 1;
      continue;
    }

    group.sampleCount += 1;
    group.totalSignedError += item.signedError;
    group.totalAbsoluteError += item.absoluteError;
  }

  const sources: SourceEstimateErrorGroup[] = [...groups.entries()]
    .sort(([left], [right]) => compareSources(left, right))
    .map(([source, group]) => {
      const totalSignedError = normalizeZero(group.totalSignedError);
      const totalAbsoluteError = normalizeZero(group.totalAbsoluteError);
      return {
        source,
        sampleCount: group.sampleCount,
        unknownCount: group.unknownCount,
        totalSignedError,
        totalAbsoluteError,
        meanSignedError:
          group.sampleCount === 0
            ? null
            : normalizeZero(totalSignedError / group.sampleCount),
        meanAbsoluteError:
          group.sampleCount === 0
            ? null
            : normalizeZero(totalAbsoluteError / group.sampleCount),
      };
    });

  return {
    ...summary,
    sources,
  };
}
