import { startAgentQuery, type AgentQueryPage } from "./agent-query-pages.ts";
import type { IndexEntry } from "./index-entry.ts";
import type { IndexQuery } from "./index-search.ts";
import type { LocalIndex } from "./local-index.ts";

const DEFAULT_PAGE_SIZE = 5;
const MAX_PAGE_SIZE = 50;

export type LocatedQueryPage = {
  readonly status: "found";
  readonly ref: string;
  readonly pageNumber: number;
  readonly totalPages: number;
  readonly row: number;
  readonly rank: number;
  readonly offset: number;
  readonly total: number;
  readonly pageSize: number;
  readonly hiddenTotal: number;
  readonly page: AgentQueryPage;
};

export type AbsentQueryPage = {
  readonly status: "not-found";
  readonly ref: string;
  readonly total: number;
  readonly totalPages: number;
  readonly pageSize: number;
  readonly hiddenTotal: number;
};

export type QueryPageLocation = LocatedQueryPage | AbsentQueryPage;

function cloneSearchQuery(query: IndexQuery): {
  query: IndexQuery;
  pageSize: number;
} {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }
  const pageSize = query.limit ?? DEFAULT_PAGE_SIZE;
  if (
    typeof pageSize !== "number" ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_PAGE_SIZE
  ) {
    throw new RangeError(
      `query.limit must be an integer from 1 to ${MAX_PAGE_SIZE}`,
    );
  }
  const cloned: IndexQuery = {
    limit: pageSize,
    offset: 0,
  };
  if (query.text !== undefined) {
    cloned.text = query.text;
  }
  if (query.filters !== undefined) {
    if (
      query.filters === null ||
      typeof query.filters !== "object" ||
      Array.isArray(query.filters)
    ) {
      throw new TypeError("query.filters must be an object");
    }
    cloned.filters = { ...query.filters };
  }
  return { query: cloned, pageSize };
}

function makeAbsent(
  ref: string,
  total: number,
  totalPages: number,
  pageSize: number,
  hiddenTotal: number,
): AbsentQueryPage {
  return Object.freeze({
    status: "not-found",
    ref,
    total,
    totalPages,
    pageSize,
    hiddenTotal,
  });
}

/**
 * Locate the compact agent query page containing an exact raw entry reference
 * within a fixed snapshot of the provided index.
 *
 * Uses a dedicated {@link AgentQuerySession} over a cloned snapshot so the
 * caller's ongoing next-page sequence is untouched and subsequent index
 * refreshes cannot shift pages during lookup. Matches strictly against
 * `page.refs` without parsing displayed names or decoding printed JSON.
 */
export function locateQueryPage(
  index: Pick<LocalIndex, "all">,
  query: IndexQuery,
  targetRef: string,
): QueryPageLocation {
  if (
    index === null ||
    typeof index !== "object" ||
    typeof index.all !== "function"
  ) {
    throw new TypeError("index must provide an all() method");
  }
  if (typeof targetRef !== "string") {
    throw new TypeError("targetRef must be a string");
  }

  const { query: pageQuery, pageSize } = cloneSearchQuery(query);
  const snapshot: IndexEntry[] = index
    .all()
    .map((entry) => structuredClone(entry));
  const session = startAgentQuery({ all: () => snapshot }, pageQuery);

  let current: AgentQueryPage | undefined = session.firstPage;
  const total = current.total;
  const hiddenTotal = current.hiddenTotal;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);

  if (targetRef.length === 0 || total === 0) {
    return makeAbsent(targetRef, total, totalPages, pageSize, hiddenTotal);
  }

  let seen = 0;
  let pageNumber = 1;
  while (current !== undefined && pageNumber <= totalPages && seen < total) {
    const rowIndex = current.refs.indexOf(targetRef);
    if (rowIndex !== -1) {
      return Object.freeze({
        status: "found",
        ref: targetRef,
        pageNumber,
        totalPages,
        row: rowIndex + 1,
        rank: current.offset + rowIndex + 1,
        offset: current.offset,
        total,
        pageSize,
        hiddenTotal: current.hiddenTotal,
        page: current,
      });
    }

    if (current.refs.length === 0) {
      break;
    }
    seen += current.refs.length;

    if (
      current.nextOffset === undefined ||
      current.nextOffset <= current.offset ||
      current.nextOffset >= total
    ) {
      break;
    }

    current = session.nextPage(current);
    pageNumber += 1;
  }

  return makeAbsent(targetRef, total, totalPages, pageSize, hiddenTotal);
}
