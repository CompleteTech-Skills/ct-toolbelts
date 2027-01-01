import type {
  EstimateMeasurementPairingSummary,
  PairedItemEstimate,
} from "./estimate-measurement-pairing.ts";

/** Summary of typical signed and absolute error for a set of paired readings. */
export type TypicalEstimateErrorSummary = {
  pairedCount: number;
  missingCount: number;
  conflictingCount: number;
  medianSignedError: number | null;
  medianAbsoluteError: number | null;
  /** 25th and 75th percentiles of absolute error, using linear interpolation. */
  absoluteErrorMiddleHalf: {
    lowerQuartile: number;
    upperQuartile: number;
  } | null;
};

export type TypicalEstimateErrorBySourceReport = {
  overall: TypicalEstimateErrorSummary;
  sources: Array<TypicalEstimateErrorSummary & { source: string }>;
};

/**
 * Quantiles use the R-7 convention: sort values and linearly interpolate at
 * position (n - 1) * p. Thus the median of an even sample is the midpoint of
 * its two central values. Statistics are computed from individual paired
 * observations, including for the pooled overall result. Context is omitted.
 */
function quantile(sorted: readonly number[], probability: number): number {
  const position = (sorted.length - 1) * probability;
  const lowerIndex = Math.floor(position);
  const fraction = position - lowerIndex;
  const lower = sorted[lowerIndex]!;
  const upper = sorted[Math.min(lowerIndex + 1, sorted.length - 1)]!;
  const value = lower + (upper - lower) * fraction;
  return value === 0 ? 0 : value;
}

function summarize(
  paired: readonly PairedItemEstimate[],
  missingCount: number,
  conflictingCount: number,
): TypicalEstimateErrorSummary {
  if (paired.length === 0) {
    return {
      pairedCount: 0,
      missingCount,
      conflictingCount,
      medianSignedError: null,
      medianAbsoluteError: null,
      absoluteErrorMiddleHalf: null,
    };
  }

  const signed = paired.map((item) => item.signedError).sort((a, b) => a - b);
  const absolute = paired
    .map((item) => item.absoluteError)
    .sort((a, b) => a - b);
  return {
    pairedCount: paired.length,
    missingCount,
    conflictingCount,
    medianSignedError: quantile(signed, 0.5),
    medianAbsoluteError: quantile(absolute, 0.5),
    absoluteErrorMiddleHalf: {
      lowerQuartile: quantile(absolute, 0.25),
      upperQuartile: quantile(absolute, 0.75),
    },
  };
}

/** Summarize a pairing result by source and across all individual pairs. */
export function reportTypicalEstimateErrorBySource(
  pairing: EstimateMeasurementPairingSummary,
): TypicalEstimateErrorBySourceReport {
  const groups = new Map<
    string,
    {
      paired: PairedItemEstimate[];
      missingCount: number;
      conflictingCount: number;
    }
  >();
  const groupFor = (source: string) => {
    let group = groups.get(source);
    if (!group) {
      group = { paired: [], missingCount: 0, conflictingCount: 0 };
      groups.set(source, group);
    }
    return group;
  };

  const pooled: PairedItemEstimate[] = [];
  let missingCount = 0;
  let conflictingCount = 0;
  for (const item of pairing.items) {
    const group = groupFor(item.source);
    if (item.status === "paired") {
      group.paired.push(item);
      pooled.push(item);
    } else if (item.status !== "conflict") {
      group.missingCount += 1;
      missingCount += 1;
    }
  }
  for (const conflict of pairing.conflicts) {
    groupFor(conflict.source).conflictingCount += 1;
    conflictingCount += 1;
  }

  return {
    overall: summarize(pooled, missingCount, conflictingCount),
    sources: [...groups.entries()]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([source, group]) => ({
        source,
        ...summarize(group.paired, group.missingCount, group.conflictingCount),
      })),
  };
}
