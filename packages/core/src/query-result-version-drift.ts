import type { IndexEntry } from "./index-entry.ts";
import {
  formatLine,
  hasEffectiveQueryText,
  searchIndex,
  type IndexFilters,
  type IndexHit,
  type IndexQuery,
} from "./index-search.ts";

const DEFAULT_PAGE_SIZE = 5;
const MAX_SEARCH_LIMIT = 50;

export type QueryResultEntrantReason = "added" | "now-matches" | "unhidden";

export type QueryResultDepartureReason =
  "removed" | "hidden-by-filter" | "no-longer-matches";

export type FirstPageCrossingDirection = "entered" | "exited";

export type NewlyHiddenSource =
  "was-visible" | "added" | "now-matches-text" | "now-matches-filter-only";

export type QueryResultEntrant = {
  id: string;
  name: string;
  line: string;
  newRank: number;
  onFirstPage: boolean;
  reason: QueryResultEntrantReason;
};

export type QueryResultDeparture = {
  id: string;
  name: string;
  line: string;
  oldRank: number;
  wasOnFirstPage: boolean;
  reason: QueryResultDepartureReason;
  hiddenBy?: (keyof IndexFilters)[];
};

export type QueryResultMover = {
  id: string;
  name: string;
  beforeName: string;
  line: string;
  oldRank: number;
  newRank: number;
  delta: number;
  wasOnFirstPage: boolean;
  onFirstPage: boolean;
  crossedFirstPage: FirstPageCrossingDirection | null;
};

export type QueryResultNewlyHidden = {
  id: string;
  name: string;
  line: string;
  hiddenBy: (keyof IndexFilters)[];
  source: NewlyHiddenSource;
  oldRank?: number;
  wasOnFirstPage?: boolean;
};

export type QueryResultHiddenDeparture = {
  id: string;
  name: string;
  line: string;
  hiddenBy: (keyof IndexFilters)[];
  reason: "unhidden" | "removed" | "no-longer-matches";
  newRank?: number;
};

export type QueryResultVersionDrift = {
  pageSize: number;
  beforeTotal: number;
  afterTotal: number;
  beforeHiddenTotal: number;
  afterHiddenTotal: number;
  beforeFirstPageIds: string[];
  afterFirstPageIds: string[];
  unchangedCount: number;
  entrants: QueryResultEntrant[];
  departures: QueryResultDeparture[];
  movers: QueryResultMover[];
  firstPageCrossings: {
    entered: QueryResultMover[];
    exited: QueryResultMover[];
  };
  newlyHidden: QueryResultNewlyHidden[];
  hiddenDepartures: QueryResultHiddenDeparture[];
};

type RankedVisible = {
  hit: IndexHit;
  entry: IndexEntry;
  rank: number;
};

type HiddenMatch = {
  entry: IndexEntry;
  line: string;
  hiddenBy: (keyof IndexFilters)[];
};

type SnapshotState = {
  entriesById: Map<string, IndexEntry>;
  visible: RankedVisible[];
  visibleById: Map<string, RankedVisible>;
  hiddenById: Map<string, HiddenMatch>;
  hiddenTotal: number;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function indexEntriesById(
  entries: readonly IndexEntry[],
  label: string,
): Map<string, IndexEntry> {
  if (!Array.isArray(entries)) {
    throw new TypeError(`${label} must be an array`);
  }
  const byId = new Map<string, IndexEntry>();
  for (const entry of entries) {
    if (byId.has(entry.id)) {
      throw new TypeError(`${label} contains duplicate entry id: ${entry.id}`);
    }
    byId.set(entry.id, entry);
  }
  return byId;
}

function evaluateSnapshot(
  entries: readonly IndexEntry[],
  entriesById: Map<string, IndexEntry>,
  baseQuery: IndexQuery,
): SnapshotState {
  const visible: RankedVisible[] = [];
  const visibleById = new Map<string, RankedVisible>();
  let offset = 0;
  let hiddenTotal = 0;

  while (true) {
    const page = searchIndex(entries, {
      ...baseQuery,
      limit: MAX_SEARCH_LIMIT,
      offset,
    });
    if (offset === 0) {
      hiddenTotal = page.hidden.total;
    }
    for (const hit of page.hits) {
      const entry = entriesById.get(hit.id);
      if (entry === undefined) continue;
      const ranked: RankedVisible = {
        hit,
        entry,
        rank: visible.length + 1,
      };
      visible.push(ranked);
      visibleById.set(hit.id, ranked);
    }
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }

  const hiddenById = new Map<string, HiddenMatch>();
  if (hiddenTotal > 0) {
    for (const entry of entries) {
      if (visibleById.has(entry.id)) continue;
      const single = searchIndex([entry], {
        ...baseQuery,
        limit: 1,
        offset: 0,
      });
      if (single.hidden.total > 0 && single.hidden.best.length > 0) {
        const hiddenHit = single.hidden.best[0];
        hiddenById.set(entry.id, {
          entry,
          line: hiddenHit.line,
          hiddenBy: [...hiddenHit.hiddenBy],
        });
      }
    }
  } else if (!hasEffectiveQueryText(baseQuery.text)) {
    const filters = baseQuery.filters ?? {};
    const activeFilters: (keyof IndexFilters)[] = [];
    if (filters.kind !== undefined) activeFilters.push("kind");
    if (filters.category !== undefined) activeFilters.push("category");
    if (hasEffectiveQueryText(filters.task)) activeFilters.push("task");
    if (hasEffectiveQueryText(filters.useCase)) activeFilters.push("useCase");

    for (const entry of entries) {
      if (visibleById.has(entry.id)) continue;
      const hiddenBy = activeFilters.filter((key) => {
        const singleFilter: IndexFilters = { [key]: filters[key] };
        return (
          searchIndex([entry], { filters: singleFilter }).hits.length === 0
        );
      });
      if (hiddenBy.length === 0) continue;
      hiddenById.set(entry.id, { entry, line: formatLine(entry), hiddenBy });
    }
    hiddenTotal = hiddenById.size;
  }

  return {
    entriesById,
    visible,
    visibleById,
    hiddenById,
    hiddenTotal,
  };
}

/**
 * Compare the ordered results of running the same local query against two
 * index snapshots using existing searchIndex ordering and filtering rules.
 */
export function compareQueryResultVersions(
  before: readonly IndexEntry[],
  after: readonly IndexEntry[],
  query: IndexQuery,
): QueryResultVersionDrift {
  const beforeEntriesById = indexEntriesById(before, "before");
  const afterEntriesById = indexEntriesById(after, "after");

  // Delegate query validation (object shape, limit, offset, text/filters) to searchIndex.
  searchIndex([], query);
  if ((query.offset ?? 0) !== 0) {
    throw new TypeError(
      "query result version comparison does not support offset",
    );
  }

  const pageSize = query.limit ?? DEFAULT_PAGE_SIZE;
  const baseQuery: IndexQuery = {};
  if (query.text !== undefined) baseQuery.text = query.text;
  if (query.filters !== undefined) baseQuery.filters = { ...query.filters };

  const beforeState = evaluateSnapshot(before, beforeEntriesById, baseQuery);
  const afterState = evaluateSnapshot(after, afterEntriesById, baseQuery);

  const entrants: QueryResultEntrant[] = [];
  const departures: QueryResultDeparture[] = [];
  const movers: QueryResultMover[] = [];
  const enteredFirstPage: QueryResultMover[] = [];
  const exitedFirstPage: QueryResultMover[] = [];
  const newlyHidden: QueryResultNewlyHidden[] = [];
  const hiddenDepartures: QueryResultHiddenDeparture[] = [];
  let unchangedCount = 0;

  for (const current of afterState.visible) {
    const id = current.hit.id;
    const previous = beforeState.visibleById.get(id);
    const onFirstPage = current.rank <= pageSize;

    if (previous === undefined) {
      let reason: QueryResultEntrantReason;
      if (!beforeState.entriesById.has(id)) {
        reason = "added";
      } else if (beforeState.hiddenById.has(id)) {
        reason = "unhidden";
      } else {
        reason = "now-matches";
      }
      entrants.push({
        id,
        name: current.entry.name,
        line: current.hit.line,
        newRank: current.rank,
        onFirstPage,
        reason,
      });
      continue;
    }

    if (previous.rank === current.rank) {
      unchangedCount += 1;
      continue;
    }

    const wasOnFirstPage = previous.rank <= pageSize;
    const crossedFirstPage: FirstPageCrossingDirection | null =
      !wasOnFirstPage && onFirstPage
        ? "entered"
        : wasOnFirstPage && !onFirstPage
          ? "exited"
          : null;

    const mover: QueryResultMover = {
      id,
      name: current.entry.name,
      beforeName: previous.entry.name,
      line: current.hit.line,
      oldRank: previous.rank,
      newRank: current.rank,
      delta: previous.rank - current.rank,
      wasOnFirstPage,
      onFirstPage,
      crossedFirstPage,
    };
    movers.push(mover);
    if (crossedFirstPage === "entered") {
      enteredFirstPage.push(mover);
    } else if (crossedFirstPage === "exited") {
      exitedFirstPage.push(mover);
    }
  }

  for (const previous of beforeState.visible) {
    const id = previous.hit.id;
    if (afterState.visibleById.has(id)) continue;

    const wasOnFirstPage = previous.rank <= pageSize;
    const afterHidden = afterState.hiddenById.get(id);

    if (!afterState.entriesById.has(id)) {
      departures.push({
        id,
        name: previous.entry.name,
        line: previous.hit.line,
        oldRank: previous.rank,
        wasOnFirstPage,
        reason: "removed",
      });
    } else if (afterHidden !== undefined) {
      departures.push({
        id,
        name: afterHidden.entry.name,
        line: afterHidden.line,
        oldRank: previous.rank,
        wasOnFirstPage,
        reason: "hidden-by-filter",
        hiddenBy: [...afterHidden.hiddenBy],
      });
    } else {
      departures.push({
        id,
        name: previous.entry.name,
        line: previous.hit.line,
        oldRank: previous.rank,
        wasOnFirstPage,
        reason: "no-longer-matches",
      });
    }
  }

  for (const [id, afterHidden] of afterState.hiddenById) {
    if (beforeState.hiddenById.has(id)) continue;

    const previous = beforeState.visibleById.get(id);
    if (previous !== undefined) {
      newlyHidden.push({
        id,
        name: afterHidden.entry.name,
        line: afterHidden.line,
        hiddenBy: [...afterHidden.hiddenBy],
        source: "was-visible",
        oldRank: previous.rank,
        wasOnFirstPage: previous.rank <= pageSize,
      });
    } else if (!beforeState.entriesById.has(id)) {
      newlyHidden.push({
        id,
        name: afterHidden.entry.name,
        line: afterHidden.line,
        hiddenBy: [...afterHidden.hiddenBy],
        source: "added",
      });
    } else {
      newlyHidden.push({
        id,
        name: afterHidden.entry.name,
        line: afterHidden.line,
        hiddenBy: [...afterHidden.hiddenBy],
        source: hasEffectiveQueryText(baseQuery.text)
          ? "now-matches-text"
          : "now-matches-filter-only",
      });
    }
  }

  for (const [id, beforeHidden] of beforeState.hiddenById) {
    if (afterState.hiddenById.has(id)) continue;

    const current = afterState.visibleById.get(id);
    if (current !== undefined) {
      hiddenDepartures.push({
        id,
        name: beforeHidden.entry.name,
        line: beforeHidden.line,
        hiddenBy: [...beforeHidden.hiddenBy],
        reason: "unhidden",
        newRank: current.rank,
      });
    } else {
      hiddenDepartures.push({
        id,
        name: beforeHidden.entry.name,
        line: beforeHidden.line,
        hiddenBy: [...beforeHidden.hiddenBy],
        reason: afterState.entriesById.has(id)
          ? "no-longer-matches"
          : "removed",
      });
    }
  }

  newlyHidden.sort((a, b) => {
    if (a.oldRank !== undefined && b.oldRank !== undefined) {
      return a.oldRank - b.oldRank;
    }
    if (a.oldRank !== undefined) return -1;
    if (b.oldRank !== undefined) return 1;
    return compareCodeUnits(a.id, b.id);
  });

  return {
    pageSize,
    beforeTotal: beforeState.visible.length,
    afterTotal: afterState.visible.length,
    beforeHiddenTotal: beforeState.hiddenTotal,
    afterHiddenTotal: afterState.hiddenTotal,
    beforeFirstPageIds: beforeState.visible
      .slice(0, pageSize)
      .map((item) => item.hit.id),
    afterFirstPageIds: afterState.visible
      .slice(0, pageSize)
      .map((item) => item.hit.id),
    unchangedCount,
    entrants,
    departures,
    movers,
    firstPageCrossings: {
      entered: enteredFirstPage,
      exited: exitedFirstPage,
    },
    newlyHidden,
    hiddenDepartures,
  };
}
