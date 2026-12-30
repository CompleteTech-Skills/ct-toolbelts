import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type BalancedEstimateMiss = {
  id: string;
  signedError: number;
  absoluteError: number;
};

export type BalancedEstimateErrorSummary = {
  paired: {
    itemCount: number;
    estimatedTokens: number;
    measuredTokens: number;
    /** Sum of estimate minus measurement; positive means net overestimate. */
    netError: number;
    /** Sum of positive per-item errors. */
    overestimatedTokens: number;
    /** Magnitude of the sum of negative per-item errors. */
    underestimatedTokens: number;
  };
  /** Estimates for observations without a measured token count. */
  unmeasured: {
    itemCount: number;
    estimatedTokens: number;
  };
  /** All measured items tied for the largest absolute error, in input order. */
  largestAbsoluteMisses: BalancedEstimateMiss[];
};

/**
 * Summarize paired estimates without returning supplied context text. Unknown
 * measurements contribute only to unmeasured coverage, never paired totals.
 */
export function summarizeBalancedEstimateErrors(
  observations: readonly ItemSizeObservation[],
): BalancedEstimateErrorSummary {
  const comparison = compareItemEstimates(observations);
  let estimatedTokens = 0;
  let measuredTokens = 0;
  let overestimatedTokens = 0;
  let underestimatedTokens = 0;
  let unmeasuredEstimatedTokens = 0;
  let largestAbsoluteError = 0;
  const largestAbsoluteMisses: BalancedEstimateMiss[] = [];

  for (const item of comparison.items) {
    if (item.status === "unknown") {
      unmeasuredEstimatedTokens += item.estimatedTokens;
      continue;
    }

    estimatedTokens += item.estimatedTokens;
    measuredTokens += item.measuredTokens;
    if (item.signedError > 0) overestimatedTokens += item.signedError;
    if (item.signedError < 0) underestimatedTokens += -item.signedError;

    if (item.absoluteError > largestAbsoluteError) {
      largestAbsoluteError = item.absoluteError;
      largestAbsoluteMisses.length = 0;
      largestAbsoluteMisses.push({
        id: item.id,
        signedError: item.signedError,
        absoluteError: item.absoluteError,
      });
    } else if (
      item.absoluteError === largestAbsoluteError &&
      item.absoluteError > 0
    ) {
      largestAbsoluteMisses.push({
        id: item.id,
        signedError: item.signedError,
        absoluteError: item.absoluteError,
      });
    }
  }

  return {
    paired: {
      itemCount: comparison.sampleCount,
      estimatedTokens,
      measuredTokens,
      netError: estimatedTokens - measuredTokens,
      overestimatedTokens,
      underestimatedTokens,
    },
    unmeasured: {
      itemCount: comparison.unknownCount,
      estimatedTokens: unmeasuredEstimatedTokens,
    },
    largestAbsoluteMisses,
  };
}
