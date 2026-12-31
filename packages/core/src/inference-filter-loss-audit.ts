import type { Category, IndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";
import { searchIndex } from "./index-search.ts";

export type InferenceFilterLossFixture = {
  entry: IndexEntry;
  reviewedCategory: Category;
};

export type InferenceFilterLossQuery = {
  id: string;
  text: string;
  category: Category;
};

export type FilterLossIds = {
  count: number;
  denominator: number;
  ids: { queryId: string; entryId: string }[];
};

export type InferenceFilterLossReport = {
  evidence: "synthetic fixtures; not empirical listings";
  pairDenominator: number;
  relevantPairs: number;
  unfilteredVisible: number;
  inferredFilterVisible: number;
  reviewedFilterVisible: number;
  inferredFilterVisibleIds: string[];
  missingBeforeFiltering: FilterLossIds;
  inferenceAbstentions: FilterLossIds;
  misclassifications: FilterLossIds;
};

function validate(
  fixtures: readonly InferenceFilterLossFixture[],
  queries: readonly InferenceFilterLossQuery[],
): void {
  const entryIds = new Set<string>();
  for (const fixture of fixtures) {
    if (!fixture.entry.id.trim())
      throw new TypeError("fixture entry ID must not be empty");
    if (entryIds.has(fixture.entry.id)) {
      throw new TypeError(`duplicate fixture entry ID: ${fixture.entry.id}`);
    }
    entryIds.add(fixture.entry.id);
    if (fixture.entry.category?.origin === "stated") {
      throw new TypeError(
        `${fixture.entry.id} must not contain a stated category`,
      );
    }
  }
  const queryIds = new Set<string>();
  for (const query of queries) {
    if (!query.id.trim()) throw new TypeError("query ID must not be empty");
    if (queryIds.has(query.id))
      throw new TypeError(`duplicate query ID: ${query.id}`);
    queryIds.add(query.id);
  }
}

function allSearchIds(
  entries: readonly IndexEntry[],
  text: string,
  limit: number,
): Set<string> {
  const ids = new Set<string>();
  let offset = 0;
  while (true) {
    const page = searchIndex(entries, { text, limit, offset });
    for (const hit of page.hits) ids.add(hit.id);
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  return ids;
}

function emptyIds(denominator: number): FilterLossIds {
  return { count: 0, denominator, ids: [] };
}

/** Measures whether inferred categories hide reviewed relevant search results. */
export function auditInferenceFilterLoss(
  fixtures: readonly InferenceFilterLossFixture[],
  queries: readonly InferenceFilterLossQuery[],
  options: { limit?: number } = {},
): InferenceFilterLossReport {
  validate(fixtures, queries);
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new RangeError("limit must be an integer from 1 to 50");
  }

  const inferredEntries = fixtures.map(({ entry }) =>
    inferFields(structuredClone(entry)),
  );
  const reviewedEntries = inferredEntries.map((entry) => {
    const reviewedCategory = fixtures.find(
      (fixture) => fixture.entry.id === entry.id,
    )!.reviewedCategory;
    return {
      ...structuredClone(entry),
      category: { value: reviewedCategory, origin: "stated" as const },
    };
  });
  const pairDenominator = fixtures.length * queries.length;
  let relevantPairs = 0;
  let unfilteredVisible = 0;
  let inferredFilterVisible = 0;
  let reviewedFilterVisible = 0;
  const inferredFilterVisibleIds: string[] = [];
  const missingBeforeFiltering = emptyIds(0);
  const inferenceAbstentions = emptyIds(0);
  const misclassifications = emptyIds(0);

  for (const query of queries) {
    const relevant = fixtures.filter(
      ({ reviewedCategory }) => reviewedCategory === query.category,
    );
    relevantPairs += relevant.length;
    const baseline = allSearchIds(inferredEntries, query.text, limit);
    const inferredResult = allSearchIds(
      inferredEntries.filter(
        (entry) => entry.category?.value === query.category,
      ),
      query.text,
      limit,
    );
    const reviewedResult = allSearchIds(
      reviewedEntries.filter(
        (entry) => entry.category?.value === query.category,
      ),
      query.text,
      limit,
    );
    unfilteredVisible += relevant.filter(({ entry }) =>
      baseline.has(entry.id),
    ).length;
    inferredFilterVisible += relevant.filter(
      ({ entry }) => baseline.has(entry.id) && inferredResult.has(entry.id),
    ).length;
    reviewedFilterVisible += relevant.filter(
      ({ entry }) => baseline.has(entry.id) && reviewedResult.has(entry.id),
    ).length;
    inferredFilterVisibleIds.push(
      ...relevant
        .filter(
          ({ entry }) => baseline.has(entry.id) && inferredResult.has(entry.id),
        )
        .map(({ entry }) => entry.id),
    );

    for (const fixture of relevant) {
      const pair = { queryId: query.id, entryId: fixture.entry.id };
      if (!baseline.has(fixture.entry.id)) {
        missingBeforeFiltering.ids.push(pair);
        continue;
      }
      const inferred = inferredEntries.find(({ id }) => id === fixture.entry.id)
        ?.category?.value;
      if (
        inferred === undefined ||
        (inferred === "other" && query.category !== "other")
      ) {
        inferenceAbstentions.ids.push(pair);
      } else if (inferred !== fixture.reviewedCategory) {
        misclassifications.ids.push(pair);
      }
    }
  }

  missingBeforeFiltering.count = missingBeforeFiltering.ids.length;
  missingBeforeFiltering.denominator = relevantPairs;
  inferenceAbstentions.count = inferenceAbstentions.ids.length;
  inferenceAbstentions.denominator = unfilteredVisible;
  misclassifications.count = misclassifications.ids.length;
  misclassifications.denominator = unfilteredVisible;
  return {
    evidence: "synthetic fixtures; not empirical listings",
    pairDenominator,
    relevantPairs,
    unfilteredVisible,
    inferredFilterVisible,
    reviewedFilterVisible,
    inferredFilterVisibleIds,
    missingBeforeFiltering,
    inferenceAbstentions,
    misclassifications,
  };
}
