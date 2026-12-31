import type { IndexEntry } from "./index-entry.ts";
import {
  rankIndexEntries,
  validateIndexPagination,
  type HiddenHit,
  type IndexQuery,
} from "./index-search.ts";

export type HiddenReasonCount = {
  hiddenBy: HiddenHit["hiddenBy"];
  count: number;
};

export type QueryHiddenReasonCounts = {
  total: number;
  groups: HiddenReasonCount[];
};

/** Count all hidden matches, ordering groups by their first ranked hit. */
export function queryHiddenReasonCounts(
  entries: readonly IndexEntry[],
  query: IndexQuery,
): QueryHiddenReasonCounts {
  validateIndexPagination(query);
  const { hidden } = rankIndexEntries(entries, query);
  const groups = new Map<string, HiddenReasonCount>();

  for (const { hiddenBy } of hidden) {
    // The ranker emits failed filter names in a fixed order for each entry.
    const key = hiddenBy.join(",");
    const group = groups.get(key);
    if (group) {
      group.count++;
    } else {
      groups.set(key, { hiddenBy, count: 1 });
    }
  }

  return { total: hidden.length, groups: [...groups.values()] };
}
