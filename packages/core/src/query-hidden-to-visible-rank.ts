import type { IndexEntry } from "./index-entry.ts";
import {
  hasEffectiveQueryText,
  searchIndex,
  type FieldMatch,
  type IndexFilters,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";

export type RelaxableFilter = keyof IndexFilters;

export type HiddenToVisibleNoMatchReason =
  "missing-id" | "no-effective-text" | "already-visible" | "not-hidden-match";

export type HiddenToVisibleRankResult =
  | {
      status: "visible";
      id: string;
      relaxedFilter: RelaxableFilter;
      originalPage: IndexSearchResult;
      rank: number;
      index: number;
      total: number;
      page: number;
      pageOffset: number;
      pageSize: number;
      positionOnPage: number;
      itemsOnPage: number;
      totalPages: number;
      line: string;
      matched: FieldMatch[];
    }
  | {
      status: "still-hidden";
      id: string;
      relaxedFilter: RelaxableFilter;
      originalPage: IndexSearchResult;
      remainingHiddenBy: RelaxableFilter[];
      line: string;
    }
  | {
      status: "no-match";
      id: string;
      relaxedFilter: RelaxableFilter;
      reason: HiddenToVisibleNoMatchReason;
      originalPage: IndexSearchResult;
    };

const DEFAULT_LIMIT = 5;
const SCAN_PAGE_SIZE = 50;
const FILTER_KEYS: ReadonlySet<RelaxableFilter> = new Set([
  "kind",
  "category",
  "task",
  "useCase",
]);

function isRelaxableFilter(value: unknown): value is RelaxableFilter {
  return typeof value === "string" && FILTER_KEYS.has(value as RelaxableFilter);
}

/**
 * Explain where a hidden word match would appear in the normal search order
 * over the same snapshot if one filter were removed. Never changes ranking,
 * preserves the original page, and exposes only searchIndex result fields.
 */
export function queryHiddenToVisibleRank(
  entries: readonly IndexEntry[],
  query: IndexQuery,
  id: string,
  relaxedFilter: RelaxableFilter,
): HiddenToVisibleRankResult {
  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }
  if (typeof id !== "string" || id.length === 0) {
    throw new TypeError("id must be a non-empty string");
  }
  if (!isRelaxableFilter(relaxedFilter)) {
    throw new TypeError(
      "relaxedFilter must be one of kind, category, task, or useCase",
    );
  }

  const originalPage = searchIndex(entries, query);
  const pageSize = query.limit ?? DEFAULT_LIMIT;

  if (!hasEffectiveQueryText(query.text)) {
    return {
      status: "no-match",
      id,
      relaxedFilter,
      reason: "no-effective-text",
      originalPage,
    };
  }

  const target = entries.find((entry) => entry.id === id);
  if (target === undefined) {
    return {
      status: "no-match",
      id,
      relaxedFilter,
      reason: "missing-id",
      originalPage,
    };
  }

  const singleOriginal = searchIndex([target], {
    text: query.text,
    filters: query.filters,
    limit: 1,
  });
  if (singleOriginal.total > 0) {
    return {
      status: "no-match",
      id,
      relaxedFilter,
      reason: "already-visible",
      originalPage,
    };
  }
  if (singleOriginal.hidden.total === 0) {
    return {
      status: "no-match",
      id,
      relaxedFilter,
      reason: "not-hidden-match",
      originalPage,
    };
  }

  const relaxedFilters: IndexFilters = { ...query.filters };
  delete relaxedFilters[relaxedFilter];

  const singleRelaxed = searchIndex([target], {
    text: query.text,
    filters: relaxedFilters,
    limit: 1,
  });
  if (singleRelaxed.hidden.total > 0) {
    const hiddenHit = singleRelaxed.hidden.best[0];
    return {
      status: "still-hidden",
      id,
      relaxedFilter,
      originalPage,
      remainingHiddenBy: [...hiddenHit.hiddenBy],
      line: hiddenHit.line,
    };
  }
  if (singleRelaxed.total === 0) {
    return {
      status: "no-match",
      id,
      relaxedFilter,
      reason: "not-hidden-match",
      originalPage,
    };
  }

  let offset = 0;
  for (;;) {
    const scan = searchIndex(entries, {
      text: query.text,
      filters: relaxedFilters,
      limit: SCAN_PAGE_SIZE,
      offset,
    });
    const localIndex = scan.hits.findIndex((hit) => hit.id === id);
    if (localIndex !== -1) {
      const hit = scan.hits[localIndex];
      const index = offset + localIndex;
      const total = scan.total;
      const page = Math.floor(index / pageSize) + 1;
      const pageOffset = (page - 1) * pageSize;
      const positionOnPage = (index % pageSize) + 1;
      const totalPages = Math.ceil(total / pageSize);
      const itemsOnPage = Math.min(pageSize, total - pageOffset);

      return {
        status: "visible",
        id,
        relaxedFilter,
        originalPage,
        rank: index + 1,
        index,
        total,
        page,
        pageOffset,
        pageSize,
        positionOnPage,
        itemsOnPage,
        totalPages,
        line: hit.line,
        matched: hit.matched.map((match) => ({ ...match })),
      };
    }

    if (scan.nextOffset === undefined) {
      return {
        status: "no-match",
        id,
        relaxedFilter,
        reason: "not-hidden-match",
        originalPage,
      };
    }
    offset = scan.nextOffset;
  }
}
