import type { IndexEntry } from "./index-entry.ts";
import {
  explainRankingOrder,
  searchIndex,
  type IndexFilters,
  type IndexQuery,
  type RankingReason,
} from "./index-search.ts";

const MAX_REPORTED = 3;
const PAGE_SIZE = 50;
const FILTER_FIELDS: readonly (keyof IndexFilters)[] = [
  "kind",
  "category",
  "task",
  "useCase",
];

export type HiddenHigherRankedHit = {
  id: string;
  unfilteredPosition: number;
  blockingFields: (keyof IndexFilters)[];
  comparedWith: string;
  decidedBy: RankingReason;
};

export type QueryHiddenHigherRankedHits = {
  firstVisibleId?: string;
  total: number;
  hidden: HiddenHigherRankedHit[];
};

/** Explain the strongest filter-hidden word matches ahead of the first hit on
 * the requested page. The result is deliberately capped at three entries. */
export function queryHiddenHigherRankedHits(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryHiddenHigherRankedHits {
  const { text, filters = {}, limit, offset = 0 } = query;
  const filteredPage = searchIndex(entries, query);
  const firstVisibleId = filteredPage.hits[0]?.id;
  const hasActiveFilter = FILTER_FIELDS.some((field) => {
    const value = filters[field];
    return value !== undefined && (typeof value !== "string" || value.trim());
  });
  if (
    !hasActiveFilter ||
    text === undefined ||
    !/[\p{L}\p{M}\p{N}]/u.test(text)
  ) {
    return {
      ...(firstVisibleId === undefined ? {} : { firstVisibleId }),
      total: 0,
      hidden: [],
    };
  }

  const unfilteredQuery: IndexQuery = { text, limit: PAGE_SIZE };
  const unfiltered = [];
  let unfilteredOffset = 0;
  while (true) {
    const page = searchIndex(entries, {
      ...unfilteredQuery,
      offset: unfilteredOffset,
    });
    unfiltered.push(...page.hits);
    if (page.nextOffset === undefined) break;
    unfilteredOffset = page.nextOffset;
  }

  if (firstVisibleId === undefined) {
    return { total: 0, hidden: [] };
  }
  const visibleIds = new Set<string>();
  let visibleOffset = 0;
  while (true) {
    const page = searchIndex(entries, {
      text,
      filters,
      limit: PAGE_SIZE,
      offset: visibleOffset,
    });
    for (const item of page.hits) visibleIds.add(item.id);
    if (page.nextOffset === undefined) break;
    visibleOffset = page.nextOffset;
  }
  const comparisonQuery: IndexQuery = { text };
  const hidden: HiddenHigherRankedHit[] = [];
  let total = 0;
  for (const [index, hit] of unfiltered.entries()) {
    if (visibleIds.has(hit.id)) continue;
    const comparison = explainRankingOrder(
      entries,
      comparisonQuery,
      hit.id,
      firstVisibleId,
    );
    if (comparison === undefined || comparison.ordered[0] !== hit.id) continue;
    total += 1;
    if (hidden.length >= MAX_REPORTED) continue;

    const blocked = searchIndex(
      entries.filter((entry) => entry.id === hit.id),
      query,
    ).hidden.best.find((item) => item.id === hit.id)?.hiddenBy;
    if (blocked === undefined) continue;
    hidden.push({
      id: hit.id,
      unfilteredPosition: index + 1,
      blockingFields: [...blocked],
      comparedWith: firstVisibleId,
      decidedBy: comparison.decidedBy,
    });
  }

  return {
    firstVisibleId,
    total,
    hidden,
  };
}
