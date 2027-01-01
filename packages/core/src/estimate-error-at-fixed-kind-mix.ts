import {
  reportEstimateErrorByItemKind,
  type EstimateItemKind,
  type ItemKindObservation,
} from "./estimate-error-by-item-kind.ts";

/** Observed error and measurement counts for one supplied observation set. */
export type FixedKindMixObservationSetReport = {
  sampleCount: number;
  unknownCount: number;
  meanAbsoluteError: number | null;
  kinds: ReturnType<typeof reportEstimateErrorByItemKind>["kinds"];
};

/** Error means standardized to the first set's measured skill/tool proportions. */
export type FixedKindMixAdjustedComparison = {
  weights: Record<EstimateItemKind, number>;
  firstMeanAbsoluteError: number;
  secondMeanAbsoluteError: number;
};

/** Observed and first-set-mix-adjusted comparison of two observation sets. */
export type EstimateErrorAtFixedKindMixReport = {
  first: FixedKindMixObservationSetReport;
  second: FixedKindMixObservationSetReport;
  /** Null when either set has no measurements for a required kind. */
  adjustedComparison: FixedKindMixAdjustedComparison | null;
};

function summarize(
  observations: readonly ItemKindObservation[],
): FixedKindMixObservationSetReport {
  const report = reportEstimateErrorByItemKind(observations);
  return {
    sampleCount: report.sampleCount,
    unknownCount: report.unknownCount,
    meanAbsoluteError: report.meanAbsoluteError,
    kinds: report.kinds,
  };
}

/**
 * Compare observed mean absolute errors and standardize both sets to the first
 * set's measured skill/tool mix. Estimates retain the item's ceil(code points / 4)
 * rule through reportEstimateErrorByItemKind. No empirical accuracy is implied.
 */
export function reportEstimateErrorAtFixedKindMix(
  firstObservations: readonly ItemKindObservation[],
  secondObservations: readonly ItemKindObservation[],
): EstimateErrorAtFixedKindMixReport {
  const first = summarize(firstObservations);
  const second = summarize(secondObservations);
  const firstMeasured = first.sampleCount;

  if (
    first.kinds.skill.sampleCount === 0 ||
    first.kinds.tool.sampleCount === 0 ||
    second.kinds.skill.sampleCount === 0 ||
    second.kinds.tool.sampleCount === 0
  ) {
    return { first, second, adjustedComparison: null };
  }

  const weights = {
    skill: first.kinds.skill.sampleCount / firstMeasured,
    tool: first.kinds.tool.sampleCount / firstMeasured,
  };
  const firstSkillMean = first.kinds.skill.meanAbsoluteError;
  const firstToolMean = first.kinds.tool.meanAbsoluteError;
  const secondSkillMean = second.kinds.skill.meanAbsoluteError;
  const secondToolMean = second.kinds.tool.meanAbsoluteError;
  if (
    firstSkillMean === null ||
    firstToolMean === null ||
    secondSkillMean === null ||
    secondToolMean === null
  ) {
    return { first, second, adjustedComparison: null };
  }

  return {
    first,
    second,
    adjustedComparison: {
      weights,
      firstMeanAbsoluteError:
        weights.skill * firstSkillMean + weights.tool * firstToolMean,
      secondMeanAbsoluteError:
        weights.skill * secondSkillMean + weights.tool * secondToolMean,
    },
  };
}
