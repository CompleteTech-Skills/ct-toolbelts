import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Direction of change from a before snapshot to an after snapshot. */
export type RevisionDeltaDirection = "grow" | "shrink" | "unchanged";

/** Paired revision where both before and after observations have measured token counts. */
export type MeasuredEstimateRevisionDelta = {
  id: string;
  source: string;
  status: "measured";
  beforeEstimatedTokens: number;
  afterEstimatedTokens: number;
  /** afterEstimatedTokens minus beforeEstimatedTokens; negative values indicate shrinking. */
  estimatedDeltaTokens: number;
  estimatedDirection: RevisionDeltaDirection;
  beforeMeasuredTokens: number;
  afterMeasuredTokens: number;
  /** afterMeasuredTokens minus beforeMeasuredTokens; negative values indicate shrinking. */
  observedDeltaTokens: number;
  observedDirection: RevisionDeltaDirection;
  /** estimatedDeltaTokens minus observedDeltaTokens. */
  signedDifference: number;
  absoluteDifference: number;
  /** True when estimatedDirection and observedDirection are identical. */
  directionAgreed: boolean;
};

/** Paired revision where at least one side is missing a measured token count. */
export type MissingMeasurementRevisionDelta = {
  id: string;
  source: string;
  status: "missing-measurement";
  beforeEstimatedTokens: number;
  afterEstimatedTokens: number;
  /** afterEstimatedTokens minus beforeEstimatedTokens; negative values indicate shrinking. */
  estimatedDeltaTokens: number;
  estimatedDirection: RevisionDeltaDirection;
  beforeMeasuredTokens: number | null;
  afterMeasuredTokens: number | null;
  observedDeltaTokens: null;
  observedDirection: null;
  signedDifference: null;
  absoluteDifference: null;
  directionAgreed: null;
};

/** Item present in only the before or only the after snapshot. */
export type UnpairedRevisionItem = {
  id: string;
  source: string;
  presentIn: "before" | "after";
  measurementStatus: "measured" | "unknown";
  estimatedTokens: number;
  measuredTokens: number | null;
};

/** Summary comparing estimated vs observed token changes across paired item revisions. */
export type EstimateRevisionDeltaSummary = {
  /** Paired items with known measured token counts (including 0) on both sides. */
  measured: MeasuredEstimateRevisionDelta[];
  /** Paired items missing a measured token count on at least one side. */
  missingMeasurements: MissingMeasurementRevisionDelta[];
  /** Items present only in the before snapshot. */
  beforeOnly: UnpairedRevisionItem[];
  /** Items present only in the after snapshot. */
  afterOnly: UnpairedRevisionItem[];
  /** Number of paired items with known measured token counts on both sides. */
  sampleCount: number;
  /** Number of paired items missing at least one measured token count. */
  missingMeasurementCount: number;
  /** Number of items present only in the before snapshot. */
  beforeOnlyCount: number;
  /** Number of items present only in the after snapshot. */
  afterOnlyCount: number;
  /** Number of measured pairs where estimated and observed directions match. */
  directionAgreementCount: number;
  /** Number of measured pairs with no estimated token change (delta === 0). */
  zeroEstimatedDeltaCount: number;
  /** Number of measured pairs with no estimated change whose observed tokens did change. */
  zeroEstimatedDeltaDisagreementCount: number;
  totalAbsoluteDifference: number;
  meanAbsoluteDifference: number | null;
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

function classifyDirection(delta: number): RevisionDeltaDirection {
  if (delta > 0) {
    return "grow";
  }
  if (delta < 0) {
    return "shrink";
  }
  return "unchanged";
}

function indexBySourceAndId(
  items: readonly ItemEstimateComparison[],
  side: "before" | "after",
): Map<string, Map<string, ItemEstimateComparison>> {
  const bySource = new Map<string, Map<string, ItemEstimateComparison>>();

  for (const item of items) {
    let byId = bySource.get(item.source);
    if (byId === undefined) {
      byId = new Map<string, ItemEstimateComparison>();
      bySource.set(item.source, byId);
    }

    if (byId.has(item.id)) {
      throw new RangeError(
        `Duplicate "${side}" observation for source "${item.source}" and id "${item.id}"`,
      );
    }

    byId.set(item.id, item);
  }

  return bySource;
}

function toUnpairedItem(
  item: ItemEstimateComparison,
  presentIn: "before" | "after",
): UnpairedRevisionItem {
  return {
    id: item.id,
    source: item.source,
    presentIn,
    measurementStatus: item.status,
    estimatedTokens: item.estimatedTokens,
    measuredTokens: item.measuredTokens,
  };
}

/**
 * Compare how accurately estimated item size tracks edits between a before and
 * after snapshot. Items are paired strictly by (source, id), duplicate pairs
 * within a snapshot are rejected, missing measurements and one-sided items are
 * separated, and supplied context text is omitted from the output.
 *
 * Output order is deterministic by code-unit order of (source, id), so
 * reordered snapshots produce identical results.
 */
export function compareEstimateRevisionDeltas(
  before: readonly ItemSizeObservation[],
  after: readonly ItemSizeObservation[],
): EstimateRevisionDeltaSummary {
  if (!Array.isArray(before)) {
    throw new TypeError("Before observations must be an array");
  }
  if (!Array.isArray(after)) {
    throw new TypeError("After observations must be an array");
  }

  const beforeSummary = compareItemEstimates(before);
  const afterSummary = compareItemEstimates(after);

  const beforeIndex = indexBySourceAndId(beforeSummary.items, "before");
  const afterIndex = indexBySourceAndId(afterSummary.items, "after");

  const allSources = new Set<string>([
    ...beforeIndex.keys(),
    ...afterIndex.keys(),
  ]);
  const sortedSources = [...allSources].sort(compareCodeUnits);

  const measured: MeasuredEstimateRevisionDelta[] = [];
  const missingMeasurements: MissingMeasurementRevisionDelta[] = [];
  const beforeOnly: UnpairedRevisionItem[] = [];
  const afterOnly: UnpairedRevisionItem[] = [];

  let directionAgreementCount = 0;
  let zeroEstimatedDeltaCount = 0;
  let zeroEstimatedDeltaDisagreementCount = 0;
  let totalAbsoluteDifference = 0;

  for (const source of sortedSources) {
    const beforeById = beforeIndex.get(source);
    const afterById = afterIndex.get(source);

    const allIds = new Set<string>([
      ...(beforeById ? beforeById.keys() : []),
      ...(afterById ? afterById.keys() : []),
    ]);
    const sortedIds = [...allIds].sort(compareCodeUnits);

    for (const id of sortedIds) {
      const beforeItem = beforeById?.get(id);
      const afterItem = afterById?.get(id);

      if (beforeItem !== undefined && afterItem === undefined) {
        beforeOnly.push(toUnpairedItem(beforeItem, "before"));
        continue;
      }
      if (beforeItem === undefined && afterItem !== undefined) {
        afterOnly.push(toUnpairedItem(afterItem, "after"));
        continue;
      }
      if (beforeItem === undefined || afterItem === undefined) {
        continue;
      }

      const estimatedDeltaTokens = normalizeZero(
        afterItem.estimatedTokens - beforeItem.estimatedTokens,
      );
      const estimatedDirection = classifyDirection(estimatedDeltaTokens);

      if (beforeItem.status === "unknown" || afterItem.status === "unknown") {
        missingMeasurements.push({
          id,
          source,
          status: "missing-measurement",
          beforeEstimatedTokens: beforeItem.estimatedTokens,
          afterEstimatedTokens: afterItem.estimatedTokens,
          estimatedDeltaTokens,
          estimatedDirection,
          beforeMeasuredTokens: beforeItem.measuredTokens,
          afterMeasuredTokens: afterItem.measuredTokens,
          observedDeltaTokens: null,
          observedDirection: null,
          signedDifference: null,
          absoluteDifference: null,
          directionAgreed: null,
        });
        continue;
      }

      const observedDeltaTokens = normalizeZero(
        afterItem.measuredTokens - beforeItem.measuredTokens,
      );
      const observedDirection = classifyDirection(observedDeltaTokens);
      const signedDifference = normalizeZero(
        estimatedDeltaTokens - observedDeltaTokens,
      );
      const absoluteDifference = Math.abs(signedDifference);
      const directionAgreed = estimatedDirection === observedDirection;

      if (directionAgreed) {
        directionAgreementCount += 1;
      }
      if (estimatedDeltaTokens === 0) {
        zeroEstimatedDeltaCount += 1;
        if (!directionAgreed) {
          zeroEstimatedDeltaDisagreementCount += 1;
        }
      }
      totalAbsoluteDifference += absoluteDifference;

      measured.push({
        id,
        source,
        status: "measured",
        beforeEstimatedTokens: beforeItem.estimatedTokens,
        afterEstimatedTokens: afterItem.estimatedTokens,
        estimatedDeltaTokens,
        estimatedDirection,
        beforeMeasuredTokens: beforeItem.measuredTokens,
        afterMeasuredTokens: afterItem.measuredTokens,
        observedDeltaTokens,
        observedDirection,
        signedDifference,
        absoluteDifference,
        directionAgreed,
      });
    }
  }

  const sampleCount = measured.length;

  return {
    measured,
    missingMeasurements,
    beforeOnly,
    afterOnly,
    sampleCount,
    missingMeasurementCount: missingMeasurements.length,
    beforeOnlyCount: beforeOnly.length,
    afterOnlyCount: afterOnly.length,
    directionAgreementCount,
    zeroEstimatedDeltaCount,
    zeroEstimatedDeltaDisagreementCount,
    totalAbsoluteDifference,
    meanAbsoluteDifference:
      sampleCount === 0 ? null : totalAbsoluteDifference / sampleCount,
  };
}
