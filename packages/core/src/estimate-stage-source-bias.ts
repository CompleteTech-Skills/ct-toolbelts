import {
  DELIVERY_STAGES,
  type DeliveryStage,
} from "./estimate-error-by-delivery-stage.ts";
import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One supplied observation tagged with its source and delivery stage. */
export type StageSourceObservation = ItemSizeObservation & {
  stage: DeliveryStage;
};

/** Per-stage signed error summary for one source. */
export type SourceStageErrorSummary = {
  stage: DeliveryStage;
  /** Observations supplied for this source and stage. */
  totalObservations: number;
  /** Measured observations (including measured zero). */
  sampleCount: number;
  /** Observations with null or undefined measuredTokens. */
  unknownCount: number;
  /** Sum of (estimatedTokens - measuredTokens) for measured observations. */
  totalSignedError: number;
  /** Mean signed error across measured observations, or null when sampleCount is 0. */
  meanSignedError: number | null;
};

/** Observed and stage-adjusted error summary for one source. */
export type SourceBiasSummary = {
  source: string;
  /** Observations supplied for this source across all delivery stages. */
  totalObservations: number;
  /** Measured observations across all delivery stages (including measured zero). */
  sampleCount: number;
  /** Observations with unknown measuredTokens across all delivery stages. */
  unknownCount: number;
  /** Sum of signed errors across all measured observations for this source. */
  totalSignedError: number;
  /** Unadjusted mean signed error across all measured observations, or null when sampleCount is 0. */
  observedMeanSignedError: number | null;
  /** Equal-weight mean of stage meanSignedError across includedStages, or null without shared evidence. */
  adjustedMeanSignedError: number | null;
  /** Per-stage counts and signed error summaries in DELIVERY_STAGES order. */
  stages: Record<DeliveryStage, SourceStageErrorSummary>;
};

/** Comparison between the two sources (right minus left). */
export type StageSourceBiasComparison = {
  /** right.observedMeanSignedError minus left.observedMeanSignedError, or null without both observed means. */
  observedDifference: number | null;
  /** right.adjustedMeanSignedError minus left.adjustedMeanSignedError, or null without shared evidence. */
  adjustedDifference: number | null;
  /** True when observed and adjusted differences are both non-zero and point in opposite directions. */
  directionReversed: boolean;
  /** True when shared evidence exists and stage adjustment reverses or reduces the magnitude of the observed difference. */
  stageMixMayExplainDifference: boolean;
};

/** Stage-composition bias report comparing two supplied sources without returning context text. */
export type StageSourceBiasReport = {
  /** Requested source pair [left, right]. */
  sources: readonly [string, string];
  /** Delivery stages measured by both sources (in DELIVERY_STAGES order). */
  includedStages: DeliveryStage[];
  /** Delivery stages not measured by both sources (in DELIVERY_STAGES order). */
  missingStages: DeliveryStage[];
  /** Measured and unknown counts per delivery stage for each source. */
  stageSampleCounts: Record<
    DeliveryStage,
    {
      left: number;
      right: number;
      leftUnknown: number;
      rightUnknown: number;
    }
  >;
  /** Summary for sources[0]. */
  left: SourceBiasSummary;
  /** Summary for sources[1]. */
  right: SourceBiasSummary;
  /** Observed and stage-adjusted differences; adjusted fields are null without shared evidence. */
  comparison: StageSourceBiasComparison;
  /** True when at least one delivery stage has measured observations from both sources. */
  hasSharedEvidence: boolean;
  /** Number of supplied observations whose source was not one of the requested pair. */
  excludedObservationCount: number;
};

type MutableStageAccumulator = {
  totalObservations: number;
  sampleCount: number;
  unknownCount: number;
  totalSignedError: number;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function emptyStageMap(): Record<DeliveryStage, MutableStageAccumulator> {
  return Object.fromEntries(
    DELIVERY_STAGES.map((stage) => [
      stage,
      {
        totalObservations: 0,
        sampleCount: 0,
        unknownCount: 0,
        totalSignedError: 0,
      },
    ]),
  ) as Record<DeliveryStage, MutableStageAccumulator>;
}

function validateSourceName(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function finishSourceSummary(
  source: string,
  accumulators: Record<DeliveryStage, MutableStageAccumulator>,
  includedStages: readonly DeliveryStage[],
): SourceBiasSummary {
  let totalObservations = 0;
  let sampleCount = 0;
  let unknownCount = 0;
  let totalSignedError = 0;

  const stages = {} as Record<DeliveryStage, SourceStageErrorSummary>;
  for (const stage of DELIVERY_STAGES) {
    const acc = accumulators[stage];
    const stageSignedError = normalizeZero(acc.totalSignedError);
    totalObservations += acc.totalObservations;
    sampleCount += acc.sampleCount;
    unknownCount += acc.unknownCount;
    totalSignedError += stageSignedError;
    stages[stage] = {
      stage,
      totalObservations: acc.totalObservations,
      sampleCount: acc.sampleCount,
      unknownCount: acc.unknownCount,
      totalSignedError: stageSignedError,
      meanSignedError:
        acc.sampleCount === 0
          ? null
          : normalizeZero(stageSignedError / acc.sampleCount),
    };
  }

  const normalizedTotalSignedError = normalizeZero(totalSignedError);
  const observedMeanSignedError =
    sampleCount === 0
      ? null
      : normalizeZero(normalizedTotalSignedError / sampleCount);

  let adjustedMeanSignedError: number | null = null;
  if (includedStages.length > 0) {
    let stageMeanSum = 0;
    for (const stage of includedStages) {
      const mean = stages[stage].meanSignedError;
      if (mean !== null) {
        stageMeanSum += mean;
      }
    }
    adjustedMeanSignedError = normalizeZero(
      stageMeanSum / includedStages.length,
    );
  }

  return {
    source,
    totalObservations,
    sampleCount,
    unknownCount,
    totalSignedError: normalizedTotalSignedError,
    observedMeanSignedError,
    adjustedMeanSignedError,
    stages,
  };
}

/**
 * Compare signed estimation error between two supplied sources alongside an
 * equal-weight mean across delivery stages measured by both sources.
 * Reuses compareItemEstimates and DELIVERY_STAGES, keeps missing measurements
 * distinct from measured zero, and never returns context text.
 */
export function compareEstimateStageSourceBias(
  observations: readonly StageSourceObservation[],
  sources: readonly [string, string],
): StageSourceBiasReport {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }
  if (!Array.isArray(sources) || sources.length !== 2) {
    throw new TypeError("Sources must be a pair of two non-empty strings");
  }

  const leftSource = validateSourceName(sources[0], "First source");
  const rightSource = validateSourceName(sources[1], "Second source");
  if (leftSource === rightSource) {
    throw new RangeError("Sources must be distinct");
  }

  const suppliedObservations =
    observations as readonly StageSourceObservation[];

  for (const observation of suppliedObservations) {
    if (
      typeof observation !== "object" ||
      observation === null ||
      !DELIVERY_STAGES.includes(observation.stage)
    ) {
      throw new TypeError("Observation stage must be a delivery stage");
    }
  }

  const comparison = compareItemEstimates(suppliedObservations);

  const leftStages = emptyStageMap();
  const rightStages = emptyStageMap();
  let excludedObservationCount = 0;

  for (let index = 0; index < comparison.items.length; index += 1) {
    const item = comparison.items[index];
    const stage = suppliedObservations[index].stage;

    let target: MutableStageAccumulator;
    if (item.source === leftSource) {
      target = leftStages[stage];
    } else if (item.source === rightSource) {
      target = rightStages[stage];
    } else {
      excludedObservationCount += 1;
      continue;
    }

    target.totalObservations += 1;
    if (item.status === "unknown") {
      target.unknownCount += 1;
      continue;
    }

    target.sampleCount += 1;
    target.totalSignedError += item.signedError;
  }

  const includedStages: DeliveryStage[] = [];
  const missingStages: DeliveryStage[] = [];
  const stageSampleCounts = {} as StageSourceBiasReport["stageSampleCounts"];

  for (const stage of DELIVERY_STAGES) {
    const leftCount = leftStages[stage].sampleCount;
    const rightCount = rightStages[stage].sampleCount;
    stageSampleCounts[stage] = {
      left: leftCount,
      right: rightCount,
      leftUnknown: leftStages[stage].unknownCount,
      rightUnknown: rightStages[stage].unknownCount,
    };
    if (leftCount > 0 && rightCount > 0) {
      includedStages.push(stage);
    } else {
      missingStages.push(stage);
    }
  }

  const left = finishSourceSummary(leftSource, leftStages, includedStages);
  const right = finishSourceSummary(rightSource, rightStages, includedStages);
  const hasSharedEvidence = includedStages.length > 0;

  const observedDifference =
    left.observedMeanSignedError !== null &&
    right.observedMeanSignedError !== null
      ? normalizeZero(
          right.observedMeanSignedError - left.observedMeanSignedError,
        )
      : null;

  const adjustedDifference =
    left.adjustedMeanSignedError !== null &&
    right.adjustedMeanSignedError !== null
      ? normalizeZero(
          right.adjustedMeanSignedError - left.adjustedMeanSignedError,
        )
      : null;

  const directionReversed =
    observedDifference !== null &&
    adjustedDifference !== null &&
    observedDifference !== 0 &&
    adjustedDifference !== 0 &&
    Math.sign(observedDifference) !== Math.sign(adjustedDifference);

  const stageMixMayExplainDifference =
    hasSharedEvidence &&
    observedDifference !== null &&
    adjustedDifference !== null &&
    (directionReversed ||
      Math.abs(adjustedDifference) < Math.abs(observedDifference));

  return {
    sources: [leftSource, rightSource],
    includedStages,
    missingStages,
    stageSampleCounts,
    left,
    right,
    comparison: {
      observedDifference,
      adjustedDifference,
      directionReversed,
      stageMixMayExplainDifference,
    },
    hasSharedEvidence,
    excludedObservationCount,
  };
}
