import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Caller-supplied text content category for grouping estimation errors. */
export type TextContentCategory = "prose" | "structured" | "mixed";

/** Observation paired with an explicit caller-supplied text content category. */
export type CategorizedItemSizeObservation = {
  observation: ItemSizeObservation;
  category: TextContentCategory;
};

/** Per-item comparison result annotated with its supplied text category. */
export type CategorizedItemEstimateComparison = ItemEstimateComparison & {
  category: TextContentCategory;
};

/** Per-category aggregate of item estimate errors within one measurement source. */
export type TextContentErrorGroup = {
  category: TextContentCategory;
  /** Number of observations with a known measured token count (including 0). */
  sampleCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  unknownCount: number;
  /** Sum of (estimatedTokens - measuredTokens) across measured observations. */
  totalSignedError: number;
  /** Sum of |estimatedTokens - measuredTokens| across measured observations. */
  totalAbsoluteError: number;
  /** Mean of (estimatedTokens - measuredTokens), or null without measured samples. */
  meanSignedError: number | null;
  /** Mean of |estimatedTokens - measuredTokens|, or null without measured samples. */
  meanAbsoluteError: number | null;
};

/** Error breakdown by text content category for a single measurement source. */
export type SourceTextContentErrorReport = {
  source: string;
  sampleCount: number;
  unknownCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
  meanSignedError: number | null;
  meanAbsoluteError: number | null;
  categories: TextContentErrorGroup[];
};

/** Offline report breaking item estimation errors down by source and text category. */
export type EstimateErrorByTextContentReport = {
  items: CategorizedItemEstimateComparison[];
  sampleCount: number;
  unknownCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
  meanSignedError: number | null;
  meanAbsoluteError: number | null;
  sources: SourceTextContentErrorReport[];
};

type ErrorAccumulator = {
  sampleCount: number;
  unknownCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
};

const CATEGORY_ORDER: readonly TextContentCategory[] = [
  "prose",
  "structured",
  "mixed",
];

function isTextContentCategory(value: unknown): value is TextContentCategory {
  return value === "prose" || value === "structured" || value === "mixed";
}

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

function createAccumulator(): ErrorAccumulator {
  return {
    sampleCount: 0,
    unknownCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
  };
}

function recordItem(
  accumulator: ErrorAccumulator,
  item: ItemEstimateComparison,
): void {
  if (item.status === "unknown") {
    accumulator.unknownCount += 1;
    return;
  }

  accumulator.sampleCount += 1;
  accumulator.totalSignedError += item.signedError;
  accumulator.totalAbsoluteError += item.absoluteError;
}

function finalizeAccumulator(accumulator: ErrorAccumulator): {
  sampleCount: number;
  unknownCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
  meanSignedError: number | null;
  meanAbsoluteError: number | null;
} {
  const totalSignedError = normalizeZero(accumulator.totalSignedError);
  const totalAbsoluteError = normalizeZero(accumulator.totalAbsoluteError);
  return {
    sampleCount: accumulator.sampleCount,
    unknownCount: accumulator.unknownCount,
    totalSignedError,
    totalAbsoluteError,
    meanSignedError:
      accumulator.sampleCount === 0
        ? null
        : normalizeZero(totalSignedError / accumulator.sampleCount),
    meanAbsoluteError:
      accumulator.sampleCount === 0
        ? null
        : normalizeZero(totalAbsoluteError / accumulator.sampleCount),
  };
}

/**
 * Reuse compareItemEstimates and break down estimation errors by explicit
 * caller-supplied text category within each measurement source. No item text
 * is emitted in returned reports or validation errors.
 */
export function reportEstimateErrorByTextContent(
  entries: readonly CategorizedItemSizeObservation[],
): EstimateErrorByTextContentReport {
  if (!Array.isArray(entries)) {
    throw new TypeError("Entries must be an array");
  }

  const observations: ItemSizeObservation[] = [];
  const categories: TextContentCategory[] = [];

  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) {
      throw new TypeError("Each entry must be an object");
    }

    const { category, observation } = entry;
    if (!isTextContentCategory(category)) {
      throw new TypeError(
        'Entry category must be "prose", "structured", or "mixed"',
      );
    }

    categories.push(category);
    observations.push(observation);
  }

  const summary = compareItemEstimates(observations);
  const overall = createAccumulator();
  const bySource = new Map<
    string,
    {
      totals: ErrorAccumulator;
      byCategory: Map<TextContentCategory, ErrorAccumulator>;
    }
  >();

  const items: CategorizedItemEstimateComparison[] = summary.items.map(
    (item, index) => {
      const category = categories[index];
      recordItem(overall, item);

      let sourceBucket = bySource.get(item.source);
      if (!sourceBucket) {
        sourceBucket = {
          totals: createAccumulator(),
          byCategory: new Map<TextContentCategory, ErrorAccumulator>(),
        };
        bySource.set(item.source, sourceBucket);
      }

      recordItem(sourceBucket.totals, item);

      let categoryBucket = sourceBucket.byCategory.get(category);
      if (!categoryBucket) {
        categoryBucket = createAccumulator();
        sourceBucket.byCategory.set(category, categoryBucket);
      }

      recordItem(categoryBucket, item);

      return {
        ...item,
        category,
      };
    },
  );

  const sources: SourceTextContentErrorReport[] = [...bySource.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([source, bucket]) => {
      const categoryGroups: TextContentErrorGroup[] = [];
      for (const category of CATEGORY_ORDER) {
        const categoryBucket = bucket.byCategory.get(category);
        if (!categoryBucket) {
          continue;
        }
        categoryGroups.push({
          category,
          ...finalizeAccumulator(categoryBucket),
        });
      }

      return {
        source,
        ...finalizeAccumulator(bucket.totals),
        categories: categoryGroups,
      };
    });

  return {
    items,
    ...finalizeAccumulator(overall),
    sources,
  };
}
