import type { IndexEntry } from "./index-entry.ts";
import {
  hasEffectiveQueryText,
  indexFieldValueMatchesWord,
  rankIndexEntries,
  searchIndex,
  type FieldMatch,
  type IndexFilters,
  type IndexHit,
  type IndexQuery,
  type IndexSearchResult,
  type ScoredEntry,
} from "./index-search.ts";

export type MatchEvidenceOrigin = "stated" | "worked-out" | "unmarked";

export type MatchEvidence = {
  field: FieldMatch["field"];
  word: string;
  origins: MatchEvidenceOrigin[];
};

export type MatchOriginChange = {
  field: FieldMatch["field"];
  word: string;
  beforeOrigins: MatchEvidenceOrigin[];
  afterOrigins: MatchEvidenceOrigin[];
};

export type WordFieldShift = {
  word: string;
  lost: MatchEvidence[];
  gained: MatchEvidence[];
  retained: MatchEvidence[];
};

export type QueryResultMatchStatus =
  | "retained"
  | "moved-beyond-short-list"
  | "hidden-by-filter"
  | "no-longer-matches"
  | "removed";

export type QueryResultMatchChange = {
  id: string;
  status: QueryResultMatchStatus;
  beforeRank: number | null;
  afterRank: number | null;
  afterOnPage: boolean;
  hiddenBy?: (keyof IndexFilters)[];
  nameChanged: boolean;
  stillMatchesSameWords: boolean;
  fieldsChanged: boolean;
  gained: MatchEvidence[];
  lost: MatchEvidence[];
  retained: MatchEvidence[];
  originChanges: MatchOriginChange[];
  wordShifts: WordFieldShift[];
};

export type QueryResultSnapshot = {
  entries: readonly IndexEntry[];
  result: IndexSearchResult;
};

export type QueryResultMatchChanges = {
  beforeTotal: number;
  afterTotal: number;
  beforeReturnedCount: number;
  afterReturnedCount: number;
  counts: {
    retained: number;
    movedBeyondShortList: number;
    hiddenByFilter: number;
    noLongerMatches: number;
    removed: number;
    fieldsChanged: number;
    originChanged: number;
  };
  items: QueryResultMatchChange[];
  addedIds: string[];
};

const ORIGIN_ORDER: Record<MatchEvidenceOrigin, number> = {
  stated: 0,
  "worked-out": 1,
  unmarked: 2,
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareOrigins(
  a: MatchEvidenceOrigin,
  b: MatchEvidenceOrigin,
): number {
  return ORIGIN_ORDER[a] - ORIGIN_ORDER[b];
}

function compareEvidence(
  a: Pick<MatchEvidence, "field" | "word">,
  b: Pick<MatchEvidence, "field" | "word">,
): number {
  const byWord = compareCodeUnits(a.word, b.word);
  if (byWord !== 0) return byWord;
  return compareCodeUnits(a.field, b.field);
}

function sameOrigins(
  a: readonly MatchEvidenceOrigin[],
  b: readonly MatchEvidenceOrigin[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function matchKey(field: FieldMatch["field"], word: string): string {
  return `${field}\0${word}`;
}

function validateSnapshot(
  snapshot: QueryResultSnapshot,
  label: string,
): {
  entriesById: Map<string, IndexEntry>;
  hitsById: Map<string, IndexHit>;
} {
  if (
    snapshot === null ||
    typeof snapshot !== "object" ||
    Array.isArray(snapshot)
  ) {
    throw new TypeError(`${label} must be an object`);
  }
  if (!Array.isArray(snapshot.entries)) {
    throw new TypeError(`${label}.entries must be an array`);
  }
  if (
    snapshot.result === null ||
    typeof snapshot.result !== "object" ||
    Array.isArray(snapshot.result) ||
    !Array.isArray(snapshot.result.hits)
  ) {
    throw new TypeError(`${label}.result.hits must be an array`);
  }

  const entriesById = new Map<string, IndexEntry>();
  for (const entry of snapshot.entries) {
    if (entry === null || typeof entry !== "object") {
      throw new TypeError(`${label}.entries must contain objects`);
    }
    if (entriesById.has(entry.id)) {
      throw new TypeError(
        `${label}.entries contains duplicate entry id: ${entry.id}`,
      );
    }
    entriesById.set(entry.id, entry);
  }

  const hitsById = new Map<string, IndexHit>();
  for (const hit of snapshot.result.hits) {
    if (hit === null || typeof hit !== "object") {
      throw new TypeError(`${label}.result.hits must contain objects`);
    }
    if (hitsById.has(hit.id)) {
      throw new TypeError(
        `${label}.result.hits contains duplicate hit id: ${hit.id}`,
      );
    }
    if (!entriesById.has(hit.id)) {
      throw new TypeError(
        `${label}.result hit ${hit.id} is missing from ${label}.entries`,
      );
    }
    hitsById.set(hit.id, hit);
  }

  return { entriesById, hitsById };
}

function visibleById(rows: readonly ScoredEntry[]) {
  return new Map(
    rows.map(({ entry, matched }, index) => [
      entry.id,
      { matched, rank: index + 1 },
    ]),
  );
}

// The ranker omits entries that fail a filter-only query or match no text.
// Evaluate each active filter separately to recover surviving evidence.
function filterOnlyEvidence(
  entry: IndexEntry,
  filters: IndexFilters = {},
): Pick<ScoredEntry, "matched" | "hiddenBy"> {
  const matched: FieldMatch[] = [];
  const hiddenBy: (keyof IndexFilters)[] = [];
  for (const key of ["kind", "category", "task", "useCase"] as const) {
    const value = filters[key];
    if (value === undefined) continue;
    if (
      (key === "task" || key === "useCase") &&
      !hasEffectiveQueryText(value)
    ) {
      continue;
    }
    const [hit] = rankIndexEntries([entry], {
      filters: { [key]: value },
    }).visible;
    if (hit === undefined) hiddenBy.push(key);
    else matched.push(...hit.matched);
  }
  return { matched, hiddenBy };
}

function categoryMatchedByText(
  entry: IndexEntry,
  word: string,
  query: IndexQuery,
): boolean {
  // Only the exact filter word can occur without a text match. Stemming
  // can make a different query word match the same category value.
  if (word !== query.filters?.category) return true;
  if (!hasEffectiveQueryText(query.text)) return false;
  const [hit] = rankIndexEntries([entry], { text: query.text }).visible;
  return (
    hit?.matched.some(
      (match) => match.field === "category" && match.word === word,
    ) ?? false
  );
}

function fieldOrigins(
  entry: IndexEntry,
  match: FieldMatch,
  query: IndexQuery,
): MatchEvidenceOrigin[] {
  switch (match.field) {
    case "kind":
      return [entry.kind.origin];
    case "task":
      return [entry.tasks?.origin ?? "unmarked"];
    case "useCase":
      return [entry.useCases?.origin ?? "unmarked"];
    case "category": {
      const origins = new Set<MatchEvidenceOrigin>();
      if (
        entry.category !== undefined &&
        (entry.category.value === match.word ||
          indexFieldValueMatchesWord(entry.category.value, match.word))
      ) {
        origins.add(entry.category.origin);
      }
      if (
        entry.sourceCategories !== undefined &&
        categoryMatchedByText(entry, match.word, query) &&
        entry.sourceCategories.some((value) =>
          indexFieldValueMatchesWord(value, match.word),
        )
      ) {
        origins.add("unmarked");
      }
      if (origins.size === 0) origins.add("unmarked");
      return [...origins].sort(compareOrigins);
    }
    default:
      return ["unmarked"];
  }
}

function buildEvidenceMap(
  entry: IndexEntry,
  matches: readonly FieldMatch[],
  query: IndexQuery,
): Map<string, MatchEvidence> {
  const map = new Map<string, MatchEvidence>();
  for (const match of matches) {
    const key = matchKey(match.field, match.word);
    const origins = fieldOrigins(entry, match, query);
    const existing = map.get(key);
    if (existing !== undefined) {
      const merged = new Set<MatchEvidenceOrigin>([
        ...existing.origins,
        ...origins,
      ]);
      existing.origins = [...merged].sort(compareOrigins);
    } else {
      map.set(key, {
        field: match.field,
        word: match.word,
        origins: [...origins],
      });
    }
  }
  return map;
}

function cloneEvidence(evidence: MatchEvidence): MatchEvidence {
  return {
    field: evidence.field,
    word: evidence.word,
    origins: [...evidence.origins],
  };
}

/**
 * Compare first pages for the same searchIndex query and complete entry sets.
 * Page sizes may differ, but both pages must start at offset zero.
 * Explain word, field, and origin changes in the previous page's search order
 * without including unrelated listing text.
 */
export function compareQueryResultMatchChanges(
  before: QueryResultSnapshot,
  after: QueryResultSnapshot,
  query: IndexQuery,
): QueryResultMatchChanges {
  const { entriesById: beforeEntriesById } = validateSnapshot(before, "before");
  const { entriesById: afterEntriesById, hitsById: afterHitsById } =
    validateSnapshot(after, "after");

  // Delegate query shape and pagination validation to searchIndex.
  searchIndex([], query);

  if ((query.offset ?? 0) !== 0) {
    throw new TypeError(
      "query result match comparison does not support offset",
    );
  }

  const beforeVisible = visibleById(
    rankIndexEntries(before.entries, query).visible,
  );
  const afterRanking = rankIndexEntries(after.entries, query);
  const afterVisible = visibleById(afterRanking.visible);
  const afterHidden = new Map(
    afterRanking.hidden.map((row) => [row.entry.id, row]),
  );

  const counts = {
    retained: 0,
    movedBeyondShortList: 0,
    hiddenByFilter: 0,
    noLongerMatches: 0,
    removed: 0,
    fieldsChanged: 0,
    originChanged: 0,
  };

  const items: QueryResultMatchChange[] = [];
  const beforeHitIds = new Set<string>();

  for (const beforeHit of before.result.hits) {
    beforeHitIds.add(beforeHit.id);
    const id = beforeHit.id;
    const beforeEntry = beforeEntriesById.get(id)!;
    const afterEntry = afterEntriesById.get(id);
    const beforeRanked = beforeVisible.get(id);
    const afterRanked = afterVisible.get(id);
    const afterPageHit = afterHitsById.get(id);

    let status: QueryResultMatchStatus;
    let hiddenBy: (keyof IndexFilters)[] | undefined;
    let afterMatches: readonly FieldMatch[] = [];

    if (afterPageHit !== undefined) {
      status = "retained";
      counts.retained += 1;
      afterMatches = afterPageHit.matched;
    } else if (afterRanked !== undefined) {
      status = "moved-beyond-short-list";
      counts.movedBeyondShortList += 1;
      afterMatches = afterRanked.matched;
    } else if (afterEntry === undefined) {
      status = "removed";
      counts.removed += 1;
    } else {
      const hidden = afterRanking.hasText
        ? afterHidden.get(id)
        : filterOnlyEvidence(afterEntry, query.filters);
      if (hidden !== undefined && hidden.hiddenBy.length > 0) {
        status = "hidden-by-filter";
        counts.hiddenByFilter += 1;
        hiddenBy = [...hidden.hiddenBy];
        afterMatches = hidden.matched;
      } else {
        status = "no-longer-matches";
        counts.noLongerMatches += 1;
        afterMatches = filterOnlyEvidence(afterEntry, query.filters).matched;
      }
    }

    const beforeEvidence = buildEvidenceMap(
      beforeEntry,
      beforeHit.matched,
      query,
    );
    const afterEvidence =
      afterEntry !== undefined
        ? buildEvidenceMap(afterEntry, afterMatches, query)
        : new Map<string, MatchEvidence>();

    const gained: MatchEvidence[] = [];
    const lost: MatchEvidence[] = [];
    const retained: MatchEvidence[] = [];
    const originChanges: MatchOriginChange[] = [];

    for (const [key, prev] of beforeEvidence) {
      const curr = afterEvidence.get(key);
      if (curr === undefined) {
        lost.push(cloneEvidence(prev));
      } else {
        retained.push(cloneEvidence(curr));
        if (!sameOrigins(prev.origins, curr.origins)) {
          originChanges.push({
            field: prev.field,
            word: prev.word,
            beforeOrigins: [...prev.origins],
            afterOrigins: [...curr.origins],
          });
        }
      }
    }

    for (const [key, curr] of afterEvidence) {
      if (!beforeEvidence.has(key)) {
        gained.push(cloneEvidence(curr));
      }
    }

    gained.sort(compareEvidence);
    lost.sort(compareEvidence);
    retained.sort(compareEvidence);
    originChanges.sort(compareEvidence);

    const beforeWords = new Set(
      [...beforeEvidence.values()].map((item) => item.word),
    );
    const afterWords = new Set(
      [...afterEvidence.values()].map((item) => item.word),
    );
    const stillMatchesSameWords =
      beforeWords.size === afterWords.size &&
      [...beforeWords].every((word) => afterWords.has(word));

    const wordShifts: WordFieldShift[] = [];
    const sharedWords = [...beforeWords]
      .filter((word) => afterWords.has(word))
      .sort(compareCodeUnits);
    for (const word of sharedWords) {
      const wordLost = lost.filter((item) => item.word === word);
      const wordGained = gained.filter((item) => item.word === word);
      if (wordLost.length === 0 && wordGained.length === 0) continue;
      const wordRetained = retained.filter((item) => item.word === word);
      wordShifts.push({
        word,
        lost: wordLost,
        gained: wordGained,
        retained: wordRetained,
      });
    }

    const fieldsChanged =
      gained.length > 0 || lost.length > 0 || originChanges.length > 0;
    if (fieldsChanged) counts.fieldsChanged += 1;
    if (originChanges.length > 0) counts.originChanged += 1;

    const item: QueryResultMatchChange = {
      id,
      status,
      beforeRank: beforeRanked?.rank ?? null,
      afterRank: afterRanked?.rank ?? null,
      afterOnPage: afterPageHit !== undefined,
      nameChanged:
        afterEntry !== undefined && beforeEntry.name !== afterEntry.name,
      stillMatchesSameWords,
      fieldsChanged,
      gained,
      lost,
      retained,
      originChanges,
      wordShifts,
    };
    if (hiddenBy !== undefined) {
      item.hiddenBy = hiddenBy;
    }

    items.push(item);
  }

  const addedIds = after.result.hits
    .map((hit) => hit.id)
    .filter((id) => !beforeHitIds.has(id));

  return {
    beforeTotal: beforeVisible.size,
    afterTotal: afterVisible.size,
    beforeReturnedCount: before.result.hits.length,
    afterReturnedCount: after.result.hits.length,
    counts,
    items,
    addedIds,
  };
}
