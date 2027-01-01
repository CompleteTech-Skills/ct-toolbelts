import { CATEGORIES, type Category, type IndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type CategoryLabelledExample = {
  entry: IndexEntry;
  expected?: Category;
};

export type CategoryMetric = {
  support: number;
  predicted: number;
  truePositive: number;
  precision: number | undefined;
  recall: number | undefined;
};

export type CategoryPrecisionRecall = {
  categories: Record<Category, CategoryMetric>;
  stated: number;
  abstentions: number;
  incorrect: number;
  unlabelled: number;
  macro: {
    precision: number | undefined;
    precisionDefined: number;
    recall: number | undefined;
    recallDefined: number;
  };
};

export function measureCategoryPrecisionRecall(
  examples: readonly CategoryLabelledExample[],
): CategoryPrecisionRecall {
  const counts = Object.fromEntries(
    CATEGORIES.map((category) => [
      category,
      { support: 0, predicted: 0, truePositive: 0 },
    ]),
  ) as Record<
    Category,
    { support: number; predicted: number; truePositive: number }
  >;
  let stated = 0;
  let abstentions = 0;
  let incorrect = 0;
  let unlabelled = 0;

  for (const example of examples) {
    if (example.entry.category?.origin === "stated") {
      stated++;
      continue;
    }
    if (example.expected === undefined) {
      unlabelled++;
      continue;
    }

    const expected: unknown = example.expected;
    if (!CATEGORIES.some((category) => category === expected)) {
      throw new TypeError(
        `Invalid review category ${JSON.stringify(expected)} for sample ${JSON.stringify(example.entry.id)}`,
      );
    }
    const expectedCategory = expected as Category;
    counts[expectedCategory].support++;
    const input: IndexEntry = { ...example.entry };
    delete input.category;
    const predicted = inferFields(input).category?.value;
    if (predicted === undefined) {
      abstentions++;
      continue;
    }
    counts[predicted].predicted++;
    if (predicted === expectedCategory) {
      counts[predicted].truePositive++;
    } else {
      incorrect++;
    }
  }

  const categories = Object.fromEntries(
    CATEGORIES.map((category) => {
      const count = counts[category];
      return [
        category,
        {
          ...count,
          precision:
            count.predicted === 0
              ? undefined
              : count.truePositive / count.predicted,
          recall:
            count.support === 0
              ? undefined
              : count.truePositive / count.support,
        },
      ];
    }),
  ) as Record<Category, CategoryMetric>;

  const precisionValues = CATEGORIES.map(
    (category) => categories[category].precision,
  ).filter((value): value is number => value !== undefined);
  const recallValues = CATEGORIES.map(
    (category) => categories[category].recall,
  ).filter((value): value is number => value !== undefined);

  return {
    categories,
    stated,
    abstentions,
    incorrect,
    unlabelled,
    macro: {
      precision:
        precisionValues.length === 0
          ? undefined
          : precisionValues.reduce((sum, value) => sum + value, 0) /
            precisionValues.length,
      precisionDefined: precisionValues.length,
      recall:
        recallValues.length === 0
          ? undefined
          : recallValues.reduce((sum, value) => sum + value, 0) /
            recallValues.length,
      recallDefined: recallValues.length,
    },
  };
}
