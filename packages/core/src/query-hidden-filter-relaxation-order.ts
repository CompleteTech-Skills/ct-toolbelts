import type { IndexEntry } from "./index-entry.ts";
import {
  hasEffectiveQueryText,
  searchAllIndexHits,
  searchIndex,
  validateIndexPagination,
  type IndexFilters,
  type IndexQuery,
} from "./index-search.ts";

const CUTOFF = 5;
const FILTERS: readonly (keyof IndexFilters)[] = [
  "kind",
  "category",
  "task",
  "useCase",
];

type RevealedMatch = {
  readonly id: string;
  /** One-based position after removing this filter. */
  readonly rank: number;
};

export type HiddenFilterRelaxation = {
  readonly filter: keyof IndexFilters;
  readonly remainingFilters: Readonly<IndexFilters>;
  readonly shortlist: readonly string[];
  readonly entered: readonly RevealedMatch[];
  readonly belowCutoff: readonly RevealedMatch[];
  readonly displaced: readonly {
    readonly id: string;
    readonly oldRank: number;
    readonly newRank: number;
  }[];
};

export type QueryHiddenFilterRelaxationOrder = {
  readonly shortlist: readonly string[];
  /** Includes word matches blocked by more than one filter. */
  readonly hiddenTotal: number;
  readonly relaxations: readonly HiddenFilterRelaxation[];
};

/**
 * Compare the top five IDs independently of the requested page. A filter-only
 * search has a shortlist but no hidden word matches to investigate.
 */
export function queryHiddenFilterRelaxationOrder(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryHiddenFilterRelaxationOrder {
  if (query === null || typeof query !== "object" || Array.isArray(query)) {
    throw new TypeError("query must be an object");
  }
  validateIndexPagination(query);
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length) {
    throw new TypeError("duplicate index entry id");
  }

  const { text, filters = {} } = query;
  const { kind, category, task, useCase } = filters;
  const snapshot: IndexFilters = {};
  if (kind !== undefined) snapshot.kind = kind;
  if (category !== undefined) snapshot.category = category;
  if (task !== undefined) snapshot.task = task;
  if (useCase !== undefined) snapshot.useCase = useCase;

  const active = FILTERS.filter((key) =>
    key === "task" || key === "useCase"
      ? hasEffectiveQueryText(snapshot[key])
      : snapshot[key] !== undefined,
  );
  if (!active.length || text === undefined || !hasEffectiveQueryText(text)) {
    const page = searchIndex(entries, {
      text,
      filters: snapshot,
      limit: CUTOFF,
    });
    return {
      shortlist: page.hits.map((hit) => hit.id),
      hiddenTotal: page.hidden.total,
      relaxations: [],
    };
  }

  // searchAllIndexHits runs searchIndex without truncating the visible ranking.
  // A match already eligible on a later page must never count as newly revealed.
  const original = searchAllIndexHits(entries, text, snapshot);
  const eligible = new Set(original.hits.map((hit) => hit.id));
  const shortlist = original.hits.slice(0, CUTOFF).map((hit) => hit.id);
  const relaxations = active.map((filter) => {
    const remainingFilters = { ...snapshot };
    delete remainingFilters[filter];
    const { hits } = searchAllIndexHits(entries, text, remainingFilters);
    const entered: RevealedMatch[] = [];
    const belowCutoff: RevealedMatch[] = [];
    const displaced = [];
    for (const [index, { id }] of hits.entries()) {
      const rank = index + 1;
      if (!eligible.has(id)) {
        const group = rank <= CUTOFF ? entered : belowCutoff;
        group.push({ id, rank });
      } else if (rank > CUTOFF) {
        const oldRank = shortlist.indexOf(id) + 1;
        if (oldRank > 0) displaced.push({ id, oldRank, newRank: rank });
      }
    }
    return {
      filter,
      remainingFilters,
      shortlist: hits.slice(0, CUTOFF).map((hit) => hit.id),
      entered,
      belowCutoff,
      displaced,
    };
  });
  return { shortlist, hiddenTotal: original.hidden.total, relaxations };
}
