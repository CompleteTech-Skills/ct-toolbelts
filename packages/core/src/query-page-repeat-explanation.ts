import type { Category, IndexEntry } from "./index-entry.ts";
import {
  hasEffectiveQueryText,
  rankIndexEntries,
  searchTermKey,
  validateIndexPagination,
  type FieldMatch,
  type IndexFilters,
  type IndexQuery,
  type IndexSearchResult,
} from "./index-search.ts";

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const CJK_OR_THAI_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;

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
  readonly rankedById: Map<
    string,
    {
      index?: number;
      matched: FieldMatch[];
      hiddenBy: (keyof IndexFilters)[];
    }
  >;
  readonly requestedPageIds: string[];
  readonly visibleTotal: number;
  readonly hiddenTotal: number;
  readonly limit: number;
  readonly offset: number;
  readonly filters: IndexFilters;
  readonly hasText: boolean;
  readonly activeFilters: (keyof IndexFilters)[];
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// searchTermKey applies plural stemming even to literal substring terms.
// Keep its stop-word handling, but take substring keys from the original tokens.
function queryWordKeys(text = ""): string {
  const key = searchTermKey(text);
  if (!CJK_OR_THAI_RE.test(key)) return key;
  const words = text.normalize("NFKC").toLowerCase().match(WORD_RE) ?? [];
  const literals = new Set(words.filter((word) => CJK_OR_THAI_RE.test(word)));
  const stems = key.split(" ").filter((word) => !CJK_OR_THAI_RE.test(word));
  return [...stems, ...literals].sort().join(" ");
}

function normalizedQueryKey(query: IndexQuery): string {
  const filters = query.filters;
  if (filters !== undefined && !isPlainRecord(filters)) {
    throw new TypeError("query.filters must be an object");
  }
  return JSON.stringify({
    textKey: queryWordKeys(query.text ?? ""),
    kind: filters?.kind ?? null,
    category: filters?.category ?? null,
    taskKey: queryWordKeys(filters?.task),
    useCaseKey: queryWordKeys(filters?.useCase),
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

function evaluateSnapshot(
  snapshot: QueryPageRepeatSnapshot,
  label: string,
): SnapshotState {
  if (!isPlainRecord(snapshot)) {
    throw new TypeError(`${label} must be an object`);
  }
  if (snapshot.result !== undefined && !isPlainRecord(snapshot.result)) {
    throw new TypeError(`${label}.result must be an object`);
  }
  const { query, entries } = snapshot;
  const entriesById = indexEntriesById(entries, label);
  const { hasText, visible, hidden } = rankIndexEntries(entries, query);
  const { limit, offset } = validateIndexPagination(query);
  const rankedById: SnapshotState["rankedById"] = new Map();
  visible.forEach(({ entry, matched, hiddenBy }, index) => {
    rankedById.set(entry.id, { index, matched, hiddenBy });
  });
  for (const { entry, matched, hiddenBy } of hidden) {
    rankedById.set(entry.id, { matched, hiddenBy });
  }

  return {
    entriesById,
    rankedById,
    requestedPageIds: visible
      .slice(offset, offset + limit)
      .map((hit) => hit.entry.id),
    visibleTotal: visible.length,
    hiddenTotal: hasText ? hidden.length : entries.length - visible.length,
    limit,
    offset,
    filters: query.filters ?? {},
    hasText,
    activeFilters: hasText ? [] : activeFilterKeys(query.filters),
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

function explainEntry(
  state: SnapshotState,
  id: string,
): {
  entry: IndexEntry | undefined;
  entryState: QueryPageEntryState;
  position: QueryPagePosition | null;
  hiddenBy: (keyof IndexFilters)[];
  matched: FieldMatch[];
} {
  const entry = state.entriesById.get(id);
  const ranked = state.rankedById.get(id);
  if (ranked !== undefined) {
    const { index, matched, hiddenBy } = ranked;
    return {
      entry,
      entryState: index === undefined ? "filter-excluded" : "visible",
      position:
        index === undefined
          ? null
          : positionFor(index, state.limit, state.offset),
      hiddenBy,
      matched,
    };
  }
  if (entry === undefined || state.hasText) {
    return {
      entry,
      entryState: entry === undefined ? "absent" : "no-word-matches",
      position: null,
      hiddenBy: [],
      matched: [],
    };
  }

  // Filter-only ranking omits excluded entries. Check each filter separately
  // to retain both the reasons for exclusion and the filters that still match.
  const hiddenBy: (keyof IndexFilters)[] = [];
  const matched: FieldMatch[] = [];
  for (const key of state.activeFilters) {
    const filters = { [key]: state.filters[key] };
    const [hit] = rankIndexEntries([entry], { filters }).visible;
    if (hit === undefined) hiddenBy.push(key);
    else matched.push(...hit.matched);
  }
  return {
    entry,
    entryState: "filter-excluded",
    position: null,
    hiddenBy,
    matched,
  };
}

function matchKey({ field, word }: FieldMatch): string {
  // FieldMatch words are already normalized by search. Only stem whole words.
  const key =
    !CJK_OR_THAI_RE.test(word) &&
    word.length > 2 &&
    word.endsWith("s") &&
    !word.endsWith("ss")
      ? word.slice(0, -1)
      : word;
  return `${field}\0${key}`;
}

function diffMatches(
  source: readonly FieldMatch[],
  against: readonly FieldMatch[],
): FieldMatch[] {
  const seen = new Set(against.map(matchKey));
  const changes: FieldMatch[] = [];
  for (const match of source) {
    const key = matchKey(match);
    if (seen.has(key)) continue;
    seen.add(key);
    changes.push({ ...match });
  }
  return changes;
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
 * filters. Use the full ranking behind searchIndex so page boundaries and
 * capped hidden examples are never treated as proof of absence.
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
    const {
      entry: prevEntry,
      entryState: previousState,
      position: previousPosition,
      matched: matchedBefore,
    } = explainEntry(prevState, id);
    const {
      entry: currEntry,
      entryState: currentState,
      position: currentPosition,
      matched: matchedAfter,
      hiddenBy,
    } = explainEntry(currState, id);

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
