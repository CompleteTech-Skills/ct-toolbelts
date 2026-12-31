import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** One snapshot in an ordered sequence of context occupancy states. */
export type OccupancySnapshot = {
  /** Human-readable label for this snapshot step. */
  label: string;
  /** Item observations present in context at this snapshot. */
  observations: readonly ItemSizeObservation[];
};

/** High-level measurement coverage classification for a snapshot run. */
export type PeakOccupancyCoverageStatus =
  "empty" | "complete" | "partial" | "unmeasured";

/** Per-snapshot occupancy summary when every observation in the snapshot is measured. */
export type MeasuredOccupancySnapshotComparison = {
  index: number;
  label: string;
  status: "measured";
  itemCount: number;
  measuredItemCount: number;
  unknownItemCount: 0;
  estimatedTokens: number;
  measuredTokens: number;
  /** estimatedTokens minus measuredTokens: positive overestimates, negative underestimates. */
  signedError: number;
  absoluteError: number;
};

/** Per-snapshot occupancy summary when one or more observations lack a measurement. */
export type UnknownOccupancySnapshotComparison = {
  index: number;
  label: string;
  status: "unknown";
  itemCount: number;
  measuredItemCount: number;
  unknownItemCount: number;
  estimatedTokens: number;
  measuredTokens: null;
  signedError: null;
  absoluteError: null;
};

export type OccupancySnapshotComparison =
  MeasuredOccupancySnapshotComparison | UnknownOccupancySnapshotComparison;

/** Estimated peak occupancy and every snapshot position tied for it. */
export type EstimatedPeakSummary = {
  tokens: number;
  /** First 0-based snapshot index where the peak occurs. */
  firstIndex: number;
  /** First snapshot label where the peak occurs. */
  firstLabel: string;
  /** All 0-based snapshot indices tied for the peak, in sequence order. */
  indices: number[];
  /** All snapshot labels tied for the peak, in sequence order. */
  labels: string[];
};

/** Error at a single snapshot position that achieved the measured peak. */
export type MeasuredPeakErrorAtPosition = {
  index: number;
  label: string;
  estimatedTokens: number;
  measuredTokens: number;
  /** estimatedTokens minus measuredTokens at this measured peak snapshot. */
  signedError: number;
  absoluteError: number;
};

/** Measured peak occupancy, positions, and errors at each tied peak position. */
export type MeasuredPeakSummary = {
  tokens: number;
  /** First 0-based snapshot index where the measured peak occurs. */
  firstIndex: number;
  /** First snapshot label where the measured peak occurs. */
  firstLabel: string;
  /** All 0-based snapshot indices tied for the measured peak, in sequence order. */
  indices: number[];
  /** All snapshot labels tied for the measured peak, in sequence order. */
  labels: string[];
  /** Per-snapshot error at every position tied for the measured peak, in sequence order. */
  errorsAtPeak: MeasuredPeakErrorAtPosition[];
};

/** Comparison between estimated and measured peak magnitude and position. */
export type PeakComparisonSummary = {
  /** estimatedPeak.tokens minus measuredPeak.tokens. */
  peakMagnitudeSignedError: number;
  peakMagnitudeAbsoluteError: number;
  /** True when the sets of tied peak indices match exactly. */
  positionsMatch: boolean;
  /** True when estimatedPeak.firstIndex equals measuredPeak.firstIndex. */
  firstPositionMatches: boolean;
  /** True when at least one snapshot index appears in both peak sets. */
  positionsOverlap: boolean;
};

/** Peak estimated vs measured occupancy comparison without returning context text. */
export type PeakOccupancyComparison = {
  coverageStatus: PeakOccupancyCoverageStatus;
  /** True only when the run is non-empty and every snapshot is fully measured. */
  isDefinitivePeakClaim: boolean;
  snapshotCount: number;
  measuredSnapshotCount: number;
  unknownSnapshotCount: number;
  snapshots: OccupancySnapshotComparison[];
  estimatedPeak: EstimatedPeakSummary | null;
  /** Non-null only when coverageStatus === "complete". */
  measuredPeak: MeasuredPeakSummary | null;
  /** Non-null only when coverageStatus === "complete". */
  peakComparison: PeakComparisonSummary | null;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Compare peak estimated and measured occupancy across an ordered sequence of
 * supplied snapshots, reusing compareItemEstimates for per-item rounding and
 * never returning context text.
 *
 * A snapshot with any unknown observation is marked unknown (never treated as
 * measured zero). Runs with partial or missing coverage do not produce a
 * definitive measured peak claim.
 */
export function comparePeakOccupancy(
  snapshots: readonly OccupancySnapshot[],
): PeakOccupancyComparison {
  if (!Array.isArray(snapshots)) {
    throw new TypeError("Snapshots must be an array");
  }

  const results: OccupancySnapshotComparison[] = [];
  let measuredSnapshotCount = 0;
  let unknownSnapshotCount = 0;

  let estimatedMax = -Infinity;
  const estimatedPeakIndices: number[] = [];
  const estimatedPeakLabels: string[] = [];

  for (let index = 0; index < snapshots.length; index += 1) {
    const snapshot = snapshots[index];
    if (typeof snapshot !== "object" || snapshot === null) {
      throw new TypeError("Each snapshot must be an object");
    }
    const { label, observations } = snapshot;
    if (typeof label !== "string" || label.trim().length === 0) {
      throw new TypeError("Snapshot label must be a non-empty string");
    }

    const comparison = compareItemEstimates(observations);
    let estimatedTokens = 0;
    let measuredTokens = 0;

    for (const item of comparison.items) {
      estimatedTokens += item.estimatedTokens;
      if (item.status === "measured") {
        measuredTokens += item.measuredTokens;
      }
    }

    estimatedTokens = normalizeZero(estimatedTokens);

    if (estimatedTokens > estimatedMax) {
      estimatedMax = estimatedTokens;
      estimatedPeakIndices.length = 0;
      estimatedPeakLabels.length = 0;
      estimatedPeakIndices.push(index);
      estimatedPeakLabels.push(label);
    } else if (estimatedTokens === estimatedMax) {
      estimatedPeakIndices.push(index);
      estimatedPeakLabels.push(label);
    }

    if (comparison.unknownCount > 0) {
      unknownSnapshotCount += 1;
      results.push({
        index,
        label,
        status: "unknown",
        itemCount: comparison.items.length,
        measuredItemCount: comparison.sampleCount,
        unknownItemCount: comparison.unknownCount,
        estimatedTokens,
        measuredTokens: null,
        signedError: null,
        absoluteError: null,
      });
      continue;
    }

    const normalizedMeasured = normalizeZero(measuredTokens);
    const signedError = normalizeZero(estimatedTokens - normalizedMeasured);
    const absoluteError = Math.abs(signedError);

    measuredSnapshotCount += 1;
    results.push({
      index,
      label,
      status: "measured",
      itemCount: comparison.items.length,
      measuredItemCount: comparison.sampleCount,
      unknownItemCount: 0,
      estimatedTokens,
      measuredTokens: normalizedMeasured,
      signedError,
      absoluteError,
    });
  }

  const snapshotCount = results.length;
  let coverageStatus: PeakOccupancyCoverageStatus;
  if (snapshotCount === 0) {
    coverageStatus = "empty";
  } else if (unknownSnapshotCount === 0) {
    coverageStatus = "complete";
  } else if (measuredSnapshotCount === 0) {
    coverageStatus = "unmeasured";
  } else {
    coverageStatus = "partial";
  }

  const estimatedPeak: EstimatedPeakSummary | null =
    snapshotCount === 0
      ? null
      : {
          tokens: estimatedMax,
          firstIndex: estimatedPeakIndices[0],
          firstLabel: estimatedPeakLabels[0],
          indices: estimatedPeakIndices,
          labels: estimatedPeakLabels,
        };

  if (coverageStatus !== "complete") {
    return {
      coverageStatus,
      isDefinitivePeakClaim: false,
      snapshotCount,
      measuredSnapshotCount,
      unknownSnapshotCount,
      snapshots: results,
      estimatedPeak,
      measuredPeak: null,
      peakComparison: null,
    };
  }

  let measuredMax = -Infinity;
  const measuredPeakIndices: number[] = [];
  const measuredPeakLabels: string[] = [];
  const errorsAtPeak: MeasuredPeakErrorAtPosition[] = [];

  for (const snapshot of results) {
    if (snapshot.status !== "measured") {
      continue;
    }

    if (snapshot.measuredTokens > measuredMax) {
      measuredMax = snapshot.measuredTokens;
      measuredPeakIndices.length = 0;
      measuredPeakLabels.length = 0;
      errorsAtPeak.length = 0;
      measuredPeakIndices.push(snapshot.index);
      measuredPeakLabels.push(snapshot.label);
      errorsAtPeak.push({
        index: snapshot.index,
        label: snapshot.label,
        estimatedTokens: snapshot.estimatedTokens,
        measuredTokens: snapshot.measuredTokens,
        signedError: snapshot.signedError,
        absoluteError: snapshot.absoluteError,
      });
    } else if (snapshot.measuredTokens === measuredMax) {
      measuredPeakIndices.push(snapshot.index);
      measuredPeakLabels.push(snapshot.label);
      errorsAtPeak.push({
        index: snapshot.index,
        label: snapshot.label,
        estimatedTokens: snapshot.estimatedTokens,
        measuredTokens: snapshot.measuredTokens,
        signedError: snapshot.signedError,
        absoluteError: snapshot.absoluteError,
      });
    }
  }

  const measuredPeak: MeasuredPeakSummary = {
    tokens: measuredMax,
    firstIndex: measuredPeakIndices[0],
    firstLabel: measuredPeakLabels[0],
    indices: measuredPeakIndices,
    labels: measuredPeakLabels,
    errorsAtPeak,
  };

  const estimatedIndexSet = new Set(estimatedPeakIndices);
  const positionsOverlap = measuredPeakIndices.some((idx) =>
    estimatedIndexSet.has(idx),
  );
  const positionsMatch =
    estimatedPeakIndices.length === measuredPeakIndices.length &&
    estimatedPeakIndices.every((idx, i) => idx === measuredPeakIndices[i]);
  const peakMagnitudeSignedError = normalizeZero(estimatedMax - measuredMax);

  return {
    coverageStatus: "complete",
    isDefinitivePeakClaim: true,
    snapshotCount,
    measuredSnapshotCount,
    unknownSnapshotCount: 0,
    snapshots: results,
    estimatedPeak,
    measuredPeak,
    peakComparison: {
      peakMagnitudeSignedError,
      peakMagnitudeAbsoluteError: Math.abs(peakMagnitudeSignedError),
      positionsMatch,
      firstPositionMatches: estimatedPeakIndices[0] === measuredPeakIndices[0],
      positionsOverlap,
    },
  };
}
