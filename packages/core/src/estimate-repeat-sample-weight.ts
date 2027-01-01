import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Paired signed bias and absolute error averages (null when unmeasured). */
export type EstimateErrorAverages = {
  /** Mean of (estimatedTokens - measuredTokens), or null without measured items. */
  meanSignedError: number | null;
  /** Mean of |estimatedTokens - measuredTokens|, or null without measured items. */
  meanAbsoluteError: number | null;
};

/** Per-item aggregate inside one source, never returning context text. */
export type RepeatSampleWeightItem = {
  id: string;
  /** Number of observations with a known measured token count (including 0). */
  measuredCount: number;
  /** Number of observations with a missing measured token count (null or undefined). */
  missingCount: number;
  /** Mean signed error across measured observations for this item, or null. */
  meanSignedError: number | null;
  /** Mean absolute error across measured observations for this item, or null. */
  meanAbsoluteError: number | null;
};

/** Per-source comparison of observation-weighted and equal-item-weighted averages. */
export type SourceRepeatSampleWeightGroup = {
  source: string;
  /** Total measured observations in this source (including measured 0). */
  measuredCount: number;
  /** Total missing observations in this source (null or undefined). */
  missingCount: number;
  /** Distinct item IDs seen in this source (measured or unknown-only). */
  distinctItemCount: number;
  /** Distinct item IDs in this source with at least one measured observation. */
  distinctMeasuredItemCount: number;
  /** Distinct item IDs in this source with only missing observations. */
  unknownOnlyItemCount: number;
  /** Average across every measured observation in this source. */
  observationWeighted: EstimateErrorAverages;
  /** Average giving each distinct measured item in this source equal weight. */
  itemEqualWeighted: EstimateErrorAverages;
  /** itemEqualWeighted minus observationWeighted (null without measured items). */
  weightShift: EstimateErrorAverages;
  /** Per-item summaries sorted in deterministic code-unit order by id. */
  items: RepeatSampleWeightItem[];
};

/** Summary comparing observation-weighted and equal-item-weighted estimation errors. */
export type EstimateRepeatSampleWeightReport = {
  /** Total measured observations across all sources (including measured 0). */
  measuredCount: number;
  /** Total missing observations across all sources (null or undefined). */
  missingCount: number;
  /** Distinct (source, id) items across all sources. */
  distinctItemCount: number;
  /** Distinct (source, id) items with at least one measured observation. */
  distinctMeasuredItemCount: number;
  /** Distinct (source, id) items with only missing observations. */
  unknownOnlyItemCount: number;
  /** Average across every measured observation (matching compareItemEstimates). */
  observationWeighted: EstimateErrorAverages;
  /** Average giving each distinct measured (source, id) item equal weight. */
  itemEqualWeighted: EstimateErrorAverages;
  /** itemEqualWeighted minus observationWeighted (null without measured items). */
  weightShift: EstimateErrorAverages;
  /** Per-source summaries sorted in deterministic code-unit order by source. */
  sources: SourceRepeatSampleWeightGroup[];
};

type ItemAccumulator = {
  id: string;
  measuredCount: number;
  missingCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
};

type SourceAccumulator = {
  source: string;
  measuredCount: number;
  missingCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
  items: Map<string, ItemAccumulator>;
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function computeShift(
  equalWeighted: EstimateErrorAverages,
  observationWeighted: EstimateErrorAverages,
): EstimateErrorAverages {
  if (
    equalWeighted.meanSignedError === null ||
    equalWeighted.meanAbsoluteError === null ||
    observationWeighted.meanSignedError === null ||
    observationWeighted.meanAbsoluteError === null
  ) {
    return {
      meanSignedError: null,
      meanAbsoluteError: null,
    };
  }

  return {
    meanSignedError: normalizeZero(
      equalWeighted.meanSignedError - observationWeighted.meanSignedError,
    ),
    meanAbsoluteError: normalizeZero(
      equalWeighted.meanAbsoluteError - observationWeighted.meanAbsoluteError,
    ),
  };
}

/**
 * Reuse compareItemEstimates to show how repeated observations of the same item
 * affect reported estimation accuracy. Presents both the observation average and
 * an average giving each distinct measured item equal weight within its source.
 *
 * Identical item IDs in different sources are kept separate, measured zero is
 * kept distinct from missing measurements, and context text is never returned.
 */
export function summarizeEstimateRepeatSampleWeight(
  observations: readonly ItemSizeObservation[],
): EstimateRepeatSampleWeightReport {
  const comparison = compareItemEstimates(observations);
  const sourceMap = new Map<string, SourceAccumulator>();
  let totalSignedError = 0;

  for (const item of comparison.items) {
    let sourceGroup = sourceMap.get(item.source);
    if (!sourceGroup) {
      sourceGroup = {
        source: item.source,
        measuredCount: 0,
        missingCount: 0,
        totalSignedError: 0,
        totalAbsoluteError: 0,
        items: new Map<string, ItemAccumulator>(),
      };
      sourceMap.set(item.source, sourceGroup);
    }

    let itemGroup = sourceGroup.items.get(item.id);
    if (!itemGroup) {
      itemGroup = {
        id: item.id,
        measuredCount: 0,
        missingCount: 0,
        totalSignedError: 0,
        totalAbsoluteError: 0,
      };
      sourceGroup.items.set(item.id, itemGroup);
    }

    if (item.status === "unknown") {
      sourceGroup.missingCount += 1;
      itemGroup.missingCount += 1;
      continue;
    }

    sourceGroup.measuredCount += 1;
    sourceGroup.totalSignedError += item.signedError;
    sourceGroup.totalAbsoluteError += item.absoluteError;
    totalSignedError += item.signedError;

    itemGroup.measuredCount += 1;
    itemGroup.totalSignedError += item.signedError;
    itemGroup.totalAbsoluteError += item.absoluteError;
  }

  let distinctItemCount = 0;
  let distinctMeasuredItemCount = 0;
  let unknownOnlyItemCount = 0;
  let overallItemSignedSum = 0;
  let overallItemAbsoluteSum = 0;

  const sources: SourceRepeatSampleWeightGroup[] = [...sourceMap.values()]
    .sort((left, right) => compareCodeUnits(left.source, right.source))
    .map((sourceGroup) => {
      let sourceMeasuredItems = 0;
      let sourceUnknownOnlyItems = 0;
      let sourceItemSignedSum = 0;
      let sourceItemAbsoluteSum = 0;

      const items: RepeatSampleWeightItem[] = [...sourceGroup.items.values()]
        .sort((left, right) => compareCodeUnits(left.id, right.id))
        .map((itemGroup) => {
          if (itemGroup.measuredCount === 0) {
            sourceUnknownOnlyItems += 1;
            return {
              id: itemGroup.id,
              measuredCount: 0,
              missingCount: itemGroup.missingCount,
              meanSignedError: null,
              meanAbsoluteError: null,
            };
          }

          const meanSignedError = normalizeZero(
            itemGroup.totalSignedError / itemGroup.measuredCount,
          );
          const meanAbsoluteError = normalizeZero(
            itemGroup.totalAbsoluteError / itemGroup.measuredCount,
          );

          sourceMeasuredItems += 1;
          sourceItemSignedSum += meanSignedError;
          sourceItemAbsoluteSum += meanAbsoluteError;
          overallItemSignedSum += meanSignedError;
          overallItemAbsoluteSum += meanAbsoluteError;

          return {
            id: itemGroup.id,
            measuredCount: itemGroup.measuredCount,
            missingCount: itemGroup.missingCount,
            meanSignedError,
            meanAbsoluteError,
          };
        });

      const sourceDistinctItems = items.length;
      distinctItemCount += sourceDistinctItems;
      distinctMeasuredItemCount += sourceMeasuredItems;
      unknownOnlyItemCount += sourceUnknownOnlyItems;

      const observationWeighted: EstimateErrorAverages =
        sourceGroup.measuredCount === 0
          ? { meanSignedError: null, meanAbsoluteError: null }
          : {
              meanSignedError: normalizeZero(
                sourceGroup.totalSignedError / sourceGroup.measuredCount,
              ),
              meanAbsoluteError: normalizeZero(
                sourceGroup.totalAbsoluteError / sourceGroup.measuredCount,
              ),
            };

      const itemEqualWeighted: EstimateErrorAverages =
        sourceMeasuredItems === 0
          ? { meanSignedError: null, meanAbsoluteError: null }
          : {
              meanSignedError: normalizeZero(
                sourceItemSignedSum / sourceMeasuredItems,
              ),
              meanAbsoluteError: normalizeZero(
                sourceItemAbsoluteSum / sourceMeasuredItems,
              ),
            };

      return {
        source: sourceGroup.source,
        measuredCount: sourceGroup.measuredCount,
        missingCount: sourceGroup.missingCount,
        distinctItemCount: sourceDistinctItems,
        distinctMeasuredItemCount: sourceMeasuredItems,
        unknownOnlyItemCount: sourceUnknownOnlyItems,
        observationWeighted,
        itemEqualWeighted,
        weightShift: computeShift(itemEqualWeighted, observationWeighted),
        items,
      };
    });

  const observationWeighted: EstimateErrorAverages =
    comparison.sampleCount === 0
      ? { meanSignedError: null, meanAbsoluteError: null }
      : {
          meanSignedError: normalizeZero(
            totalSignedError / comparison.sampleCount,
          ),
          meanAbsoluteError:
            comparison.meanAbsoluteError === null
              ? null
              : normalizeZero(comparison.meanAbsoluteError),
        };

  const itemEqualWeighted: EstimateErrorAverages =
    distinctMeasuredItemCount === 0
      ? { meanSignedError: null, meanAbsoluteError: null }
      : {
          meanSignedError: normalizeZero(
            overallItemSignedSum / distinctMeasuredItemCount,
          ),
          meanAbsoluteError: normalizeZero(
            overallItemAbsoluteSum / distinctMeasuredItemCount,
          ),
        };

  return {
    measuredCount: comparison.sampleCount,
    missingCount: comparison.unknownCount,
    distinctItemCount,
    distinctMeasuredItemCount,
    unknownOnlyItemCount,
    observationWeighted,
    itemEqualWeighted,
    weightShift: computeShift(itemEqualWeighted, observationWeighted),
    sources,
  };
}
