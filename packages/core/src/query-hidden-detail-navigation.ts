import type { IndexEntry } from "./index-entry.ts";
import {
  hasEffectiveQueryText,
  searchIndex,
  validateIndexPagination,
  type FieldMatch,
  type HiddenHit,
  type IndexFilters,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";

export type HiddenFilterField = keyof IndexFilters;

export type HiddenDetailItem = {
  id: string;
  line: string;
  hiddenBy: HiddenFilterField[];
  matched: FieldMatch[];
  inHiddenBest: boolean;
  position: number;
};

export type HiddenDetailPageRequest = {
  offset?: number;
  limit?: number;
};

export type HiddenDetailPage = {
  hits: HiddenDetailItem[];
  total: number;
  offset: number;
  limit: number;
  nextOffset?: number;
  visibleTotal: number;
  hiddenBestCount: number;
};

export type HiddenDetailNavigation = {
  readonly originalSearch: IndexSearchResult;
  readonly total: number;
  readonly visibleTotal: number;
  readonly hiddenBest: readonly HiddenHit[];
  readPage(request?: HiddenDetailPageRequest): HiddenDetailPage;
};

const SCAN_PAGE_SIZE = 50;

function cloneSearchResult(result: IndexSearchResult): IndexSearchResult {
  const cloned: IndexSearchResult = {
    hits: result.hits.map((hit) => ({
      id: hit.id,
      line: hit.line,
      matched: hit.matched.map((match) => ({ ...match })),
    })),
    total: result.total,
    hidden: {
      total: result.hidden.total,
      best: result.hidden.best.map((hit) => ({
        id: hit.id,
        line: hit.line,
        hiddenBy: [...hit.hiddenBy],
      })),
    },
  };
  if (result.nextOffset !== undefined) {
    cloned.nextOffset = result.nextOffset;
  }
  return cloned;
}

function cloneHiddenBest(best: readonly HiddenHit[]): HiddenHit[] {
  return best.map((hit) => ({
    id: hit.id,
    line: hit.line,
    hiddenBy: [...hit.hiddenBy],
  }));
}

function cloneHiddenItem(item: HiddenDetailItem): HiddenDetailItem {
  return {
    id: item.id,
    line: item.line,
    hiddenBy: [...item.hiddenBy],
    matched: item.matched.map((match) => ({ ...match })),
    inHiddenBest: item.inHiddenBest,
    position: item.position,
  };
}

// Read fields directly as searchIndex does, including inherited getters and
// non-enumerable properties that structuredClone would omit.
function snapshotEntry(entry: IndexEntry): IndexEntry {
  const { kind, category, tasks, useCases, sourceTags, sourceCategories } =
    entry;
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    kind: { value: kind.value, origin: kind.origin },
    category: category && { value: category.value, origin: category.origin },
    tasks: tasks && {
      value: tasks.value.map(({ verb, object }) => ({ verb, object })),
      origin: tasks.origin,
    },
    useCases: useCases && {
      value: [...useCases.value],
      origin: useCases.origin,
    },
    sourceTags: sourceTags && [...sourceTags],
    sourceCategories: sourceCategories && [...sourceCategories],
    sources: entry.sources,
    private: entry.private,
    mayBeSaved: entry.mayBeSaved,
  };
}

function collectHiddenDetails(
  snapshot: readonly IndexEntry[],
  entriesById: ReadonlyMap<string, IndexEntry>,
  text: string | undefined,
  filters: IndexFilters,
  bestIds: ReadonlySet<string>,
): HiddenDetailItem[] {
  if (!hasEffectiveQueryText(text)) {
    return [];
  }

  const items: HiddenDetailItem[] = [];
  let scanOffset = 0;

  for (;;) {
    const scan = searchIndex(snapshot, {
      text,
      limit: SCAN_PAGE_SIZE,
      offset: scanOffset,
    });
    for (const hit of scan.hits) {
      const entry = entriesById.get(hit.id);
      if (entry === undefined) continue;
      const single = searchIndex([entry], {
        text,
        filters,
        limit: 1,
      });
      if (single.hidden.total === 0 || single.hidden.best.length === 0) {
        continue;
      }
      const hiddenHit = single.hidden.best[0];
      items.push({
        id: hiddenHit.id,
        line: hiddenHit.line,
        hiddenBy: [...hiddenHit.hiddenBy],
        matched: hit.matched.map((match) => ({ ...match })),
        inHiddenBest: bestIds.has(hiddenHit.id),
        position: items.length + 1,
      });
    }
    if (scan.nextOffset === undefined) break;
    scanOffset = scan.nextOffset;
  }

  return items;
}

/**
 * Create a read-only navigator that pages through every matching entry hidden
 * by filters beyond the examples in hidden.best. Reuses searchIndex over a
 * stable snapshot and the original filters without changing visible rankings
 * or relaxing filters. Entry IDs must be unique.
 */
export function createHiddenDetailNavigation(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): HiddenDetailNavigation {
  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }

  const entriesById = new Map<string, IndexEntry>();
  for (const entry of entries) {
    const copy = snapshotEntry(entry);
    if (entriesById.has(copy.id)) {
      throw new TypeError("entries contain a duplicate entry id");
    }
    entriesById.set(copy.id, copy);
  }
  const snapshot = [...entriesById.values()];
  const { kind, category, task, useCase } = query.filters ?? {};
  const filters: IndexFilters = { kind, category, task, useCase };
  const normalizedQuery: IndexQuery = {
    text: query.text,
    filters,
    limit: query.limit,
    offset: query.offset,
  };

  const baseline = searchIndex(snapshot, normalizedQuery);
  const bestIds = new Set(baseline.hidden.best.map((hit) => hit.id));
  const hiddenItems = collectHiddenDetails(
    snapshot,
    entriesById,
    normalizedQuery.text,
    filters,
    bestIds,
  );
  const total = hiddenItems.length;
  const visibleTotal = baseline.total;
  const hiddenBestCount = baseline.hidden.best.length;

  return {
    get originalSearch(): IndexSearchResult {
      return cloneSearchResult(baseline);
    },
    total,
    visibleTotal,
    get hiddenBest(): readonly HiddenHit[] {
      return cloneHiddenBest(baseline.hidden.best);
    },
    readPage(request: HiddenDetailPageRequest = {}): HiddenDetailPage {
      if (
        request === null ||
        typeof request !== "object" ||
        Array.isArray(request)
      ) {
        throw new TypeError("page request must be an object");
      }
      const { limit, offset } = validateIndexPagination(request);
      const slice = hiddenItems.slice(offset, offset + limit);
      const page: HiddenDetailPage = {
        hits: slice.map(cloneHiddenItem),
        total,
        offset,
        limit,
        visibleTotal,
        hiddenBestCount,
      };
      if (offset + slice.length < total) {
        page.nextOffset = offset + slice.length;
      }
      return page;
    },
  };
}

/**
 * Return one bounded page of hidden matching entries with exact blocking
 * fields, keeping visible search rankings and filters unchanged.
 */
export function queryHiddenDetailPage(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): HiddenDetailPage {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }
  const navigation = createHiddenDetailNavigation(entries, query);
  return navigation.readPage({ offset: query.offset, limit: query.limit });
}
