import { summarizeBalancedEstimateErrors } from "./estimate-balanced-errors.ts";
import { reportEstimateErrorsBySource } from "./estimate-errors-by-source.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

/** Signed-error and within-source cancellation summary for one source. */
export type SourceSignedErrorBalance = {
  source: string;
  /** Number of observations with a known measured token count (including 0). */
  sampleCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  unknownCount: number;
  /** Sum of positive per-item signed errors within this source. */
  overestimatedTokens: number;
  /** Magnitude of the sum of negative per-item signed errors within this source. */
  underestimatedTokens: number;
  /** Sum of (estimatedTokens - measuredTokens) across measured items in this source. */
  netError: number;
  /** Sum of |estimatedTokens - measuredTokens| across measured items in this source. */
  totalAbsoluteError: number;
  /**
   * Absolute error cancelled by opposite-signed items inside this source:
   * totalAbsoluteError - |netError|.
   */
  withinSourceCancelledError: number;
};

/**
 * Aggregate signed-error balance separating within-source cancellation from
 * cancellation introduced only when combining sources.
 */
export type EstimateSignedErrorBalanceReport = {
  sampleCount: number;
  unknownCount: number;
  estimatedTokens: number;
  measuredTokens: number;
  unmeasuredEstimatedTokens: number;
  /** Sum of positive per-item signed errors across all measured observations. */
  overestimatedTokens: number;
  /** Magnitude of the sum of negative per-item signed errors across all measured observations. */
  underestimatedTokens: number;
  /** Sum of (estimatedTokens - measuredTokens); positive means net overestimate. */
  netError: number;
  /** Sum of |estimatedTokens - measuredTokens| across all measured observations. */
  totalAbsoluteError: number;
  /** Sum of |source.netError| across sources before cross-source cancellation. */
  sourceNetAbsoluteErrorSum: number;
  /** Sum of within-source cancelled absolute error: totalAbsoluteError - sourceNetAbsoluteErrorSum. */
  withinSourceCancelledError: number;
  /** Absolute error cancelled only when combining sources: sourceNetAbsoluteErrorSum - |netError|. */
  betweenSourceCancelledError: number;
  /** Total cancelled absolute error: totalAbsoluteError - |netError|. */
  totalCancelledError: number;
  /** True when |netError| + withinSourceCancelledError + betweenSourceCancelledError === totalAbsoluteError. */
  reconciles: boolean;
  /** Per-source signed-error balance entries in deterministic code-unit order. */
  sources: SourceSignedErrorBalance[];
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Report whether an aggregate token estimate depends on opposite-signed errors
 * within individual sources or across different sources. Reuses
 * reportEstimateErrorsBySource and summarizeBalancedEstimateErrors and never
 * returns supplied context text.
 */
export function summarizeEstimateSignedErrorBalance(
  observations: readonly ItemSizeObservation[],
): EstimateSignedErrorBalanceReport {
  const bySource = reportEstimateErrorsBySource(observations);
  const balanced = summarizeBalancedEstimateErrors(observations);

  const signedTotalsBySource = new Map<
    string,
    { overestimatedTokens: number; underestimatedTokens: number }
  >();

  for (const item of bySource.items) {
    if (item.status === "unknown") {
      continue;
    }

    let totals = signedTotalsBySource.get(item.source);
    if (!totals) {
      totals = { overestimatedTokens: 0, underestimatedTokens: 0 };
      signedTotalsBySource.set(item.source, totals);
    }

    if (item.signedError > 0) {
      totals.overestimatedTokens += item.signedError;
    } else if (item.signedError < 0) {
      totals.underestimatedTokens += -item.signedError;
    }
  }

  let sourceNetAbsoluteErrorSum = 0;
  let withinSourceCancelledError = 0;

  const sources: SourceSignedErrorBalance[] = bySource.sources.map((group) => {
    const totals = signedTotalsBySource.get(group.source) ?? {
      overestimatedTokens: 0,
      underestimatedTokens: 0,
    };
    const netError = normalizeZero(group.totalSignedError);
    const totalAbsoluteError = normalizeZero(group.totalAbsoluteError);
    const sourceWithinCancelled = normalizeZero(
      totalAbsoluteError - Math.abs(netError),
    );

    sourceNetAbsoluteErrorSum += Math.abs(netError);
    withinSourceCancelledError += sourceWithinCancelled;

    return {
      source: group.source,
      sampleCount: group.sampleCount,
      unknownCount: group.unknownCount,
      overestimatedTokens: normalizeZero(totals.overestimatedTokens),
      underestimatedTokens: normalizeZero(totals.underestimatedTokens),
      netError,
      totalAbsoluteError,
      withinSourceCancelledError: sourceWithinCancelled,
    };
  });

  const netError = normalizeZero(balanced.paired.netError);
  const totalAbsoluteError = normalizeZero(bySource.totalAbsoluteError);
  const normalizedSourceNetSum = normalizeZero(sourceNetAbsoluteErrorSum);
  const normalizedWithinCancelled = normalizeZero(withinSourceCancelledError);
  const betweenSourceCancelledError = normalizeZero(
    normalizedSourceNetSum - Math.abs(netError),
  );
  const totalCancelledError = normalizeZero(
    normalizedWithinCancelled + betweenSourceCancelledError,
  );
  const reconciles =
    Math.abs(netError) +
      normalizedWithinCancelled +
      betweenSourceCancelledError ===
    totalAbsoluteError;

  return {
    sampleCount: balanced.paired.itemCount,
    unknownCount: balanced.unmeasured.itemCount,
    estimatedTokens: normalizeZero(balanced.paired.estimatedTokens),
    measuredTokens: normalizeZero(balanced.paired.measuredTokens),
    unmeasuredEstimatedTokens: normalizeZero(
      balanced.unmeasured.estimatedTokens,
    ),
    overestimatedTokens: normalizeZero(balanced.paired.overestimatedTokens),
    underestimatedTokens: normalizeZero(balanced.paired.underestimatedTokens),
    netError,
    totalAbsoluteError,
    sourceNetAbsoluteErrorSum: normalizedSourceNetSum,
    withinSourceCancelledError: normalizedWithinCancelled,
    betweenSourceCancelledError,
    totalCancelledError,
    reconciles,
    sources,
  };
}
