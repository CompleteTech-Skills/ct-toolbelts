import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export type ReusedTextErrorGroup = {
  /** Distinct item identities that delivered this exact text in this source. */
  itemCount: number;
  observationCount: number;
  measuredCount: number;
  missingCount: number;
  coverage: number;
  meanAbsoluteError: number | null;
};

export type ReusedTextSourceReport = {
  source: string;
  observationCount: number;
  measuredCount: number;
  missingCount: number;
  observationCoverage: number;
  observationMeanAbsoluteError: number | null;
  distinctTextCount: number;
  singleItemTextCount: number;
  sharedItemTextCount: number;
  /** Coverage averaged equally across distinct texts, including unknown-only texts. */
  textEqualCoverage: number | null;
  /** Mean absolute error averaged equally across distinct texts with measurements. */
  textEqualMeanAbsoluteError: number | null;
  textGroups: ReusedTextErrorGroup[];
};

export type EstimateReusedTextErrorsReport = {
  /** Original per-observation accounting from compareItemEstimates. */
  items: ItemEstimateComparison[];
  sources: ReusedTextSourceReport[];
};

type TextAccumulator = {
  ids: Set<string>;
  observations: ItemEstimateComparison[];
  measuredCount: number;
  totalAbsoluteError: number;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function meanAbsoluteError(total: number, count: number): number | null {
  return count === 0 ? null : total / count;
}

/**
 * Measures estimate error for exact repeated text within each source. Repeated
 * observations of one identity remain distinct observations; text shared by
 * multiple identities is counted separately. Context text is never returned.
 */
export function reportEstimateReusedTextErrors(
  observations: readonly ItemSizeObservation[],
): EstimateReusedTextErrorsReport {
  const comparison = compareItemEstimates(observations);
  const sourceTexts = new Map<string, Map<string, TextAccumulator>>();

  for (let index = 0; index < comparison.items.length; index += 1) {
    const item = comparison.items[index];
    const context = observations[index].context;
    let texts = sourceTexts.get(item.source);
    if (!texts) {
      texts = new Map();
      sourceTexts.set(item.source, texts);
    }
    let text = texts.get(context);
    if (!text) {
      text = {
        ids: new Set(),
        observations: [],
        measuredCount: 0,
        totalAbsoluteError: 0,
      };
      texts.set(context, text);
    }
    text.ids.add(item.id);
    text.observations.push(item);
    if (item.status === "measured") {
      text.measuredCount += 1;
      text.totalAbsoluteError += item.absoluteError;
    }
  }

  const sources: ReusedTextSourceReport[] = [...sourceTexts.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([source, texts]) => {
      const textGroups = [...texts.values()].map((text) => {
        const observationCount = text.observations.length;
        return {
          itemCount: text.ids.size,
          observationCount,
          measuredCount: text.measuredCount,
          missingCount: observationCount - text.measuredCount,
          coverage: text.measuredCount / observationCount,
          meanAbsoluteError: meanAbsoluteError(
            text.totalAbsoluteError,
            text.measuredCount,
          ),
        };
      });
      const observationCount = textGroups.reduce(
        (total, group) => total + group.observationCount,
        0,
      );
      const measuredCount = textGroups.reduce(
        (total, group) => total + group.measuredCount,
        0,
      );
      const missingCount = observationCount - measuredCount;
      const totalAbsoluteError = textGroups.reduce(
        (total, group) =>
          total + (group.meanAbsoluteError ?? 0) * group.measuredCount,
        0,
      );
      const measuredTextGroups = textGroups.filter(
        (group) => group.meanAbsoluteError !== null,
      );

      return {
        source,
        observationCount,
        measuredCount,
        missingCount,
        observationCoverage:
          observationCount === 0 ? 0 : measuredCount / observationCount,
        observationMeanAbsoluteError: meanAbsoluteError(
          totalAbsoluteError,
          measuredCount,
        ),
        distinctTextCount: textGroups.length,
        singleItemTextCount: textGroups.filter((group) => group.itemCount === 1)
          .length,
        sharedItemTextCount: textGroups.filter((group) => group.itemCount > 1)
          .length,
        textEqualCoverage:
          textGroups.length === 0
            ? null
            : textGroups.reduce((total, group) => total + group.coverage, 0) /
              textGroups.length,
        textEqualMeanAbsoluteError:
          measuredTextGroups.length === 0
            ? null
            : measuredTextGroups.reduce(
                (total, group) => total + (group.meanAbsoluteError ?? 0),
                0,
              ) / measuredTextGroups.length,
        textGroups,
      };
    });

  return { items: comparison.items, sources };
}
