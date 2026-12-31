import type { IndexEntry } from "./index-entry.ts";
import {
  entryDetails,
  searchIndex,
  searchIndexWithEvidence,
  type RankedEvidence,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";
import { inferFields } from "./infer-fields.ts";
import type { LocalIndex } from "./local-index.ts";

export type LocalQueryPageOptions = {
  limit?: number;
  offset?: number;
};

export type LocalQuerySession = {
  readonly result: IndexSearchResult;
  rankedEvidence(): RankedEvidence[];
  page(options?: LocalQueryPageOptions): IndexSearchResult;
  readPage(options?: LocalQueryPageOptions): IndexSearchResult;
  nextPage(current?: IndexSearchResult): IndexSearchResult | undefined;
  details(id: string): IndexEntry | undefined;
};

function cloneQuery(query: IndexQuery): IndexQuery {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }
  const cloned: IndexQuery = {};
  if (query.text !== undefined) cloned.text = query.text;
  if (query.limit !== undefined) cloned.limit = query.limit;
  if (query.offset !== undefined) cloned.offset = query.offset;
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
  return cloned;
}

export function startLocalQuery(
  index: Pick<LocalIndex, "all">,
  query: IndexQuery,
): LocalQuerySession {
  if (
    index === null ||
    typeof index !== "object" ||
    typeof index.all !== "function"
  ) {
    throw new TypeError("index must provide an all() method");
  }

  const baseQuery = cloneQuery(query);
  const snapshot: readonly IndexEntry[] = index
    .all()
    .map((entry) => inferFields(structuredClone(entry)));
  const { result: firstPage, evidence } = searchIndexWithEvidence(
    snapshot,
    baseQuery,
  );
  let lastNextOffset = firstPage.nextOffset;

  const readPage = (options?: LocalQueryPageOptions): IndexSearchResult => {
    const nextQuery: IndexQuery = {
      ...baseQuery,
      limit: options?.limit ?? baseQuery.limit,
      offset: options?.offset ?? 0,
    };
    return searchIndex(snapshot, nextQuery);
  };
  const page = (options?: LocalQueryPageOptions): IndexSearchResult => {
    const result = readPage(options);
    lastNextOffset = result.nextOffset;
    return result;
  };

  return {
    result: firstPage,
    rankedEvidence: () => structuredClone(evidence),
    page,
    readPage,
    nextPage(current?: IndexSearchResult): IndexSearchResult | undefined {
      const offset =
        current === undefined ? lastNextOffset : current.nextOffset;
      if (offset === undefined) return undefined;
      return page({ offset });
    },
    details(id: string): IndexEntry | undefined {
      return entryDetails(snapshot, id);
    },
  };
}
