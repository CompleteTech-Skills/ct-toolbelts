import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One endpoint in a before/after measurement of a particular item revision. */
export type PairedIncrementObservation = ItemSizeObservation & {
  trial: string;
  revision: string;
  stage: "before" | "after";
};

type PairBase = {
  trial: string;
  id: string;
  revision: string;
  source: string;
  beforeEstimatedTokens: number;
  afterEstimatedTokens: number;
  estimatedDeltaTokens: number;
};

/** Complete pair with measured counts at both endpoints. */
export type MeasuredPairedIncrementError = PairBase & {
  status: "measured";
  beforeMeasuredTokens: number;
  afterMeasuredTokens: number;
  measuredDeltaTokens: number;
  /** Estimated growth minus measured growth. Positive means overestimated growth. */
  signedError: number;
  absoluteError: number;
};

/** Complete pair with an unknown measurement at one or both endpoints. */
export type UnknownPairedIncrementError = PairBase & {
  status: "unknown-measurement";
  beforeMeasuredTokens: number | null;
  afterMeasuredTokens: number | null;
  measuredDeltaTokens: null;
  signedError: null;
  absoluteError: null;
};

/** Pair with one endpoint absent from the supplied observations. */
export type IncompletePairedIncrement = {
  trial: string;
  id: string;
  revision: string;
  source: string;
  presentStage: "before" | "after";
  missingStage: "before" | "after";
  presentEstimatedTokens: number;
  presentMeasuredTokens: number | null;
};

export type PairedIncrementErrorReport = {
  measured: MeasuredPairedIncrementError[];
  unknownMeasurements: UnknownPairedIncrementError[];
  incomplete: IncompletePairedIncrement[];
  sampleCount: number;
  unknownMeasurementCount: number;
  incompleteCount: number;
  totalAbsoluteError: number;
  meanAbsoluteError: number | null;
};

type Pair = {
  trial: string;
  id: string;
  revision: string;
  source: string;
  before?: ItemSizeObservation;
  after?: ItemSizeObservation;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Compare the change in whole-item estimates with the supplied token-count
 * change. Pairs are identified by trial and must retain the same item ID,
 * revision, and source at both endpoints. Returned data never contains text.
 */
export function comparePairedIncrementErrors(
  observations: readonly PairedIncrementObservation[],
): PairedIncrementErrorReport {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }

  const pairs = new Map<string, Pair>();
  const snapshot: ItemSizeObservation[] = [];
  const trialOrder: string[] = [];

  for (const observation of observations) {
    if (typeof observation !== "object" || observation === null) {
      throw new TypeError("Each observation must be an object");
    }
    const { trial, stage, id, revision, source, context, measuredTokens } =
      observation;
    if (typeof trial !== "string" || trial.trim().length === 0) {
      throw new TypeError("Observation trial must be a non-empty string");
    }
    if (stage !== "before" && stage !== "after") {
      throw new TypeError('Observation stage must be "before" or "after"');
    }
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError("Observation id must be a non-empty string");
    }
    if (typeof revision !== "string" || revision.trim().length === 0) {
      throw new TypeError("Observation revision must be a non-empty string");
    }
    if (typeof source !== "string" || source.trim().length === 0) {
      throw new TypeError("Observation source must be a non-empty string");
    }

    const entry: ItemSizeObservation = { id, source, context, measuredTokens };
    const pair = pairs.get(trial);
    if (pair === undefined) {
      const firstPair: Pair = { trial, id, revision, source };
      if (stage === "before") {
        firstPair.before = entry;
      } else {
        firstPair.after = entry;
      }
      pairs.set(trial, firstPair);
      trialOrder.push(trial);
      snapshot.push(entry);
      continue;
    }
    const existingEndpoint = stage === "before" ? pair.before : pair.after;
    if (existingEndpoint !== undefined) {
      throw new RangeError(
        `Duplicate "${stage}" endpoint for trial "${trial}"`,
      );
    }
    if (pair.id !== id) {
      throw new RangeError(
        `Mismatched item id between endpoints for trial "${trial}"`,
      );
    }
    if (pair.revision !== revision) {
      throw new RangeError(
        `Mismatched revision between endpoints for trial "${trial}"`,
      );
    }
    if (pair.source !== source) {
      throw new RangeError(
        `Mismatched source between endpoints for trial "${trial}"`,
      );
    }
    if (stage === "before") {
      pair.before = entry;
    } else {
      pair.after = entry;
    }
    snapshot.push(entry);
  }

  const comparisons = compareItemEstimates(snapshot).items;
  const comparisonByEndpoint = new Map<
    ItemSizeObservation,
    (typeof comparisons)[number]
  >();
  for (let index = 0; index < snapshot.length; index += 1) {
    comparisonByEndpoint.set(snapshot[index], comparisons[index]);
  }

  const measured: MeasuredPairedIncrementError[] = [];
  const unknownMeasurements: UnknownPairedIncrementError[] = [];
  const incomplete: IncompletePairedIncrement[] = [];
  let totalAbsoluteError = 0;

  for (const trial of trialOrder) {
    const pair = pairs.get(trial)!;
    const present = pair.before ?? pair.after!;
    const presentStage = pair.before === undefined ? "after" : "before";
    const presentComparison = comparisonByEndpoint.get(present)!;
    if (pair.before === undefined || pair.after === undefined) {
      incomplete.push({
        trial,
        id: pair.id,
        revision: pair.revision,
        source: pair.source,
        presentStage,
        missingStage: presentStage === "before" ? "after" : "before",
        presentEstimatedTokens: presentComparison.estimatedTokens,
        presentMeasuredTokens: presentComparison.measuredTokens,
      });
      continue;
    }

    const before = comparisonByEndpoint.get(pair.before)!;
    const after = comparisonByEndpoint.get(pair.after)!;
    const estimatedDeltaTokens = normalizeZero(
      after.estimatedTokens - before.estimatedTokens,
    );
    if (before.status === "unknown" || after.status === "unknown") {
      unknownMeasurements.push({
        trial,
        id: pair.id,
        revision: pair.revision,
        source: pair.source,
        status: "unknown-measurement",
        beforeEstimatedTokens: before.estimatedTokens,
        afterEstimatedTokens: after.estimatedTokens,
        estimatedDeltaTokens,
        beforeMeasuredTokens: before.measuredTokens,
        afterMeasuredTokens: after.measuredTokens,
        measuredDeltaTokens: null,
        signedError: null,
        absoluteError: null,
      });
      continue;
    }

    const measuredDeltaTokens = normalizeZero(
      after.measuredTokens - before.measuredTokens,
    );
    const signedError = normalizeZero(
      estimatedDeltaTokens - measuredDeltaTokens,
    );
    const absoluteError = Math.abs(signedError);
    totalAbsoluteError += absoluteError;
    measured.push({
      trial,
      id: pair.id,
      revision: pair.revision,
      source: pair.source,
      status: "measured",
      beforeEstimatedTokens: before.estimatedTokens,
      afterEstimatedTokens: after.estimatedTokens,
      estimatedDeltaTokens,
      beforeMeasuredTokens: before.measuredTokens,
      afterMeasuredTokens: after.measuredTokens,
      measuredDeltaTokens,
      signedError,
      absoluteError,
    });
  }

  return {
    measured,
    unknownMeasurements,
    incomplete,
    sampleCount: measured.length,
    unknownMeasurementCount: unknownMeasurements.length,
    incompleteCount: incomplete.length,
    totalAbsoluteError,
    meanAbsoluteError:
      measured.length === 0 ? null : totalAbsoluteError / measured.length,
  };
}
