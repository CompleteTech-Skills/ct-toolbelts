import type { Category, IndexEntry } from "./index-entry.ts";
import {
  hasEffectiveQueryText,
  searchIndex,
  searchTermKey,
  validateIndexPagination,
  type FieldMatch,
  type IndexFilters,
  type IndexHit,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";

const MAX_SEARCH_LIMIT = 50;

export type QueryPageRepeatSnapshot = {
  readonly query: IndexQuery;
  readonly entries: readonly IndexEntry[];
  /** Optional completed page returned by searchIndex for this snapshot. */
  readonly result?: IndexSearchResult;
};

export type QueryPagePosition = {
  readonly rank: number;
  readonly index: number;
  readonly page: number;
  readonly slot: number;
  readonly pageSize: number;
  readonly onRequestedPage: boolean;
};

export type QueryPageEntryState =
  "visible" | "filter-excluded" | "no-word-matches" | "absent";

export type QueryPageRepeatStatus =
  | "unchanged"
  | "moved"
  | "filter-excluded"
  | "lost-word-matches"
  | "absent"
  | "not-previously-visible";

export type QueryPageFieldEvidence = {
  readonly matchedBefore: FieldMatch[];
  readonly matchedAfter: FieldMatch[];
  readonly matchedAdded: FieldMatch[];
  readonly matchedRemoved: FieldMatch[];
  readonly nameBefore?: string;
  readonly nameAfter?: string;
  readonly kindBefore?: "skill" | "tool" | "belt";
  readonly kindAfter?: "skill" | "tool" | "belt";
  readonly categoryBefore?: Category;
  readonly categoryAfter?: Category;
};

export type QueryPageRepeatEntryExplanation = {
  readonly id: string;
  readonly status: QueryPageRepeatStatus;
  readonly previousState: QueryPageEntryState;
  readonly currentState: QueryPageEntryState;
  readonly previousPosition: QueryPagePosition | null;
  readonly currentPosition: QueryPagePosition | null;
  readonly rankDelta: number | null;
  readonly hiddenBy: (keyof IndexFilters)[];
  readonly evidence: QueryPageFieldEvidence;
  readonly summary: string;
};

export type QueryPageRepeatExplanation = {
  readonly previousTotal: number;
  readonly currentTotal: number;
  readonly previousHiddenTotal: number;
  readonly currentHiddenTotal: number;
  readonly explanations: QueryPageRepeatEntryExplanation[];
};

type SnapshotState = {
  readonly entriesById: Map<string, IndexEntry>;
  readonly visibleById: Map<string, { hit: IndexHit; index: number }>;
  readonly requestedPageIds: string[];
  readonly visibleTotal: number;
  readonly hiddenTotal: number;
  readonly limit: number;
  readonly offset: number;
  readonly baseQuery: IndexQuery;
  readonly hasText: boolean;
  readonly activeFilters: (keyof IndexFilters)[];
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizedQueryKey(query: IndexQuery): string {
  const filters = query.filters;
  if (filters !== undefined && !isPlainRecord(filters)) {
    throw new TypeError("query.filters must be an object");
  }
  const textKey = searchTermKey(query.text ?? "");
  const kind = filters?.kind;
  const category = filters?.category;
  const taskKey =
    filters?.task === undefined ? "" : searchTermKey(filters.task);
  const useCaseKey =
    filters?.useCase === undefined ? "" : searchTermKey(filters.useCase);
  return JSON.stringify({
    textKey,
    kind: kind ?? null,
    category: category ?? null,
    taskKey,
    useCaseKey,
  });
}

function indexEntriesById(
  entries: readonly IndexEntry[],
  label: string,
): Map<string, IndexEntry> {
  if (!Array.isArray(entries)) {
    throw new TypeError(`${label}.entries must be an array`);
  }
  const byId = new Map<string, IndexEntry>();
  for (const entry of entries) {
    if (
      entry === null ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      typeof entry.id !== "string"
    ) {
      throw new TypeError(`${label}.entries items must have string id fields`);
    }
    if (byId.has(entry.id)) {
      throw new TypeError(
        `${label}.entries contains duplicate entry id: ${entry.id}`,
      );
    }
    byId.set(entry.id, entry);
  }
  return byId;
}

function activeFilterKeys(
  filters: IndexFilters | undefined,
): (keyof IndexFilters)[] {
  if (filters === undefined) return [];
  const keys: (keyof IndexFilters)[] = [];
  if (filters.kind !== undefined) keys.push("kind");
  if (filters.category !== undefined) keys.push("category");
  if (hasEffectiveQueryText(filters.task)) keys.push("task");
  if (hasEffectiveQueryText(filters.useCase)) keys.push("useCase");
  return keys;
}

function validateSnapshot(
  snapshot: QueryPageRepeatSnapshot,
  label: string,
): {
  entriesById: Map<string, IndexEntry>;
  limit: number;
  offset: number;
  baseQuery: IndexQuery;
  hasText: boolean;
  activeFilters: (keyof IndexFilters)[];
} {
  if (!isPlainRecord(snapshot)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (snapshot.result !== undefined && !isPlainRecord(snapshot.result)) {
    throw new TypeError(`${label}.result must be an object`);
  }
  const entriesById = indexEntriesById(snapshot.entries, label);
  // Delegate query validation (shape, text/filters, limit, offset) to searchIndex.
  searchIndex([], snapshot.query);
  const { limit, offset } = validateIndexPagination(snapshot.query);
  const baseQuery: IndexQuery = {};
  if (snapshot.query.text !== undefined) baseQuery.text = snapshot.query.text;
  if (snapshot.query.filters !== undefined) {
    baseQuery.filters = { ...snapshot.query.filters };
  }
  return {
    entriesById,
    limit,
    offset,
    baseQuery,
    hasText: hasEffectiveQueryText(baseQuery.text),
    activeFilters: activeFilterKeys(baseQuery.filters),
  };
}

function evaluateSnapshot(
  snapshot: QueryPageRepeatSnapshot,
  label: string,
): SnapshotState {
  const validated = validateSnapshot(snapshot, label);
  const visibleById = new Map<string, { hit: IndexHit; index: number }>();
  const orderedIds: string[] = [];
  let searchOffset = 0;
  let hiddenTotal = 0;

  while (true) {
    const page = searchIndex(snapshot.entries, {
      ...validated.baseQuery,
      limit: MAX_SEARCH_LIMIT,
      offset: searchOffset,
    });
    if (searchOffset === 0) {
      hiddenTotal = page.hidden.total;
    }
    for (const hit of page.hits) {
      const index = orderedIds.length;
      orderedIds.push(hit.id);
      visibleById.set(hit.id, { hit, index });
    }
    if (page.nextOffset === undefined) break;
    searchOffset = page.nextOffset;
  }

  if (!validated.hasText && validated.activeFilters.length > 0) {
    hiddenTotal = snapshot.entries.length - orderedIds.length;
  }

  const requestedPageIds = orderedIds.slice(
    validated.offset,
    validated.offset + validated.limit,
  );

  return {
    entriesById: validated.entriesById,
    visibleById,
    requestedPageIds,
    visibleTotal: orderedIds.length,
    hiddenTotal,
    limit: validated.limit,
    offset: validated.offset,
    baseQuery: validated.baseQuery,
    hasText: validated.hasText,
    activeFilters: validated.activeFilters,
  };
}

function positionFor(
  index: number,
  pageSize: number,
  requestedOffset: number,
): QueryPagePosition {
  return {
    rank: index + 1,
    index,
    page: Math.floor(index / pageSize) + 1,
    slot: (index % pageSize) + 1,
    pageSize,
    onRequestedPage:
      index >= requestedOffset && index < requestedOffset + pageSize,
  };
}

function classifyNonVisibleEntry(
  state: SnapshotState,
  entry: IndexEntry,
): { entryState: QueryPageEntryState; hiddenBy: (keyof IndexFilters)[] } {
  if (state.hasText) {
    const single = searchIndex([entry], {
      ...state.baseQuery,
      limit: 1,
      offset: 0,
    });
    if (single.hidden.total > 0 && single.hidden.best.length > 0) {
      return {
        entryState: "filter-excluded",
        hiddenBy: [...single.hidden.best[0].hiddenBy],
      };
    }
    return { entryState: "no-word-matches", hiddenBy: [] };
  }

  const filters = state.baseQuery.filters ?? {};
  const hiddenBy = state.activeFilters.filter((key) => {
    const singleFilter: IndexFilters = { [key]: filters[key] };
    return searchIndex([entry], { filters: singleFilter }).hits.length === 0;
  });
  if (hiddenBy.length > 0) {
    return { entryState: "filter-excluded", hiddenBy };
  }
  return { entryState: "no-word-matches", hiddenBy: [] };
}

function cloneMatches(matches: readonly FieldMatch[]): FieldMatch[] {
  return matches.map((match) => ({ field: match.field, word: match.word }));
}

function matchKey(match: FieldMatch): string {
  return `${match.field}\0${match.word}`;
}

function diffMatches(
  source: readonly FieldMatch[],
  against: readonly FieldMatch[],
): FieldMatch[] {
  const seen = new Set(against.map(matchKey));
  return source
    .filter((match) => !seen.has(matchKey(match)))
    .map((match) => ({ field: match.field, word: match.word }));
}

function formatPosition(position: QueryPagePosition): string {
  return `page ${position.page}, slot ${position.slot} (rank ${position.rank})`;
}

function buildSummary(
  status: QueryPageRepeatStatus,
  previousPosition: QueryPagePosition | null,
  currentPosition: QueryPagePosition | null,
  hiddenBy: readonly (keyof IndexFilters)[],
): string {
  switch (status) {
    case "unchanged":
      return `Unchanged at ${formatPosition(currentPosition!)}.`;
    case "moved":
      return `Moved from ${formatPosition(previousPosition!)} to ${formatPosition(currentPosition!)}.`;
    case "filter-excluded":
      return previousPosition !== null
        ? `Excluded by filter (${hiddenBy.join(", ")}) after ${formatPosition(previousPosition)}.`
        : `Excluded by filter (${hiddenBy.join(", ")}).`;
    case "lost-word-matches":
      return `Lost word matches after ${formatPosition(previousPosition!)}.`;
    case "absent":
      return previousPosition !== null
        ? `Absent from current inventory after ${formatPosition(previousPosition)}.`
        : "Absent from current inventory.";
    case "not-previously-visible":
      return currentPosition !== null
        ? `Not previously visible; now at ${formatPosition(currentPosition)}.`
        : "Not previously visible and still not visible.";
  }
}

function normalizeRequestedIds(
  ids: readonly string[] | undefined,
  fallbackIds: readonly string[],
): string[] {
  if (ids === undefined) {
    return [...fallbackIds];
  }
  if (!Array.isArray(ids)) {
    throw new TypeError("ids must be an array of strings");
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (typeof id !== "string") {
      throw new TypeError("ids entries must be strings");
    }
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }
  return result;
}

/**
 * Explain why results from a previous query snapshot moved, disappeared, or
 * became excluded in a later query snapshot with identical search terms and
 * filters. Full snapshot inventories are evaluated via searchIndex so page
 * boundaries and capped hidden examples are never treated as proof of absence.
 */
export function explainQueryPageRepeat(
  previous: QueryPageRepeatSnapshot,
  current: QueryPageRepeatSnapshot,
  ids?: readonly string[],
): QueryPageRepeatExplanation {
  const prevState = evaluateSnapshot(previous, "previous");
  const currState = evaluateSnapshot(current, "current");

  if (
    normalizedQueryKey(previous.query) !== normalizedQueryKey(current.query)
  ) {
    throw new TypeError(
      "snapshots must use identical search terms and filters",
    );
  }

  const requestedIds = normalizeRequestedIds(ids, prevState.requestedPageIds);
  const explanations: QueryPageRepeatEntryExplanation[] = [];

  for (const id of requestedIds) {
    const prevEntry = prevState.entriesById.get(id);
    const currEntry = currState.entriesById.get(id);
    const prevVisible = prevState.visibleById.get(id);
    const currVisible = currState.visibleById.get(id);

    const previousPosition =
      prevVisible === undefined
        ? null
        : positionFor(prevVisible.index, prevState.limit, prevState.offset);
    const currentPosition =
      currVisible === undefined
        ? null
        : positionFor(currVisible.index, currState.limit, currState.offset);

    let previousState: QueryPageEntryState;
    if (prevVisible !== undefined) {
      previousState = "visible";
    } else if (prevEntry === undefined) {
      previousState = "absent";
    } else {
      previousState = classifyNonVisibleEntry(prevState, prevEntry).entryState;
    }

    let currentState: QueryPageEntryState;
    let hiddenBy: (keyof IndexFilters)[] = [];
    if (currVisible !== undefined) {
      currentState = "visible";
    } else if (currEntry === undefined) {
      currentState = "absent";
    } else {
      const classified = classifyNonVisibleEntry(currState, currEntry);
      currentState = classified.entryState;
      hiddenBy = classified.hiddenBy;
    }

    let status: QueryPageRepeatStatus;
    if (currentState === "absent") {
      status = "absent";
    } else if (currentState === "filter-excluded") {
      status = "filter-excluded";
    } else if (
      previousState === "visible" &&
      currentState === "no-word-matches"
    ) {
      status = "lost-word-matches";
    } else if (previousState === "visible" && currentState === "visible") {
      status =
        previousPosition!.rank === currentPosition!.rank
          ? "unchanged"
          : "moved";
    } else {
      status = "not-previously-visible";
    }

    const matchedBefore =
      prevVisible === undefined ? [] : cloneMatches(prevVisible.hit.matched);
    const matchedAfter =
      currVisible === undefined ? [] : cloneMatches(currVisible.hit.matched);

    const evidence: QueryPageFieldEvidence = {
      matchedBefore,
      matchedAfter,
      matchedAdded: diffMatches(matchedAfter, matchedBefore),
      matchedRemoved: diffMatches(matchedBefore, matchedAfter),
      ...(prevEntry === undefined
        ? {}
        : { nameBefore: prevEntry.name, kindBefore: prevEntry.kind.value }),
      ...(currEntry === undefined
        ? {}
        : { nameAfter: currEntry.name, kindAfter: currEntry.kind.value }),
      ...(prevEntry?.category === undefined
        ? {}
        : { categoryBefore: prevEntry.category.value }),
      ...(currEntry?.category === undefined
        ? {}
        : { categoryAfter: currEntry.category.value }),
    };

    const rankDelta =
      previousPosition !== null && currentPosition !== null
        ? previousPosition.rank - currentPosition.rank
        : null;

    explanations.push({
      id,
      status,
      previousState,
      currentState,
      previousPosition,
      currentPosition,
      rankDelta,
      hiddenBy,
      evidence,
      summary: buildSummary(
        status,
        previousPosition,
        currentPosition,
        hiddenBy,
      ),
    });
  }

  return {
    previousTotal: prevState.visibleTotal,
    currentTotal: currState.visibleTotal,
    previousHiddenTotal: prevState.hiddenTotal,
    currentHiddenTotal: currState.hiddenTotal,
    explanations,
  };
}
