import { createHash } from "node:crypto";
import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Position of the shared character estimate relative to a group's measured range. */
export type EstimateRangePosition = "below" | "inside" | "above" | "unknown";

/** Spread of known measured token counts for a repeated observation group. */
export type MeasuredTokenRange = {
  min: number;
  max: number;
  spread: number;
};

/** Repeat-variation summary for one (source, id, exact delivered text) group. */
export type EstimateRepeatVariationGroup = {
  source: string;
  id: string;
  /** SHA-256 hex digest of the exact delivered text (never the raw text). */
  textDigest: string;
  /** Total observations in this group. */
  observationCount: number;
  /** Number of observations with a known measured token count (including 0). */
  knownCount: number;
  /** Number of observations with a missing measured token count (null or undefined). */
  missingCount: number;
  /** Shared character-based estimate for this exact delivered text. */
  estimatedTokens: number;
  /** Measured min/max/spread, or null when no known measurements were supplied. */
  measuredRange: MeasuredTokenRange | null;
  /** Whether estimatedTokens falls below, inside, or above measuredRange, or unknown. */
  estimatePosition: EstimateRangePosition;
};

/** Pure repeat-variation summary over compareItemEstimates without delivered text. */
export type EstimateRepeatVariationSummary = {
  observationCount: number;
  /** Total observations with known measured token counts (including 0). */
  knownCount: number;
  /** Total observations with missing measured token counts (null or undefined). */
  missingCount: number;
  /** Total unique (source, id, exact delivered text) groups. */
  groupCount: number;
  /** Number of groups with at least two known measurements where max > min. */
  varyingGroupCount: number;
  /** Number of groups with no known measurements (measuredRange is null). */
  unmeasuredGroupCount: number;
  /** Per-group summaries in deterministic order. */
  groups: EstimateRepeatVariationGroup[];
};

type GroupAccumulator = {
  source: string;
  id: string;
  rawText: string;
  textDigest: string;
  observationCount: number;
  knownCount: number;
  missingCount: number;
  estimatedTokens: number;
  minMeasured: number | null;
  maxMeasured: number | null;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * Group repeated observations by exact (source, id, delivered text) using
 * compareItemEstimates, distinguishing measurement spread from where the
 * character estimate falls relative to the measured range.
 *
 * Unknown measurements (null or undefined) are kept separate from measured zero,
 * and delivered text is never returned in the summary.
 */
export function summarizeEstimateRepeatVariation(
  observations: readonly ItemSizeObservation[],
): EstimateRepeatVariationSummary {
  const comparison = compareItemEstimates(observations);
  const groupMap = new Map<string, GroupAccumulator>();

  let knownCount = 0;
  let missingCount = 0;

  for (let index = 0; index < comparison.items.length; index += 1) {
    const item = comparison.items[index];
    const rawText = observations[index].context;
    const key = JSON.stringify([item.source, item.id, rawText]);

    let group = groupMap.get(key);
    if (!group) {
      group = {
        source: item.source,
        id: item.id,
        rawText,
        textDigest: hashText(rawText),
        observationCount: 0,
        knownCount: 0,
        missingCount: 0,
        estimatedTokens: item.estimatedTokens,
        minMeasured: null,
        maxMeasured: null,
      };
      groupMap.set(key, group);
    }

    group.observationCount += 1;

    if (item.status === "unknown") {
      group.missingCount += 1;
      missingCount += 1;
      continue;
    }

    group.knownCount += 1;
    knownCount += 1;

    const measured = normalizeZero(item.measuredTokens);
    if (group.minMeasured === null || measured < group.minMeasured) {
      group.minMeasured = measured;
    }
    if (group.maxMeasured === null || measured > group.maxMeasured) {
      group.maxMeasured = measured;
    }
  }

  const sorted = [...groupMap.values()].sort(
    (left, right) =>
      compareCodeUnits(left.source, right.source) ||
      compareCodeUnits(left.id, right.id) ||
      compareCodeUnits(left.textDigest, right.textDigest) ||
      compareCodeUnits(left.rawText, right.rawText),
  );

  let varyingGroupCount = 0;
  let unmeasuredGroupCount = 0;

  const groups: EstimateRepeatVariationGroup[] = sorted.map((group) => {
    if (
      group.knownCount === 0 ||
      group.minMeasured === null ||
      group.maxMeasured === null
    ) {
      unmeasuredGroupCount += 1;
      return {
        source: group.source,
        id: group.id,
        textDigest: group.textDigest,
        observationCount: group.observationCount,
        knownCount: group.knownCount,
        missingCount: group.missingCount,
        estimatedTokens: group.estimatedTokens,
        measuredRange: null,
        estimatePosition: "unknown",
      };
    }

    const min = normalizeZero(group.minMeasured);
    const max = normalizeZero(group.maxMeasured);
    const spread = normalizeZero(max - min);
    if (spread > 0) {
      varyingGroupCount += 1;
    }

    let estimatePosition: EstimateRangePosition;
    if (group.estimatedTokens < min) {
      estimatePosition = "below";
    } else if (group.estimatedTokens > max) {
      estimatePosition = "above";
    } else {
      estimatePosition = "inside";
    }

    return {
      source: group.source,
      id: group.id,
      textDigest: group.textDigest,
      observationCount: group.observationCount,
      knownCount: group.knownCount,
      missingCount: group.missingCount,
      estimatedTokens: group.estimatedTokens,
      measuredRange: { min, max, spread },
      estimatePosition,
    };
  });

  return {
    observationCount: comparison.items.length,
    knownCount,
    missingCount,
    groupCount: groups.length,
    varyingGroupCount,
    unmeasuredGroupCount,
    groups,
  };
}
