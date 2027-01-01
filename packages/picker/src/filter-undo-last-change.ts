import type { IndexFilters } from "./index-filters.ts";
import { searchIndex } from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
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

function matches(
  entry: IndexEntry,
  text: string,
  filters: IndexFilters,
): boolean {
  if (text === "" && Object.keys(filters).length === 0) return true;
  return (
    searchIndex([entry], {
      ...(text === "" ? {} : { text }),
      filters,
      limit: 1,
    }).total > 0
  );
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
  const inferredEntries = entries.map((entry) =>
    inferFields(structuredClone(entry)),
  );
  const previous = copyFilters(previousFilters);
  const current = copyFilters(currentFilters);
  if (
    previous.task !== undefined &&
    !/[\p{L}\p{M}\p{N}]/u.test(previous.task)
  ) {
    delete previous.task;
  }
  if (current.task !== undefined && !/[\p{L}\p{M}\p{N}]/u.test(current.task)) {
    delete current.task;
  }
  const queryText = searchText.trim();
  const effectiveText = /[\p{L}\p{M}\p{N}]/u.test(queryText) ? queryText : "";
  const currentEntries = inferredEntries.filter((entry) =>
    matches(entry, effectiveText, current),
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

  const restoredEntries = inferredEntries.filter((entry) =>
    matches(entry, effectiveText, previous),
  );
  const hidden: Record<string, string> = {};
  if (effectiveText !== "") hidden.text = effectiveText;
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
