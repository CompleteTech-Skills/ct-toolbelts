import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import { searchIndex } from "../../core/src/index-search.ts";
import type { IndexEntry } from "../../core/src/index-entry.ts";
import { actionForm, el, type ViewElement } from "./picker-view.ts";

export type FilterUndoLastChange = {
  readonly available: boolean;
  readonly restoredFilters: IndexFilters;
  readonly restoredEntries: readonly IndexEntry[];
  readonly announcement: string | null;
  readonly control: ViewElement | null;
};

function copyFilters(filters: IndexFilters): IndexFilters {
  return {
    ...(filters.task === undefined ? {} : { task: filters.task }),
    ...(filters.category === undefined ? {} : { category: filters.category }),
    ...(filters.kind === undefined ? {} : { kind: filters.kind }),
  };
}

/**
 * Offer a single native form action to restore the previous filter combination
 * after a filter change empties the result set. Matching is recalculated from
 * the entries supplied to this call, so an index refresh cannot restore stale
 * results. Search words remain in the submitted action state.
 */
export function buildFilterUndoLastChange(
  entries: readonly IndexEntry[],
  previousFilters: IndexFilters,
  currentFilters: IndexFilters,
  searchText: string,
): FilterUndoLastChange {
  const previous = copyFilters(previousFilters);
  const current = copyFilters(currentFilters);
  const currentEntries =
    searchText === ""
      ? applyIndexFilters(entries, current)
      : entries.filter(
          (entry) =>
            searchIndex([entry], {
              text: searchText,
              filters: current,
              limit: 1,
            }).total > 0,
        );
  if (currentEntries.length > 0) {
    return {
      available: false,
      restoredFilters: previous,
      restoredEntries: [],
      announcement: null,
      control: null,
    };
  }

  const hasPreviousSelection =
    previous.task !== undefined ||
    previous.category !== undefined ||
    previous.kind !== undefined;
  if (!hasPreviousSelection) {
    return {
      available: false,
      restoredFilters: previous,
      restoredEntries: [],
      announcement: null,
      control: null,
    };
  }

  const restoredEntries = entries.filter(
    (entry) =>
      searchIndex([entry], {
        ...(searchText === "" ? {} : { text: searchText }),
        filters: previous,
        limit: 1,
      }).total > 0,
  );
  const hidden: Record<string, string> = {};
  if (searchText !== "") hidden.text = searchText;
  if (previous.task !== undefined) hidden.task = previous.task;
  if (previous.category !== undefined) hidden.category = previous.category;
  if (previous.kind !== undefined) hidden.kind = previous.kind;

  const count = restoredEntries.length;
  const announcement =
    count > 0
      ? `0 results; undo the last filter change to restore ${count} ${count === 1 ? "result" : "results"}.`
      : "0 results; undo the last filter change. The previous filters no longer match the current index.";

  return {
    available: true,
    restoredFilters: previous,
    restoredEntries,
    announcement,
    control: actionForm(
      "filter-index",
      hidden,
      el(
        "button",
        { type: "submit", id: "undo-last-filter-change" },
        "Undo last filter change",
      ),
    ),
  };
}
