import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";
import { calculateLoadScore, type LoadScore } from "./load-score.ts";

/** Input for comparing estimated and measured load scores across one batch. */
export type EstimateLevelComparisonInput = {
  /** Distinct item observations to score together. */
  observations: readonly ItemSizeObservation[];
  /** Common known context window size shared by the batch (positive finite number). */
  contextWindow: number;
};

/** Comparison result when every observation has a known measured token count. */
export type CompleteEstimateLevelComparison = {
  status: "complete";
  contextWindow: number;
  items: ItemEstimateComparison[];
  sampleCount: number;
  unknownCount: 0;
  estimatedTokens: number;
  measuredTokens: number;
  /** estimatedTokens minus measuredTokens: positive overestimates, negative underestimates. */
  signedTotalError: number;
  totalAbsoluteError: number;
  meanAbsoluteError: number | null;
  estimated: LoadScore;
  measured: LoadScore;
  levelDiffers: boolean;
};

/** Comparison result when at least one observation is missing a measured token count. */
export type IncompleteEstimateLevelComparison = {
  status: "incomplete";
  contextWindow: number;
  items: ItemEstimateComparison[];
  sampleCount: number;
  unknownCount: number;
  estimatedTokens: number;
  measuredTokens: null;
  signedTotalError: null;
  totalAbsoluteError: number;
  meanAbsoluteError: number | null;
  estimated: LoadScore;
  measured: null;
  levelDiffers: null;
};

export type EstimateLevelComparison =
  CompleteEstimateLevelComparison | IncompleteEstimateLevelComparison;

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Compare load scores and warning levels produced from estimated item sizes
 * against measured token counts for one batch of distinct observations sharing
 * a known context window. Never returns context text.
 */
export function compareEstimateLevels(
  input: EstimateLevelComparisonInput,
): EstimateLevelComparison {
  if (typeof input !== "object" || input === null) {
    throw new TypeError("Input must be an object");
  }

  const { observations, contextWindow } = input;

  if (typeof contextWindow !== "number") {
    throw new TypeError("contextWindow must be a positive finite number");
  }
  if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
    throw new RangeError("contextWindow must be a positive finite number");
  }

  const comparison = compareItemEstimates(observations);

  const seenIds = new Set<string>();
  let estimatedTokens = 0;

  for (const item of comparison.items) {
    if (seenIds.has(item.id)) {
      throw new TypeError("Observation ids in a batch must be distinct");
    }
    seenIds.add(item.id);
    estimatedTokens += item.estimatedTokens;
  }

  const estimated = calculateLoadScore({
    items: comparison.items.map((item) => ({
      kind: "tool",
      tokens: item.estimatedTokens,
      loaded: true,
    })),
    totalContext: contextWindow,
  });

  if (comparison.unknownCount > 0) {
    return {
      status: "incomplete",
      contextWindow,
      items: comparison.items,
      sampleCount: comparison.sampleCount,
      unknownCount: comparison.unknownCount,
      estimatedTokens: normalizeZero(estimatedTokens),
      measuredTokens: null,
      signedTotalError: null,
      totalAbsoluteError: comparison.totalAbsoluteError,
      meanAbsoluteError: comparison.meanAbsoluteError,
      estimated,
      measured: null,
      levelDiffers: null,
    };
  }

  let measuredTokens = 0;
  const measuredItems = comparison.items.map((item) => {
    const tokens = item.measuredTokens as number;
    measuredTokens += tokens;
    return {
      kind: "tool" as const,
      tokens,
      loaded: true,
    };
  });

  const measured = calculateLoadScore({
    items: measuredItems,
    totalContext: contextWindow,
  });

  const normalizedEstimated = normalizeZero(estimatedTokens);
  const normalizedMeasured = normalizeZero(measuredTokens);

  return {
    status: "complete",
    contextWindow,
    items: comparison.items,
    sampleCount: comparison.sampleCount,
    unknownCount: 0,
    estimatedTokens: normalizedEstimated,
    measuredTokens: normalizedMeasured,
    signedTotalError: normalizeZero(normalizedEstimated - normalizedMeasured),
    totalAbsoluteError: comparison.totalAbsoluteError,
    meanAbsoluteError: comparison.meanAbsoluteError,
    estimated,
    measured,
    levelDiffers: estimated.level !== measured.level,
  };
}
