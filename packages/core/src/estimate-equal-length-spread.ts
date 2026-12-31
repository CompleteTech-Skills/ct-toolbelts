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

type GroupAccumulator = {
  source: string;
  codePointLength: number;
  estimatedTokens: number;
  observationCount: number;
  missingCount: number;
  texts: Map<string, Array<{ id: string; measuredTokens: number }>>;
};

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
    let textMeasurements = group.texts.get(observation.context);
    if (!textMeasurements) {
      textMeasurements = [];
      group.texts.set(observation.context, textMeasurements);
    }

    if (comparison.status === "unknown") {
      group.missingCount += 1;
    } else {
      textMeasurements.push({
        id: comparison.id,
        measuredTokens: comparison.measuredTokens,
      });
    }
  });

  return [...groups.values()]
    .sort(
      (left, right) =>
        compareText(left.source, right.source) ||
        left.codePointLength - right.codePointLength,
    )
    .map((group) => {
      const measuredTexts = [...group.texts.entries()]
        .filter(([, measurements]) => measurements.length > 0)
        .sort(([left], [right]) => compareText(left, right));
      const measuredCount = measuredTexts.reduce(
        (count, [, measurements]) => count + measurements.length,
        0,
      );
      const distinctMeasuredTexts = measuredTexts.length;

      let measuredRange: EqualLengthMeasuredRange | null = null;
      let greatestPairwiseGap: GreatestEqualLengthPairwiseGap | null = null;

      if (distinctMeasuredTexts >= 2) {
        const points = measuredTexts.flatMap(
          ([, measurements]) => measurements,
        );
        let greatestLeft: (typeof points)[number] | null = null;
        let greatestRight: (typeof points)[number] | null = null;
        for (
          let leftIndex = 0;
          leftIndex < measuredTexts.length;
          leftIndex += 1
        ) {
          for (
            let rightIndex = leftIndex + 1;
            rightIndex < measuredTexts.length;
            rightIndex += 1
          ) {
            for (const left of measuredTexts[leftIndex][1]) {
              for (const right of measuredTexts[rightIndex][1]) {
                const gap = Math.abs(
                  left.measuredTokens - right.measuredTokens,
                );
                const candidate = {
                  gap,
                  leftObservationId: left.id,
                  rightObservationId: right.id,
                };
                if (
                  greatestPairwiseGap === null ||
                  gap > greatestPairwiseGap.gap ||
                  (gap === greatestPairwiseGap.gap &&
                    (compareText(
                      candidate.leftObservationId,
                      greatestPairwiseGap.leftObservationId,
                    ) < 0 ||
                      (candidate.leftObservationId ===
                        greatestPairwiseGap.leftObservationId &&
                        compareText(
                          candidate.rightObservationId,
                          greatestPairwiseGap.rightObservationId,
                        ) < 0)))
                ) {
                  greatestPairwiseGap = candidate;
                  greatestLeft = left;
                  greatestRight = right;
                }
              }
            }
          }
        }

        if (greatestLeft !== null && greatestRight !== null) {
          const minimum =
            greatestLeft.measuredTokens <= greatestRight.measuredTokens
              ? greatestLeft
              : greatestRight;
          const maximum =
            greatestLeft.measuredTokens <= greatestRight.measuredTokens
              ? greatestRight
              : greatestLeft;
          measuredRange = {
            min: minimum.measuredTokens,
            max: maximum.measuredTokens,
            spread: maximum.measuredTokens - minimum.measuredTokens,
            minObservationId: minimum.id,
            maxObservationId: maximum.id,
          };
        }
      }

      return {
        source: group.source,
        codePointLength: group.codePointLength,
        estimatedTokens: group.estimatedTokens,
        observationCount: group.observationCount,
        distinctTextCount: group.texts.size,
        measuredCount,
        missingCount: group.missingCount,
        measuredRange,
        greatestPairwiseGap,
      };
    });
}
