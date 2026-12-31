import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One measured item and the cumulative estimate drift after adding it. */
export type RunningEstimateErrorPoint = {
  id: string;
  estimatedTokens: number;
  measuredTokens: number;
  cumulativeEstimatedTokens: number;
  cumulativeMeasuredTokens: number;
  /** Cumulative estimate minus measurement; positive is overestimate. */
  signedDifference: number;
};

/** One uninterrupted run of measured additions within a source series. */
export type MeasuredEstimateErrorStretch = {
  points: RunningEstimateErrorPoint[];
  finalSignedDifference: number;
};

/** First item at which a positive or negative cumulative drift was reached. */
export type RunningEstimateErrorPeak = {
  id: string;
  /** Magnitude of the cumulative overestimate or underestimate. */
  tokens: number;
  signedDifference: number;
  /** Zero-based position of the measured stretch in this source. */
  stretchIndex: number;
  /** Zero-based position of the item within that stretch. */
  itemIndex: number;
};

/** Running error report for one source, with unknown observations separating stretches. */
export type EstimateRunningErrorSeries = {
  source: string;
  evidence: "fixture" | "supplied-measurements";
  stretches: MeasuredEstimateErrorStretch[];
  largestCumulativeOverestimate: RunningEstimateErrorPeak | null;
  largestCumulativeUnderestimate: RunningEstimateErrorPeak | null;
  /** Null when the series is empty or its last observation is unknown. */
  finalSignedDifference: number | null;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Report cumulative estimate drift in ordered item additions, grouped by
 * source. Unknown measurements break a stretch and are never treated as zero.
 * Source values beginning with "synthetic:" are labelled as fixtures; their
 * results do not make a real-world accuracy claim. Context text is omitted.
 */
export function summarizeEstimateRunningErrorEnvelope(
  observations: readonly ItemSizeObservation[],
): EstimateRunningErrorSeries[] {
  const comparison = compareItemEstimates(observations);
  const bySource = new Map<string, typeof comparison.items>();

  for (const item of comparison.items) {
    let sourceItems = bySource.get(item.source);
    if (sourceItems === undefined) {
      sourceItems = [];
      bySource.set(item.source, sourceItems);
    }
    sourceItems.push(item);
  }

  return [...bySource].map(([source, items]) => {
    const stretches: MeasuredEstimateErrorStretch[] = [];
    let currentPoints: RunningEstimateErrorPoint[] = [];
    let cumulativeEstimatedTokens = 0;
    let cumulativeMeasuredTokens = 0;
    let largestCumulativeOverestimate: RunningEstimateErrorPeak | null = null;
    let largestCumulativeUnderestimate: RunningEstimateErrorPeak | null = null;

    const finishStretch = (): void => {
      if (currentPoints.length === 0) return;
      stretches.push({
        points: currentPoints,
        finalSignedDifference:
          currentPoints[currentPoints.length - 1].signedDifference,
      });
      currentPoints = [];
      cumulativeEstimatedTokens = 0;
      cumulativeMeasuredTokens = 0;
    };

    for (const item of items) {
      if (item.status === "unknown") {
        finishStretch();
        continue;
      }

      cumulativeEstimatedTokens += item.estimatedTokens;
      cumulativeMeasuredTokens += item.measuredTokens;
      const signedDifference = normalizeZero(
        cumulativeEstimatedTokens - cumulativeMeasuredTokens,
      );
      currentPoints.push({
        id: item.id,
        estimatedTokens: item.estimatedTokens,
        measuredTokens: item.measuredTokens,
        cumulativeEstimatedTokens,
        cumulativeMeasuredTokens,
        signedDifference,
      });

      if (
        signedDifference > 0 &&
        (largestCumulativeOverestimate === null ||
          signedDifference > largestCumulativeOverestimate.tokens)
      ) {
        largestCumulativeOverestimate = {
          id: item.id,
          tokens: signedDifference,
          signedDifference,
          stretchIndex: stretches.length,
          itemIndex: currentPoints.length - 1,
        };
      }
      if (
        signedDifference < 0 &&
        (largestCumulativeUnderestimate === null ||
          -signedDifference > largestCumulativeUnderestimate.tokens)
      ) {
        largestCumulativeUnderestimate = {
          id: item.id,
          tokens: -signedDifference,
          signedDifference,
          stretchIndex: stretches.length,
          itemIndex: currentPoints.length - 1,
        };
      }
    }

    const lastItem = items[items.length - 1];
    finishStretch();
    return {
      source,
      evidence: source.startsWith("synthetic:")
        ? "fixture"
        : "supplied-measurements",
      stretches,
      largestCumulativeOverestimate,
      largestCumulativeUnderestimate,
      finalSignedDifference:
        lastItem?.status === "measured"
          ? (stretches[stretches.length - 1]?.finalSignedDifference ?? null)
          : null,
    };
  });
}
