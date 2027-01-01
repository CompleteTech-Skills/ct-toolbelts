import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type EqualLengthObservation = ItemSizeObservation;

export type EqualLengthMeasuredRange = {
  min: number;
  max: number;
  spread: number;
  minObservationId: string;
  maxObservationId: string;
};

export type GreatestEqualLengthPairwiseGap = {
  gap: number;
  leftObservationId: string;
  rightObservationId: string;
};

export type EqualLengthSpreadGroup = {
  source: string;
  codePointLength: number;
  estimatedTokens: number;
  observationCount: number;
  distinctTextCount: number;
  measuredCount: number;
  missingCount: number;
  /** Range across measured observations of distinct texts, or null if incomparable. */
  measuredRange: EqualLengthMeasuredRange | null;
  /** Largest absolute difference between measured observations of distinct texts. */
  greatestPairwiseGap: GreatestEqualLengthPairwiseGap | null;
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

type Reading = {
  id: string;
  measuredTokens: number;
  context: string;
  index: number;
};

type Extremes = { min: Reading; max: Reading };
type Pair = { left: Reading; right: Reading; gap: number };

type GroupAccumulator = {
  source: string;
  codePointLength: number;
  estimatedTokens: number;
  observationCount: number;
  missingCount: number;
  texts: Map<string, Extremes | null>;
};

// Equal counts favor the smallest ID, then the first reading encountered.
function mergeExtremes(first: Extremes, second: Extremes): Extremes {
  const minOrder =
    first.min.measuredTokens - second.min.measuredTokens ||
    compareText(first.min.id, second.min.id);
  const maxOrder =
    second.max.measuredTokens - first.max.measuredTokens ||
    compareText(first.max.id, second.max.id);
  return {
    min: minOrder <= 0 ? first.min : second.min,
    max: maxOrder <= 0 ? first.max : second.max,
  };
}

function betterPair(best: Pair | null, left: Reading, right: Reading): Pair {
  const gap = Math.abs(left.measuredTokens - right.measuredTokens);
  if (!best) return { left, right, gap };

  // Reused IDs can tie even with different ranges. Preserve the original
  // traversal order of text pairs, then readings within each text.
  const order =
    best.gap - gap ||
    compareText(left.id, best.left.id) ||
    compareText(right.id, best.right.id) ||
    compareText(left.context, best.left.context) ||
    compareText(right.context, best.right.context) ||
    left.index - best.left.index ||
    right.index - best.right.index;
  return order < 0 ? { left, right, gap } : best;
}

function greatestPair(texts: Map<string, Extremes | null>): Pair | null {
  const measured = [...texts.values()]
    .filter((extremes) => extremes !== null)
    .sort((a, b) => compareText(a.min.context, b.min.context));
  let earlier: Extremes | null = null;
  let best: Pair | null = null;
  for (const current of measured) {
    if (earlier) {
      // Only opposite extremes can maximize the gap. Merge afterwards so
      // neither comparison can pair two readings of the same text.
      best = betterPair(best, earlier.min, current.max);
      best = betterPair(best, earlier.max, current.min);
      earlier = mergeExtremes(earlier, current);
    } else {
      earlier = current;
    }
  }
  return best;
}

/**
 * Compare measured token counts for distinct supplied texts with equal code point
 * lengths, within each source. Reuses compareItemEstimates for validation and
 * estimates. Context strings are never returned.
 */
export function estimateEqualLengthSpread(
  observations: readonly EqualLengthObservation[],
): EqualLengthSpreadGroup[] {
  const comparisons = compareItemEstimates(observations);
  const groups = new Map<string, GroupAccumulator>();

  observations.forEach((observation, index) => {
    let codePointLength = 0;
    for (const _point of observation.context) codePointLength += 1;

    const comparison = comparisons.items[index];
    const key = JSON.stringify([comparison.source, codePointLength]);
    let group = groups.get(key);
    if (!group) {
      group = {
        source: comparison.source,
        codePointLength,
        estimatedTokens: comparison.estimatedTokens,
        observationCount: 0,
        missingCount: 0,
        texts: new Map(),
      };
      groups.set(key, group);
    }

    group.observationCount += 1;
    const { context } = observation;
    const extremes = group.texts.get(context);
    if (comparison.status === "unknown") {
      group.missingCount += 1;
      if (extremes === undefined) group.texts.set(context, null);
      return;
    }

    const point = {
      id: comparison.id,
      measuredTokens: comparison.measuredTokens,
      context,
      index,
    };
    const current = { min: point, max: point };
    group.texts.set(
      context,
      extremes ? mergeExtremes(extremes, current) : current,
    );
  });

  return [...groups.values()]
    .sort(
      (left, right) =>
        compareText(left.source, right.source) ||
        left.codePointLength - right.codePointLength,
    )
    .map((group) => {
      const pair = greatestPair(group.texts);
      let measuredRange: EqualLengthMeasuredRange | null = null;
      let greatestPairwiseGap: GreatestEqualLengthPairwiseGap | null = null;

      if (pair) {
        const { left, right, gap } = pair;
        const [min, max] =
          left.measuredTokens <= right.measuredTokens
            ? [left, right]
            : [right, left];
        measuredRange = {
          min: min.measuredTokens,
          max: max.measuredTokens,
          spread: gap,
          minObservationId: min.id,
          maxObservationId: max.id,
        };
        greatestPairwiseGap = {
          gap,
          leftObservationId: left.id,
          rightObservationId: right.id,
        };
      }

      return {
        source: group.source,
        codePointLength: group.codePointLength,
        estimatedTokens: group.estimatedTokens,
        observationCount: group.observationCount,
        distinctTextCount: group.texts.size,
        measuredCount: group.observationCount - group.missingCount,
        missingCount: group.missingCount,
        measuredRange,
        greatestPairwiseGap,
      };
    });
}
