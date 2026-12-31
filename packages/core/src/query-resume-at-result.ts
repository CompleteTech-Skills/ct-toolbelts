import type { IndexSearchResult } from "./index-search.ts";
import type { LocalQuerySession } from "./local-query-pages.ts";

export type QueryResumeNotVisibleResult = {
  status: "not-visible";
  id: string;
  pageSize: number;
  total: number;
  totalPages: number;
  hidden: IndexSearchResult["hidden"];
};

export type QueryResumeFoundResult = {
  status: "found";
  id: string;
  pageSize: number;
  offset: number;
  pageNumber: number;
  totalPages: number;
  position: number;
  positionInPage: number;
  total: number;
  page: IndexSearchResult;
};

export type QueryResumeAtResult =
  QueryResumeFoundResult | QueryResumeNotVisibleResult;

const SCAN_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 50;

function cloneHidden(
  hidden: IndexSearchResult["hidden"],
): IndexSearchResult["hidden"] {
  return {
    total: hidden.total,
    best: hidden.best.map((hit) => ({
      id: hit.id,
      line: hit.line,
      hiddenBy: [...hit.hiddenBy],
    })),
  };
}

/**
 * Locate the shortlist page containing a previously displayed raw result id
 * at a requested page size using a local query session's existing snapshot.
 *
 * Uses `session.readPage` so the session's implicit next-page cursor is left
 * unchanged and returns the located `IndexSearchResult` with its `hidden`
 * filter explanations and `nextOffset` ready for explicit `nextPage` calls.
 */
export function resumeQueryAtResult(
  session: LocalQuerySession,
  resultId: string,
  pageSize: number,
): QueryResumeAtResult {
  if (
    session === null ||
    typeof session !== "object" ||
    typeof session.readPage !== "function" ||
    session.result === undefined
  ) {
    throw new TypeError("session must be a local query session");
  }
  if (typeof resultId !== "string") {
    throw new TypeError("resultId must be a string");
  }
  if (
    typeof pageSize !== "number" ||
    !Number.isInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > MAX_PAGE_SIZE
  ) {
    throw new RangeError(
      `pageSize must be an integer from 1 to ${MAX_PAGE_SIZE}`,
    );
  }

  const total = session.result.total;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);

  if (resultId.length === 0 || total === 0) {
    return {
      status: "not-visible",
      id: resultId,
      pageSize,
      total,
      totalPages,
      hidden: cloneHidden(session.result.hidden),
    };
  }

  let index = -1;
  for (let offset = 0; offset < total; offset += SCAN_PAGE_SIZE) {
    const chunk = session.readPage({ offset, limit: SCAN_PAGE_SIZE });
    const localIndex = chunk.hits.findIndex((hit) => hit.id === resultId);
    if (localIndex !== -1) {
      index = offset + localIndex;
      break;
    }
  }

  if (index === -1) {
    return {
      status: "not-visible",
      id: resultId,
      pageSize,
      total,
      totalPages,
      hidden: cloneHidden(session.result.hidden),
    };
  }

  const pageIndex = Math.floor(index / pageSize);
  const offset = pageIndex * pageSize;
  const pageNumber = pageIndex + 1;
  const position = index + 1;
  const positionInPage = (index % pageSize) + 1;
  const page = session.readPage({ offset, limit: pageSize });

  if (page.hits[positionInPage - 1]?.id !== resultId) {
    return {
      status: "not-visible",
      id: resultId,
      pageSize,
      total,
      totalPages,
      hidden: cloneHidden(session.result.hidden),
    };
  }

  return {
    status: "found",
    id: resultId,
    pageSize,
    offset,
    pageNumber,
    totalPages,
    position,
    positionInPage,
    total,
    page,
  };
}
