import type { IndexEntry } from "./index-entry.ts";
import {
  searchIndex,
  hasEffectiveQueryText,
  type IndexFilters,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";

export type FilterCounterfactuals = {
  /** Text matches that fail at least one active filter in the original query. */
  hiddenMatches: number;
  /** Distinct extra matches gained by removing each filter on its own. */
  additionalMatches: Partial<Record<keyof IndexFilters, number>>;
};

export type SearchIndexWithCounterfactualsResult = IndexSearchResult & {
  filterCounterfactuals?: FilterCounterfactuals;
};

export type SearchIndexWithCounterfactualsOptions = {
  includeExplanation?: boolean;
};

const FILTER_KEYS: readonly (keyof IndexFilters)[] = [
  "kind",
  "category",
  "task",
  "useCase",
];

function hasText(text: string | undefined): boolean {
  return hasEffectiveQueryText(text);
}

function hasFilters(filters: IndexFilters): boolean {
  return (
    filters.kind !== undefined ||
    filters.category !== undefined ||
    hasEffectiveQueryText(filters.task) ||
    hasEffectiveQueryText(filters.useCase)
  );
}

/**
 * Search normally, optionally adding all-page counts for relaxing each active
 * filter independently. The base result keeps the exact searchIndex shape.
 */
export function searchIndexWithCounterfactuals(
  entries: readonly IndexEntry[],
  query: IndexQuery,
  options: SearchIndexWithCounterfactualsOptions = {},
): SearchIndexWithCounterfactualsResult {
  const result = searchIndex(entries, query);
  if (options.includeExplanation === false) return result;

  const activeFilters = FILTER_KEYS.filter((key) => {
    const value = query.filters?.[key];
    return key === "task" || key === "useCase"
      ? hasEffectiveQueryText(value)
      : value !== undefined;
  });
  const additionalMatches: Partial<Record<keyof IndexFilters, number>> = {};
  for (const key of activeFilters) {
    const filters = { ...query.filters };
    delete filters[key];
    const relaxedQuery = { ...query, filters };
    additionalMatches[key] =
      (!hasText(relaxedQuery.text) && !hasFilters(filters)
        ? entries.length
        : searchIndex(entries, relaxedQuery).total) - result.total;
  }

  return {
    ...result,
    filterCounterfactuals: {
      hiddenMatches: result.hidden.total,
      additionalMatches,
    },
  };
}
