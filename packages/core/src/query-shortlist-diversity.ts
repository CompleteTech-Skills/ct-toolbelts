import type { IndexEntry } from "./index-entry.ts";
import {
  searchAllIndexHits,
  searchIndexWithEvidence,
  validateIndexPagination,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";

type Kind = IndexEntry["kind"]["value"];

export type ShortlistKindCounts = {
  firstPageCount: number;
  visibleCount: number;
  /** One-based position after filtering, or null when no hit is visible. */
  firstVisibleRank: number | null;
  /** Word matches excluded by filters, regardless of page size. */
  filteredOutCount: number;
};

export type QueryShortlistDiversity = {
  firstPage: IndexSearchResult;
  byKind: Record<Kind, ShortlistKindCounts>;
  /** In order of first appearance in the visible ranking. */
  laterOnlyKinds: Kind[];
};

function emptyCounts(): ShortlistKindCounts {
  return {
    firstPageCount: 0,
    visibleCount: 0,
    firstVisibleRank: null,
    filteredOutCount: 0,
  };
}

/**
 * Compare the first page with the complete local ranking. A valid continuation
 * offset is reset to zero so the cutoff always describes the initial shortlist.
 */
export function queryShortlistDiversity(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryShortlistDiversity {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }
  const { limit } = validateIndexPagination({
    limit: query.limit,
    offset: query.offset,
  });
  const { text, filters } = query;
  const { result: firstPage, evidence: visible } = searchIndexWithEvidence(
    entries,
    { text, filters, limit, offset: 0 },
  );
  const remaining = new Map<string, Kind>();
  for (const entry of entries) {
    if (remaining.has(entry.id))
      throw new TypeError("duplicate index entry id");
    remaining.set(entry.id, entry.kind.value);
  }

  const byKind = {
    skill: emptyCounts(),
    tool: emptyCounts(),
    belt: emptyCounts(),
  };
  const laterOnlyKinds: Kind[] = [];

  for (const [index, hit] of visible.entries()) {
    const kind = remaining.get(hit.id)!;
    remaining.delete(hit.id);
    const counts = byKind[kind];
    const onFirstPage = index < firstPage.hits.length;
    if (counts.firstVisibleRank === null) {
      counts.firstVisibleRank = index + 1;
      if (!onFirstPage) laterOnlyKinds.push(kind);
    }
    counts.visibleCount++;
    if (onFirstPage) counts.firstPageCount++;
  }

  // The hidden preview is capped. Compare all text matches with the complete
  // visible set so later pages and unrelated entries cannot count as exclusions.
  if (firstPage.hidden.total > 0 && text !== undefined) {
    const unfiltered = searchAllIndexHits(entries, text, {});
    for (const hit of unfiltered.hits) {
      const kind = remaining.get(hit.id);
      if (kind !== undefined) byKind[kind].filteredOutCount++;
    }
  }

  return { firstPage, byKind, laterOnlyKinds };
}
