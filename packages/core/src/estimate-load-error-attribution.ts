import {
  compareItemEstimates,
  type ItemSizeObservation,
  type MeasuredItemEstimateComparison,
} from "./item-estimate-comparison.ts";

/** High-level classification of a load's absolute estimation error state. */
export type LoadEstimateErrorStatus =
  "empty" | "unmeasured" | "exact-agreement" | "attributed";

/** Measured item ordered by descending absolute error with its share of the total. */
export type MeasuredErrorContribution = {
  id: string;
  source: string;
  estimatedTokens: number;
  measuredTokens: number;
  /** estimate minus measured: positive overestimates, negative underestimates. */
  signedError: number;
  absoluteError: number;
  /**
   * Fraction of totalAbsoluteError contributed by this item (0..1),
   * or null when totalAbsoluteError is 0 (exact agreement across measured items).
   */
  absoluteErrorShare: number | null;
  /**
   * Running cumulative fraction of totalAbsoluteError through this item (0..1),
   * or null when totalAbsoluteError is 0.
   */
  cumulativeAbsoluteErrorShare: number | null;
};

/** Unmeasured item kept visible outside the absolute-error denominator. */
export type UnmeasuredLoadItem = {
  id: string;
  source: string;
  estimatedTokens: number;
};

/** Attribution of a load's total absolute estimation error across its items. */
export type LoadEstimateErrorAttribution = {
  status: LoadEstimateErrorStatus;
  /** Number of observations with a known measured token count (including 0). */
  sampleCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  unknownCount: number;
  /** Sum of estimatedTokens across measured observations. */
  measuredEstimatedTokens: number;
  /** Sum of measuredTokens across measured observations. */
  measuredTokensTotal: number;
  /** Sum of estimatedTokens across unmeasured observations (outside the error denominator). */
  unknownEstimatedTokens: number;
  /** Sum of (estimatedTokens - measuredTokens) across measured observations. */
  netSignedError: number;
  /** Sum of |estimatedTokens - measuredTokens| across measured observations (the denominator). */
  totalAbsoluteError: number;
  /** Mean of |estimatedTokens - measuredTokens| across measured observations, or null when none. */
  meanAbsoluteError: number | null;
  /**
   * Measured items ordered by descending absoluteError with deterministic ties
   * (id, source, signedError, estimatedTokens).
   */
  contributions: MeasuredErrorContribution[];
  /**
   * Unmeasured items kept outside the error denominator, ordered deterministically
   * by descending estimatedTokens, then id and source.
   */
  unmeasured: UnmeasuredLoadItem[];
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareMeasured(
  left: MeasuredItemEstimateComparison,
  right: MeasuredItemEstimateComparison,
): number {
  return (
    right.absoluteError - left.absoluteError ||
    compareCodeUnits(left.id, right.id) ||
    compareCodeUnits(left.source, right.source) ||
    left.signedError - right.signedError ||
    left.estimatedTokens - right.estimatedTokens
  );
}

function compareUnmeasured(
  left: UnmeasuredLoadItem,
  right: UnmeasuredLoadItem,
): number {
  return (
    right.estimatedTokens - left.estimatedTokens ||
    compareCodeUnits(left.id, right.id) ||
    compareCodeUnits(left.source, right.source)
  );
}

/**
 * Attribute a load's total absolute estimation error across individual items by
 * composing compareItemEstimates. Unknown measurements remain visible outside
 * the denominator, exact agreement is distinct from an entirely unmeasured load,
 * and supplied context text is never returned.
 */
export function attributeLoadEstimateErrors(
  observations: readonly ItemSizeObservation[],
): LoadEstimateErrorAttribution {
  const comparison = compareItemEstimates(observations);

  const measured: MeasuredItemEstimateComparison[] = [];
  const unmeasured: UnmeasuredLoadItem[] = [];
  let measuredEstimatedTokens = 0;
  let measuredTokensTotal = 0;
  let unknownEstimatedTokens = 0;
  let netSignedError = 0;

  for (const item of comparison.items) {
    if (item.status === "unknown") {
      unknownEstimatedTokens += item.estimatedTokens;
      unmeasured.push({
        id: item.id,
        source: item.source,
        estimatedTokens: item.estimatedTokens,
      });
      continue;
    }

    measured.push(item);
    measuredEstimatedTokens += item.estimatedTokens;
    measuredTokensTotal += item.measuredTokens;
    netSignedError += item.signedError;
  }

  measured.sort(compareMeasured);
  unmeasured.sort(compareUnmeasured);

  let exactTotalAbsoluteError = 0n;
  for (const item of measured) {
    if (!Number.isSafeInteger(item.absoluteError)) {
      throw new RangeError(
        "Aggregate absolute error exceeds safe integer precision",
      );
    }
    exactTotalAbsoluteError += BigInt(item.absoluteError);
  }
  if (exactTotalAbsoluteError > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError(
      "Aggregate absolute error exceeds safe integer precision",
    );
  }

  const totalAbsoluteError = normalizeZero(comparison.totalAbsoluteError);
  let runningAbsoluteError = 0;

  const contributions: MeasuredErrorContribution[] = measured.map((item) => {
    if (totalAbsoluteError === 0) {
      return {
        id: item.id,
        source: item.source,
        estimatedTokens: item.estimatedTokens,
        measuredTokens: item.measuredTokens,
        signedError: item.signedError,
        absoluteError: item.absoluteError,
        absoluteErrorShare: null,
        cumulativeAbsoluteErrorShare: null,
      };
    }

    runningAbsoluteError += item.absoluteError;
    return {
      id: item.id,
      source: item.source,
      estimatedTokens: item.estimatedTokens,
      measuredTokens: item.measuredTokens,
      signedError: item.signedError,
      absoluteError: item.absoluteError,
      absoluteErrorShare: item.absoluteError / totalAbsoluteError,
      cumulativeAbsoluteErrorShare: runningAbsoluteError / totalAbsoluteError,
    };
  });

  let status: LoadEstimateErrorStatus;
  if (comparison.items.length === 0) {
    status = "empty";
  } else if (comparison.sampleCount === 0) {
    status = "unmeasured";
  } else if (totalAbsoluteError === 0) {
    status = "exact-agreement";
  } else {
    status = "attributed";
  }

  return {
    status,
    sampleCount: comparison.sampleCount,
    unknownCount: comparison.unknownCount,
    measuredEstimatedTokens,
    measuredTokensTotal,
    unknownEstimatedTokens,
    netSignedError: normalizeZero(netSignedError),
    totalAbsoluteError,
    meanAbsoluteError:
      comparison.meanAbsoluteError === null
        ? null
        : normalizeZero(comparison.meanAbsoluteError),
    contributions,
    unmeasured,
  };
}
