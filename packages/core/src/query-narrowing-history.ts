import type { IndexEntry } from "./index-entry.ts";
import type { IndexQuery, IndexSearchResult } from "./index-search.ts";
import type { LocalIndex } from "./local-index.ts";
import {
  createQueryDetailNeighborNavigation,
  type QueryDetailNeighborNavigation,
} from "./query-detail-neighbor-navigation.ts";
import {
  startLocalQuery,
  type LocalQueryPageOptions,
  type LocalQuerySession,
} from "./local-query-pages.ts";

const DEFAULT_MAX_ENTRIES = 20;

export type QueryHistoryEntry = {
  readonly query: IndexQuery;
  readonly offset: number;
  readonly result: IndexSearchResult;
  readonly detailNeighbors: QueryDetailNeighborNavigation;
  details(id: string): IndexEntry | undefined;
};

export type QueryNarrowingHistoryOptions = {
  maxEntries?: number;
};

export type QueryNarrowingHistory = {
  readonly current: QueryHistoryEntry;
  readonly position: number;
  readonly size: number;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  query(nextQuery: IndexQuery): QueryHistoryEntry;
  page(options?: LocalQueryPageOptions): QueryHistoryEntry;
  nextPage(): QueryHistoryEntry | undefined;
  back(): QueryHistoryEntry | undefined;
  forward(): QueryHistoryEntry | undefined;
  discardForward(): number;
  details(id: string): IndexEntry | undefined;
  entries(): readonly QueryHistoryEntry[];
};

type HistoryRecord = {
  readonly query: IndexQuery;
  readonly startingLimit?: number;
  readonly offset: number;
  readonly result: IndexSearchResult;
  readonly session: LocalQuerySession;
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

function resolveMaxEntries(options?: QueryNarrowingHistoryOptions): number {
  if (options === undefined) return DEFAULT_MAX_ENTRIES;
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("options must be an object");
  }
  if (options.maxEntries === undefined) return DEFAULT_MAX_ENTRIES;
  if (
    typeof options.maxEntries !== "number" ||
    !Number.isInteger(options.maxEntries) ||
    options.maxEntries < 1
  ) {
    throw new RangeError("maxEntries must be a positive integer");
  }
  return options.maxEntries;
}

function toView(record: HistoryRecord): QueryHistoryEntry {
  return Object.freeze({
    query: cloneQuery(record.query),
    offset: record.offset,
    result: structuredClone(record.result),
    detailNeighbors: createQueryDetailNeighborNavigation(record.session),
    details(id: string): IndexEntry | undefined {
      return record.session.details(id);
    },
  });
}

export function startQueryNarrowingHistory(
  index: Pick<LocalIndex, "all">,
  initialQuery: IndexQuery,
  options?: QueryNarrowingHistoryOptions,
): QueryNarrowingHistory {
  const maxEntries = resolveMaxEntries(options);
  const initialSession = startLocalQuery(index, initialQuery);
  const initialCopy = cloneQuery(initialQuery);
  const initialRecord: HistoryRecord = {
    query: initialCopy,
    startingLimit: initialCopy.limit,
    offset: initialCopy.offset ?? 0,
    result: structuredClone(initialSession.result),
    session: initialSession,
  };

  const stack: HistoryRecord[] = [initialRecord];
  let cursor = 0;

  const pushRecord = (record: HistoryRecord): QueryHistoryEntry => {
    if (cursor < stack.length - 1) {
      stack.length = cursor + 1;
    }
    stack.push(record);
    if (stack.length > maxEntries) {
      const dropCount = stack.length - maxEntries;
      stack.splice(0, dropCount);
    }
    cursor = stack.length - 1;
    return toView(record);
  };

  const page = (pageOptions?: LocalQueryPageOptions): QueryHistoryEntry => {
    const active = stack[cursor];
    const limit = pageOptions?.limit ?? active.startingLimit;
    const nextResult = active.session.page({
      offset: pageOptions?.offset,
      limit,
    });
    const offset = pageOptions?.offset ?? 0;
    const nextQuery = cloneQuery(active.query);
    nextQuery.offset = offset;
    if (limit === undefined) delete nextQuery.limit;
    else nextQuery.limit = limit;
    return pushRecord({
      query: nextQuery,
      startingLimit: active.startingLimit,
      offset,
      result: structuredClone(nextResult),
      session: active.session,
    });
  };

  return {
    get current(): QueryHistoryEntry {
      return toView(stack[cursor]);
    },
    get position(): number {
      return cursor;
    },
    get size(): number {
      return stack.length;
    },
    get canGoBack(): boolean {
      return cursor > 0;
    },
    get canGoForward(): boolean {
      return cursor < stack.length - 1;
    },
    query(nextQuery: IndexQuery): QueryHistoryEntry {
      const nextSession = startLocalQuery(index, nextQuery);
      const nextCopy = cloneQuery(nextQuery);
      return pushRecord({
        query: nextCopy,
        startingLimit: nextCopy.limit,
        offset: nextCopy.offset ?? 0,
        result: structuredClone(nextSession.result),
        session: nextSession,
      });
    },
    page,
    nextPage(): QueryHistoryEntry | undefined {
      const active = stack[cursor];
      const nextOffset = active.result.nextOffset;
      if (nextOffset === undefined) return undefined;
      const pageOptions: LocalQueryPageOptions =
        active.query.limit === undefined
          ? { offset: nextOffset }
          : { offset: nextOffset, limit: active.query.limit };
      return page(pageOptions);
    },
    back(): QueryHistoryEntry | undefined {
      if (cursor <= 0) return undefined;
      cursor -= 1;
      return toView(stack[cursor]);
    },
    forward(): QueryHistoryEntry | undefined {
      if (cursor >= stack.length - 1) return undefined;
      cursor += 1;
      return toView(stack[cursor]);
    },
    discardForward(): number {
      const discarded = stack.length - 1 - cursor;
      if (discarded > 0) {
        stack.length = cursor + 1;
      }
      return discarded;
    },
    details(id: string): IndexEntry | undefined {
      return stack[cursor].session.details(id);
    },
    entries(): readonly QueryHistoryEntry[] {
      return Object.freeze(stack.map(toView));
    },
  };
}
