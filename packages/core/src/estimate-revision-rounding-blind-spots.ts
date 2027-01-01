import {
  compareEstimateRevisionDeltas,
  type RevisionDeltaDirection,
} from "./estimate-revision-deltas.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

/** Whether a flat-estimate pair kept the same code-point length or moved within one bucket. */
export type FlatEstimateLengthChangeKind =
  "identical-length" | "same-bucket-length-change";

/** Summary counts and largest missed increase for one flat-estimate length category. */
export type LengthChangeBucketSummary = {
  /** Total flat-estimate paired revisions in this category (measured + missing evidence). */
  totalCount: number;
  /** Measured flat-estimate pairs in this category. */
  measuredCount: number;
  /** Flat-estimate pairs in this category missing a measured token count on at least one side. */
  missingEvidenceCount: number;
  /** Measured pairs where observed tokens increased. */
  grewCount: number;
  /** Measured pairs where observed tokens decreased. */
  shrankCount: number;
  /** Measured pairs where observed tokens did not change. */
  stayedLevelCount: number;
  /** Largest positive observed token increase, or null when no measured pair grew. */
  largestMissedIncrease: number | null;
  /** Sorted item identifiers tied for largestMissedIncrease. */
  largestMissedIncreaseIds: string[];
};

/** Measured paired revision whose character estimate stayed flat. */
export type MeasuredFlatEstimateRevision = {
  id: string;
  source: string;
  status: "measured";
  lengthChangeKind: FlatEstimateLengthChangeKind;
  estimatedTokens: number;
  beforeCodePoints: number;
  afterCodePoints: number;
  codePointDelta: number;
  beforeMeasuredTokens: number;
  afterMeasuredTokens: number;
  observedDeltaTokens: number;
  observedDirection: RevisionDeltaDirection;
  signedDifference: number;
  absoluteDifference: number;
  directionAgreed: boolean;
};

/** Paired revision with a flat character estimate missing at least one measured token count. */
export type MissingEvidenceFlatEstimateRevision = {
  id: string;
  source: string;
  status: "missing-measurement";
  lengthChangeKind: FlatEstimateLengthChangeKind;
  estimatedTokens: number;
  beforeCodePoints: number;
  afterCodePoints: number;
  codePointDelta: number;
  beforeMeasuredTokens: number | null;
  afterMeasuredTokens: number | null;
};

/** Per-source breakdown of flat-estimate paired revisions. */
export type SourceRoundingBlindSpotSummary = {
  source: string;
  flatPairCount: number;
  measuredCount: number;
  missingEvidenceCount: number;
  grewCount: number;
  shrankCount: number;
  stayedLevelCount: number;
  largestMissedIncrease: number | null;
  largestMissedIncreaseIds: string[];
  identicalLength: LengthChangeBucketSummary;
  sameBucketLengthChange: LengthChangeBucketSummary;
};

/** Analysis report for paired item revisions where the character estimate stayed flat. */
export type EstimateRevisionRoundingBlindSpotReport = {
  totalMeasuredPairs: number;
  totalMissingMeasurementPairs: number;
  beforeOnlyCount: number;
  afterOnlyCount: number;
  nonFlatMeasuredPairCount: number;
  nonFlatMissingEvidencePairCount: number;
  flatPairCount: number;
  flatMeasuredCount: number;
  flatMissingEvidenceCount: number;
  identicalLength: LengthChangeBucketSummary;
  sameBucketLengthChange: LengthChangeBucketSummary;
  sources: SourceRoundingBlindSpotSummary[];
  measured: MeasuredFlatEstimateRevision[];
  missingEvidence: MissingEvidenceFlatEstimateRevision[];
};

type MutableBucket = {
  totalCount: number;
  measuredCount: number;
  missingEvidenceCount: number;
  grewCount: number;
  shrankCount: number;
  stayedLevelCount: number;
  largestMissedIncrease: number | null;
  largestMissedIncreaseIds: string[];
};

type MutableSource = {
  source: string;
  flatPairCount: number;
  measuredCount: number;
  missingEvidenceCount: number;
  grewCount: number;
  shrankCount: number;
  stayedLevelCount: number;
  largestMissedIncrease: number | null;
  largestMissedIncreaseIds: string[];
  identicalLength: MutableBucket;
  sameBucketLengthChange: MutableBucket;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function countCodePoints(context: string): number {
  let count = 0;
  for (const _ of context) {
    count += 1;
  }
  return count;
}

function indexCodePointsBySourceAndId(
  observations: readonly ItemSizeObservation[],
): Map<string, Map<string, number>> {
  const bySource = new Map<string, Map<string, number>>();
  for (const observation of observations) {
    let byId = bySource.get(observation.source);
    if (byId === undefined) {
      byId = new Map<string, number>();
      bySource.set(observation.source, byId);
    }
    byId.set(observation.id, countCodePoints(observation.context));
  }
  return bySource;
}

function createMutableBucket(): MutableBucket {
  return {
    totalCount: 0,
    measuredCount: 0,
    missingEvidenceCount: 0,
    grewCount: 0,
    shrankCount: 0,
    stayedLevelCount: 0,
    largestMissedIncrease: null,
    largestMissedIncreaseIds: [],
  };
}

function createMutableSource(source: string): MutableSource {
  return {
    source,
    flatPairCount: 0,
    measuredCount: 0,
    missingEvidenceCount: 0,
    grewCount: 0,
    shrankCount: 0,
    stayedLevelCount: 0,
    largestMissedIncrease: null,
    largestMissedIncreaseIds: [],
    identicalLength: createMutableBucket(),
    sameBucketLengthChange: createMutableBucket(),
  };
}

function recordMissedIncrease(
  target: {
    largestMissedIncrease: number | null;
    largestMissedIncreaseIds: string[];
  },
  observedDeltaTokens: number,
  id: string,
): void {
  if (observedDeltaTokens <= 0) {
    return;
  }
  if (
    target.largestMissedIncrease === null ||
    observedDeltaTokens > target.largestMissedIncrease
  ) {
    target.largestMissedIncrease = observedDeltaTokens;
    target.largestMissedIncreaseIds = [id];
    return;
  }
  if (observedDeltaTokens === target.largestMissedIncrease) {
    target.largestMissedIncreaseIds.push(id);
  }
}

function finalizeBucket(bucket: MutableBucket): LengthChangeBucketSummary {
  return {
    totalCount: bucket.totalCount,
    measuredCount: bucket.measuredCount,
    missingEvidenceCount: bucket.missingEvidenceCount,
    grewCount: bucket.grewCount,
    shrankCount: bucket.shrankCount,
    stayedLevelCount: bucket.stayedLevelCount,
    largestMissedIncrease: bucket.largestMissedIncrease,
    largestMissedIncreaseIds: [...bucket.largestMissedIncreaseIds].sort(
      compareCodeUnits,
    ),
  };
}

/**
 * Analyze paired item revisions where the per-item character estimate stays
 * flat (estimatedDeltaTokens === 0). Uses compareEstimateRevisionDeltas for
 * pairing, validation, and delta calculation, then separates identical
 * Unicode code-point lengths from length changes within the same rounded
 * bucket. Supplied context text is omitted from the output.
 *
 * Output order is deterministic by code-unit order of (source, id).
 */
export function analyzeEstimateRevisionRoundingBlindSpots(
  before: readonly ItemSizeObservation[],
  after: readonly ItemSizeObservation[],
): EstimateRevisionRoundingBlindSpotReport {
  const deltas = compareEstimateRevisionDeltas(before, after);
  const beforeCodePointsIndex = indexCodePointsBySourceAndId(before);
  const afterCodePointsIndex = indexCodePointsBySourceAndId(after);

  const overallIdentical = createMutableBucket();
  const overallSameBucket = createMutableBucket();
  const sourceMap = new Map<string, MutableSource>();
  const measured: MeasuredFlatEstimateRevision[] = [];
  const missingEvidence: MissingEvidenceFlatEstimateRevision[] = [];

  let nonFlatMeasuredPairCount = 0;
  let nonFlatMissingEvidencePairCount = 0;

  function getOrCreateSource(source: string): MutableSource {
    let entry = sourceMap.get(source);
    if (entry === undefined) {
      entry = createMutableSource(source);
      sourceMap.set(source, entry);
    }
    return entry;
  }

  for (const item of deltas.measured) {
    if (item.estimatedDeltaTokens !== 0) {
      nonFlatMeasuredPairCount += 1;
      continue;
    }

    const beforeCodePoints =
      beforeCodePointsIndex.get(item.source)?.get(item.id) ?? 0;
    const afterCodePoints =
      afterCodePointsIndex.get(item.source)?.get(item.id) ?? 0;
    const codePointDelta = normalizeZero(afterCodePoints - beforeCodePoints);
    const lengthChangeKind: FlatEstimateLengthChangeKind =
      codePointDelta === 0 ? "identical-length" : "same-bucket-length-change";

    const sourceEntry = getOrCreateSource(item.source);
    const sourceBucket =
      lengthChangeKind === "identical-length"
        ? sourceEntry.identicalLength
        : sourceEntry.sameBucketLengthChange;
    const overallBucket =
      lengthChangeKind === "identical-length"
        ? overallIdentical
        : overallSameBucket;

    sourceEntry.flatPairCount += 1;
    sourceEntry.measuredCount += 1;
    sourceBucket.totalCount += 1;
    sourceBucket.measuredCount += 1;
    overallBucket.totalCount += 1;
    overallBucket.measuredCount += 1;

    if (item.observedDirection === "grow") {
      sourceEntry.grewCount += 1;
      sourceBucket.grewCount += 1;
      overallBucket.grewCount += 1;
      recordMissedIncrease(sourceEntry, item.observedDeltaTokens, item.id);
      recordMissedIncrease(sourceBucket, item.observedDeltaTokens, item.id);
      recordMissedIncrease(overallBucket, item.observedDeltaTokens, item.id);
    } else if (item.observedDirection === "shrink") {
      sourceEntry.shrankCount += 1;
      sourceBucket.shrankCount += 1;
      overallBucket.shrankCount += 1;
    } else {
      sourceEntry.stayedLevelCount += 1;
      sourceBucket.stayedLevelCount += 1;
      overallBucket.stayedLevelCount += 1;
    }

    measured.push({
      id: item.id,
      source: item.source,
      status: "measured",
      lengthChangeKind,
      estimatedTokens: item.beforeEstimatedTokens,
      beforeCodePoints,
      afterCodePoints,
      codePointDelta,
      beforeMeasuredTokens: item.beforeMeasuredTokens,
      afterMeasuredTokens: item.afterMeasuredTokens,
      observedDeltaTokens: item.observedDeltaTokens,
      observedDirection: item.observedDirection,
      signedDifference: item.signedDifference,
      absoluteDifference: item.absoluteDifference,
      directionAgreed: item.directionAgreed,
    });
  }

  for (const item of deltas.missingMeasurements) {
    if (item.estimatedDeltaTokens !== 0) {
      nonFlatMissingEvidencePairCount += 1;
      continue;
    }

    const beforeCodePoints =
      beforeCodePointsIndex.get(item.source)?.get(item.id) ?? 0;
    const afterCodePoints =
      afterCodePointsIndex.get(item.source)?.get(item.id) ?? 0;
    const codePointDelta = normalizeZero(afterCodePoints - beforeCodePoints);
    const lengthChangeKind: FlatEstimateLengthChangeKind =
      codePointDelta === 0 ? "identical-length" : "same-bucket-length-change";

    const sourceEntry = getOrCreateSource(item.source);
    const sourceBucket =
      lengthChangeKind === "identical-length"
        ? sourceEntry.identicalLength
        : sourceEntry.sameBucketLengthChange;
    const overallBucket =
      lengthChangeKind === "identical-length"
        ? overallIdentical
        : overallSameBucket;

    sourceEntry.flatPairCount += 1;
    sourceEntry.missingEvidenceCount += 1;
    sourceBucket.totalCount += 1;
    sourceBucket.missingEvidenceCount += 1;
    overallBucket.totalCount += 1;
    overallBucket.missingEvidenceCount += 1;

    missingEvidence.push({
      id: item.id,
      source: item.source,
      status: "missing-measurement",
      lengthChangeKind,
      estimatedTokens: item.beforeEstimatedTokens,
      beforeCodePoints,
      afterCodePoints,
      codePointDelta,
      beforeMeasuredTokens: item.beforeMeasuredTokens,
      afterMeasuredTokens: item.afterMeasuredTokens,
    });
  }

  const sources = [...sourceMap.values()]
    .sort((left, right) => compareCodeUnits(left.source, right.source))
    .map((entry): SourceRoundingBlindSpotSummary => ({
      source: entry.source,
      flatPairCount: entry.flatPairCount,
      measuredCount: entry.measuredCount,
      missingEvidenceCount: entry.missingEvidenceCount,
      grewCount: entry.grewCount,
      shrankCount: entry.shrankCount,
      stayedLevelCount: entry.stayedLevelCount,
      largestMissedIncrease: entry.largestMissedIncrease,
      largestMissedIncreaseIds: [...entry.largestMissedIncreaseIds].sort(
        compareCodeUnits,
      ),
      identicalLength: finalizeBucket(entry.identicalLength),
      sameBucketLengthChange: finalizeBucket(entry.sameBucketLengthChange),
    }));

  return {
    totalMeasuredPairs: deltas.sampleCount,
    totalMissingMeasurementPairs: deltas.missingMeasurementCount,
    beforeOnlyCount: deltas.beforeOnlyCount,
    afterOnlyCount: deltas.afterOnlyCount,
    nonFlatMeasuredPairCount,
    nonFlatMissingEvidencePairCount,
    flatPairCount: measured.length + missingEvidence.length,
    flatMeasuredCount: measured.length,
    flatMissingEvidenceCount: missingEvidence.length,
    identicalLength: finalizeBucket(overallIdentical),
    sameBucketLengthChange: finalizeBucket(overallSameBucket),
    sources,
    measured,
    missingEvidence,
  };
}
