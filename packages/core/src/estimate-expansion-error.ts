import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One supplied before or after snapshot observation for an explicit expansion trial. */
export type ExpansionObservation = ItemSizeObservation & {
  /** Explicit identifier pairing the before and after snapshots of one expansion trial. */
  trial: string;
  /** Snapshot stage within the trial. */
  stage: "before" | "after";
};

/** Per-trial comparison when both endpoints have known measured token counts. */
export type MeasuredExpansionErrorComparison = {
  trial: string;
  id: string;
  source: string;
  status: "measured";
  beforeEstimatedTokens: number;
  afterEstimatedTokens: number;
  /** afterEstimatedTokens minus beforeEstimatedTokens; negative values are preserved. */
  estimatedDeltaTokens: number;
  beforeMeasuredTokens: number;
  afterMeasuredTokens: number;
  /** afterMeasuredTokens minus beforeMeasuredTokens; negative values are preserved. */
  measuredDeltaTokens: number;
  /** estimatedDeltaTokens minus measuredDeltaTokens: positive overestimates growth, negative underestimates growth. */
  signedError: number;
  absoluteError: number;
};

/** Per-trial comparison when at least one endpoint has an unknown measured token count. */
export type UnknownExpansionErrorComparison = {
  trial: string;
  id: string;
  source: string;
  status: "unknown";
  beforeEstimatedTokens: number;
  afterEstimatedTokens: number;
  /** afterEstimatedTokens minus beforeEstimatedTokens; negative values are preserved. */
  estimatedDeltaTokens: number;
  beforeMeasuredTokens: number | null;
  afterMeasuredTokens: number | null;
  measuredDeltaTokens: null;
  signedError: null;
  absoluteError: null;
};

export type ExpansionErrorComparison =
  MeasuredExpansionErrorComparison | UnknownExpansionErrorComparison;

/** Aggregate summary of predicted vs measured expansion error across paired trials. */
export type ExpansionErrorSummary = {
  trials: ExpansionErrorComparison[];
  /** Number of trials with known measured token counts at both endpoints (including 0). */
  sampleCount: number;
  /** Number of trials with at least one unknown endpoint (null or undefined). */
  unknownCount: number;
  totalAbsoluteError: number;
  meanAbsoluteError: number | null;
};

type TrialPair = {
  trial: string;
  id: string;
  source: string;
  before?: ItemSizeObservation;
  after?: ItemSizeObservation;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Pair before and after observations by explicit trial, validate that each trial
 * has exactly one before and one after endpoint for the same source and item,
 * reuse compareItemEstimates on each complete snapshot, and compare the predicted
 * change with the measured change without returning context text.
 */
export function compareExpansionErrors(
  observations: readonly ExpansionObservation[],
): ExpansionErrorSummary {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }

  const pairs = new Map<string, TrialPair>();

  for (const observation of observations) {
    if (typeof observation !== "object" || observation === null) {
      throw new TypeError("Each observation must be an object");
    }

    const { trial, stage, id, source, context, measuredTokens } = observation;

    if (typeof trial !== "string" || trial.trim().length === 0) {
      throw new TypeError("Observation trial must be a non-empty string");
    }
    if (stage !== "before" && stage !== "after") {
      throw new TypeError('Observation stage must be "before" or "after"');
    }
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError("Observation id must be a non-empty string");
    }
    if (typeof source !== "string" || source.trim().length === 0) {
      throw new TypeError("Observation source must be a non-empty string");
    }
    if (typeof context !== "string") {
      throw new TypeError("Observation context must be a string");
    }

    const existing = pairs.get(trial);
    const snapshotEntry: ItemSizeObservation = {
      id,
      source,
      context,
      measuredTokens,
    };

    if (existing === undefined) {
      const pair: TrialPair =
        stage === "before"
          ? { trial, id, source, before: snapshotEntry }
          : { trial, id, source, after: snapshotEntry };
      pairs.set(trial, pair);
      continue;
    }

    const existingEndpoint =
      stage === "before" ? existing.before : existing.after;
    if (existingEndpoint !== undefined) {
      throw new RangeError(
        `Duplicate "${stage}" endpoint for trial "${trial}"`,
      );
    }
    if (existing.id !== id) {
      throw new RangeError(
        `Mismatched item id between endpoints for trial "${trial}"`,
      );
    }
    if (existing.source !== source) {
      throw new RangeError(
        `Mismatched source between endpoints for trial "${trial}"`,
      );
    }

    if (stage === "before") {
      existing.before = snapshotEntry;
    } else {
      existing.after = snapshotEntry;
    }
  }

  const orderedPairs: TrialPair[] = [];
  const beforeSnapshot: ItemSizeObservation[] = [];
  const afterSnapshot: ItemSizeObservation[] = [];

  for (const pair of pairs.values()) {
    if (pair.before === undefined) {
      throw new RangeError(
        `Missing "before" endpoint for trial "${pair.trial}"`,
      );
    }
    if (pair.after === undefined) {
      throw new RangeError(
        `Missing "after" endpoint for trial "${pair.trial}"`,
      );
    }
    orderedPairs.push(pair);
    beforeSnapshot.push(pair.before);
    afterSnapshot.push(pair.after);
  }

  const beforeSummary = compareItemEstimates(beforeSnapshot);
  const afterSummary = compareItemEstimates(afterSnapshot);

  const trials: ExpansionErrorComparison[] = [];
  let sampleCount = 0;
  let unknownCount = 0;
  let totalAbsoluteError = 0;

  for (let i = 0; i < orderedPairs.length; i += 1) {
    const pair = orderedPairs[i];
    const beforeItem = beforeSummary.items[i];
    const afterItem = afterSummary.items[i];
    const estimatedDeltaTokens = normalizeZero(
      afterItem.estimatedTokens - beforeItem.estimatedTokens,
    );

    if (beforeItem.status === "unknown" || afterItem.status === "unknown") {
      unknownCount += 1;
      trials.push({
        trial: pair.trial,
        id: pair.id,
        source: pair.source,
        status: "unknown",
        beforeEstimatedTokens: beforeItem.estimatedTokens,
        afterEstimatedTokens: afterItem.estimatedTokens,
        estimatedDeltaTokens,
        beforeMeasuredTokens: beforeItem.measuredTokens,
        afterMeasuredTokens: afterItem.measuredTokens,
        measuredDeltaTokens: null,
        signedError: null,
        absoluteError: null,
      });
      continue;
    }

    const measuredDeltaTokens = normalizeZero(
      afterItem.measuredTokens - beforeItem.measuredTokens,
    );
    if (
      measuredDeltaTokens < 0
        ? estimatedDeltaTokens > Number.MAX_SAFE_INTEGER + measuredDeltaTokens
        : measuredDeltaTokens > 0 &&
          estimatedDeltaTokens < Number.MIN_SAFE_INTEGER + measuredDeltaTokens
    ) {
      throw new RangeError(
        "Expansion signed error exceeds safe integer precision",
      );
    }
    const signedError = normalizeZero(
      estimatedDeltaTokens - measuredDeltaTokens,
    );
    const absoluteError = Math.abs(signedError);

    if (absoluteError > Number.MAX_SAFE_INTEGER - totalAbsoluteError) {
      throw new RangeError(
        "Aggregate absolute error exceeds safe integer precision",
      );
    }

    sampleCount += 1;
    totalAbsoluteError += absoluteError;
    trials.push({
      trial: pair.trial,
      id: pair.id,
      source: pair.source,
      status: "measured",
      beforeEstimatedTokens: beforeItem.estimatedTokens,
      afterEstimatedTokens: afterItem.estimatedTokens,
      estimatedDeltaTokens,
      beforeMeasuredTokens: beforeItem.measuredTokens,
      afterMeasuredTokens: afterItem.measuredTokens,
      measuredDeltaTokens,
      signedError,
      absoluteError,
    });
  }

  return {
    trials,
    sampleCount,
    unknownCount,
    totalAbsoluteError,
    meanAbsoluteError:
      sampleCount === 0 ? null : totalAbsoluteError / sampleCount,
  };
}
