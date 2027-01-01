import { estimateItemSize } from "./item-size.ts";
import { compareEstimateRevisionDeltas } from "./estimate-revision-deltas.ts";
import { compareItemEstimates } from "./item-estimate-comparison.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

export type EstimateStage = "summary" | "full";

/** A measured or synthetic observation at one delivery stage. */
export type EstimateStageObservation = ItemSizeObservation & {
  sample: string;
  stage: EstimateStage;
};

type PairIdentity = { sample: string; id: string; source: string };

/** Prefix extension with both readings present, including a measured zero. */
export type EstimateStageExpansion = PairIdentity & {
  summaryEstimatedTokens: number;
  fullEstimatedTokens: number;
  appendedEstimatedTokens: number;
  /** (full estimate - summary estimate) - estimate of appended text. */
  roundingDifference: number;
  summaryMeasuredTokens: number;
  fullMeasuredTokens: number;
  measuredDeltaTokens: number;
  /** Estimated growth minus the paired measured growth. */
  estimateError: number;
};

export type EstimateStageMissingReading = PairIdentity & {
  summaryEstimatedTokens: number;
  fullEstimatedTokens: number;
  appendedEstimatedTokens: number;
  roundingDifference: number;
  summaryMeasuredTokens: number | null;
  fullMeasuredTokens: number | null;
};

export type EstimateStageUnpaired = PairIdentity & {
  presentStage: EstimateStage;
};

export type EstimateStageRoundingReport = {
  expansions: EstimateStageExpansion[];
  replacements: PairIdentity[];
  unchanged: PairIdentity[];
  incomplete: EstimateStageUnpaired[];
  missingReadings: EstimateStageMissingReading[];
  counts: {
    expansionCount: number;
    replacementCount: number;
    unchangedCount: number;
    incompleteCount: number;
    missingReadingCount: number;
  };
  totalRoundingDifference: number;
  totalAbsoluteEstimateError: number;
};

type Pair = PairIdentity & {
  summary?: ItemSizeObservation;
  full?: ItemSizeObservation;
};

/**
 * Compare summary and full text observations paired explicitly by sample, item,
 * and source. Only strict prefix extensions get a rounding contribution. Text
 * is used transiently for comparison and is never included in the report.
 */
export function reportEstimateErrorByRoundingPhase(
  observations: readonly EstimateStageObservation[],
): EstimateStageRoundingReport {
  if (!Array.isArray(observations))
    throw new TypeError("Observations must be an array");
  compareItemEstimates(observations);

  const pairs = new Map<string, Pair>();
  for (const observation of observations) {
    if (typeof observation !== "object" || observation === null) {
      throw new TypeError("Each observation must be an object");
    }
    const { sample, stage, id, source, context, measuredTokens } = observation;
    for (const [name, value] of [
      ["sample", sample],
      ["id", id],
      ["source", source],
    ] as const) {
      if (typeof value !== "string" || value.trim().length === 0) {
        throw new TypeError(`Observation ${name} must be a non-empty string`);
      }
    }
    if (stage !== "summary" && stage !== "full") {
      throw new TypeError('Observation stage must be "summary" or "full"');
    }
    if (typeof context !== "string")
      throw new TypeError("Observation context must be a string");
    const item: ItemSizeObservation = { id, source, context, measuredTokens };
    const key = JSON.stringify([sample, id, source]);
    let pair = pairs.get(key);
    if (pair === undefined) {
      pair = { sample, id, source };
      pairs.set(key, pair);
    }
    if (stage === "summary") {
      if (pair.summary !== undefined)
        throw new RangeError(
          'Duplicate "summary" observation for sample/item/source',
        );
      pair.summary = item;
    } else {
      if (pair.full !== undefined)
        throw new RangeError(
          'Duplicate "full" observation for sample/item/source',
        );
      pair.full = item;
    }
  }

  const expansions: EstimateStageExpansion[] = [];
  const replacements: PairIdentity[] = [];
  const unchanged: PairIdentity[] = [];
  const incomplete: EstimateStageUnpaired[] = [];
  const missingReadings: EstimateStageMissingReading[] = [];
  let totalRoundingDifference = 0;
  let totalAbsoluteEstimateError = 0;

  for (const pair of pairs.values()) {
    const identity = { sample: pair.sample, id: pair.id, source: pair.source };
    if (pair.summary === undefined || pair.full === undefined) {
      incomplete.push({
        ...identity,
        presentStage: pair.summary === undefined ? "full" : "summary",
      });
      continue;
    }
    if (!pair.full.context.startsWith(pair.summary.context)) {
      replacements.push(identity);
      continue;
    }
    if (pair.full.context.length === pair.summary.context.length) {
      unchanged.push(identity);
      continue;
    }

    const summaryEstimatedTokens = estimateItemSize(pair.summary.context);
    const fullEstimatedTokens = estimateItemSize(pair.full.context);
    const appendedEstimatedTokens = estimateItemSize(
      pair.full.context.slice(pair.summary.context.length),
    );
    const roundingDifference =
      fullEstimatedTokens - summaryEstimatedTokens - appendedEstimatedTokens;
    totalRoundingDifference += roundingDifference;

    const revision = compareEstimateRevisionDeltas([pair.summary], [pair.full]);
    const common = {
      ...identity,
      summaryEstimatedTokens,
      fullEstimatedTokens,
      appendedEstimatedTokens,
      roundingDifference,
    };
    if (revision.missingMeasurements.length > 0) {
      missingReadings.push({
        ...common,
        summaryMeasuredTokens: pair.summary.measuredTokens ?? null,
        fullMeasuredTokens: pair.full.measuredTokens ?? null,
      });
      continue;
    }
    const measured = revision.measured[0];
    totalAbsoluteEstimateError += measured.absoluteDifference;
    expansions.push({
      ...common,
      summaryMeasuredTokens: measured.beforeMeasuredTokens,
      fullMeasuredTokens: measured.afterMeasuredTokens,
      measuredDeltaTokens: measured.observedDeltaTokens,
      estimateError: measured.signedDifference,
    });
  }

  return {
    expansions,
    replacements,
    unchanged,
    incomplete,
    missingReadings,
    counts: {
      expansionCount: expansions.length,
      replacementCount: replacements.length,
      unchangedCount: unchanged.length,
      incompleteCount: incomplete.length,
      missingReadingCount: missingReadings.length,
    },
    totalRoundingDifference,
    totalAbsoluteEstimateError,
  };
}
