import { compareItemEstimates } from "./item-estimate-comparison.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

export const DELIVERY_STAGES = [
  "skill-summary",
  "expanded-skill",
  "tool-definition",
  "partial-lookup",
] as const;

export type DeliveryStage = (typeof DELIVERY_STAGES)[number];

/** One supplied estimate observation and the stage where its text was delivered. */
export type DeliveryStageObservation = Omit<ItemSizeObservation, "source"> & {
  stage: DeliveryStage;
};

/** Pooled error and measurement coverage for one delivery stage or the full sample. */
export type DeliveryStageErrorSummary = {
  totalObservations: number;
  sampleCount: number;
  unknownCount: number;
  /** Measured observations divided by all observations, or null for an empty group. */
  sampleCoverage: number | null;
  totalMeasuredTokens: number;
  totalAbsoluteError: number;
  totalSignedError: number;
  /** Total absolute error divided by measured tokens, or null when measured tokens are zero. */
  absoluteErrorRatio: number | null;
  /** Total signed error divided by measured tokens, or null when measured tokens are zero. */
  signedBias: number | null;
};

export type EstimateErrorByDeliveryStageReport = {
  stages: Record<DeliveryStage, DeliveryStageErrorSummary>;
  overall: DeliveryStageErrorSummary;
};

type MutableSummary = {
  totalObservations: number;
  sampleCount: number;
  unknownCount: number;
  totalMeasuredTokens: number;
  totalAbsoluteError: number;
  totalSignedError: number;
};

function emptySummary(): MutableSummary {
  return {
    totalObservations: 0,
    sampleCount: 0,
    unknownCount: 0,
    totalMeasuredTokens: 0,
    totalAbsoluteError: 0,
    totalSignedError: 0,
  };
}

function finishSummary(value: MutableSummary): DeliveryStageErrorSummary {
  return {
    ...value,
    sampleCoverage:
      value.totalObservations === 0
        ? null
        : value.sampleCount / value.totalObservations,
    absoluteErrorRatio:
      value.totalMeasuredTokens === 0
        ? null
        : value.totalAbsoluteError / value.totalMeasuredTokens,
    signedBias:
      value.totalMeasuredTokens === 0
        ? null
        : value.totalSignedError / value.totalMeasuredTokens,
  };
}

/** Compare supplied observations by delivery stage without returning context text. */
export function reportEstimateErrorsByDeliveryStage(
  observations: readonly DeliveryStageObservation[],
): EstimateErrorByDeliveryStageReport {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }
  const suppliedObservations =
    observations as readonly DeliveryStageObservation[];

  const stageTotals = Object.fromEntries(
    DELIVERY_STAGES.map((stage) => [stage, emptySummary()]),
  ) as Record<DeliveryStage, MutableSummary>;
  const comparison = compareItemEstimates(
    suppliedObservations.map((observation) => {
      if (
        typeof observation !== "object" ||
        observation === null ||
        !DELIVERY_STAGES.includes(observation.stage)
      ) {
        throw new TypeError("Observation stage must be a delivery stage");
      }
      return { ...observation, source: observation.stage };
    }),
  );
  const overall = emptySummary();

  comparison.items.forEach((item, index) => {
    const stage = suppliedObservations[index].stage;
    const values = stageTotals[stage];
    values.totalObservations += 1;
    overall.totalObservations += 1;
    if (item.status === "unknown") {
      values.unknownCount += 1;
      overall.unknownCount += 1;
      return;
    }
    for (const target of [values, overall]) {
      target.sampleCount += 1;
      target.totalMeasuredTokens += item.measuredTokens;
      target.totalAbsoluteError += item.absoluteError;
      target.totalSignedError += item.signedError;
    }
  });

  const stages = Object.fromEntries(
    DELIVERY_STAGES.map((stage) => [stage, finishSummary(stageTotals[stage])]),
  ) as Record<DeliveryStage, DeliveryStageErrorSummary>;
  return { stages, overall: finishSummary(overall) };
}
