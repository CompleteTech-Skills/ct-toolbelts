import type { IndexEntry } from "./index-entry.ts";
import {
  explainRankingOrder,
  searchIndex,
  type IndexQuery,
  type IndexSearchResult,
  type RankingComparison,
} from "./index-search.ts";

const SCAN_PAGE_SIZE = 50;

export type ShortlistBoundaryTie = {
  /** Ranking mode reported by explainRankingOrder. */
  mode: RankingComparison["mode"];
  /** Tie-breaker that resolved the page cutoff. Always "id" when reported. */
  decidedBy: "id";
  /** Number of tied entries in this boundary group on the current page. */
  onPageCount: number;
  /** Number of tied entries in this boundary group on later pages. */
  followingCount: number;
  /** Continuation offset (same as result.nextOffset) for seeing the rest. */
  nextOffset: number;
  /** Distinct matched query words shared by the tied group. */
  distinctWords: number;
  /** Total field weight sum shared by the tied group. */
  weightSum: number;
  /** ID of the last entry on the current page. */
  lastPageId: string;
  /** ID of the first entry after the page cutoff. */
  nextPageFirstId: string;
};

export type QueryShortlistBoundaryTies = {
  /** Unchanged page result returned by searchIndex. */
  result: IndexSearchResult;
  /** Tie metadata when the page cutoff splits an ID-ordered group, else null. */
  boundaryTie: ShortlistBoundaryTie | null;
};

/**
 * Run searchIndex for the requested query and report when the page cutoff ends
 * inside a group of equally relevant results resolved solely by ID.
 */
export function queryShortlistBoundaryTies(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryShortlistBoundaryTies {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }

  const result = searchIndex(entries, query);
  if (result.hits.length === 0 || result.nextOffset === undefined) {
    return { result, boundaryTie: null };
  }

  const lastHit = result.hits[result.hits.length - 1];
  const nextOffset = result.nextOffset;
  const nextPage = searchIndex(entries, {
    ...query,
    offset: nextOffset,
    limit: 1,
  });
  const nextFirstHit = nextPage.hits[0];
  if (nextFirstHit === undefined) {
    return { result, boundaryTie: null };
  }

  const boundaryComparison = explainRankingOrder(
    entries,
    query,
    lastHit.id,
    nextFirstHit.id,
  );
  if (
    boundaryComparison === undefined ||
    boundaryComparison.decidedBy !== "id"
  ) {
    return { result, boundaryTie: null };
  }

  let onPageCount = 1;
  for (let i = result.hits.length - 2; i >= 0; i -= 1) {
    const candidate = result.hits[i];
    const comparison = explainRankingOrder(
      entries,
      query,
      candidate.id,
      lastHit.id,
    );
    if (comparison === undefined || comparison.decidedBy !== "id") {
      break;
    }
    onPageCount += 1;
  }

  let followingCount = 1;
  let scanOffset: number | undefined = nextOffset + 1;
  while (scanOffset !== undefined && scanOffset < result.total) {
    const chunk = searchIndex(entries, {
      ...query,
      offset: scanOffset,
      limit: SCAN_PAGE_SIZE,
    });
    if (chunk.hits.length === 0) break;

    let stopped = false;
    for (const candidate of chunk.hits) {
      const comparison = explainRankingOrder(
        entries,
        query,
        lastHit.id,
        candidate.id,
      );
      if (comparison === undefined || comparison.decidedBy !== "id") {
        stopped = true;
        break;
      }
      followingCount += 1;
    }

    if (stopped) break;
    scanOffset = chunk.nextOffset;
  }

  return {
    result,
    boundaryTie: {
      mode: boundaryComparison.mode,
      decidedBy: "id",
      onPageCount,
      followingCount,
      nextOffset,
      distinctWords: boundaryComparison.first.distinctWords,
      weightSum: boundaryComparison.first.weightSum,
      lastPageId: lastHit.id,
      nextPageFirstId: nextFirstHit.id,
    },
  };
}
