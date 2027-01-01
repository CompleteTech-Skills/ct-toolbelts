import type { IndexEntry } from "../../core/src/index-entry.ts";
import { searchIndex } from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { IndexFilters } from "./index-filters.ts";
import { actionForm, el, type ViewElement } from "./picker-view.ts";

// Filtered navigation checks the original characters before search applies NFKC.
const SEARCHABLE_CHARACTER = /[\p{L}\p{M}\p{N}]/u;

export type FilterTextOnlyRecovery = {
  readonly available: boolean;
  readonly retainedFilters: IndexFilters;
  readonly restoredCount: number;
  readonly label: string | null;
  readonly announcement: string | null;
  readonly control: ViewElement | null;
};

function copyActiveFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined && SEARCHABLE_CHARACTER.test(filters.task)) {
    copy.task = filters.task;
  }
  if (filters.category !== undefined) {
    copy.category = filters.category;
  }
  if (filters.kind !== undefined) {
    copy.kind = filters.kind;
  }
  return copy;
}

function hasAnyFilter(filters: IndexFilters): boolean {
  return (
    filters.task !== undefined ||
    filters.category !== undefined ||
    filters.kind !== undefined
  );
}

function resultCountText(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function unavailable(retainedFilters: IndexFilters): FilterTextOnlyRecovery {
  return {
    available: false,
    retainedFilters,
    restoredCount: 0,
    label: null,
    announcement: null,
    control: null,
  };
}

/**
 * Offer a keyboard-accessible form action to clear only the search words when
 * they match nothing, no matches are already hidden by active filters, and
 * keeping the chosen task, category, and kind filters restores results.
 */
export function buildFilterTextOnlyRecovery(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): FilterTextOnlyRecovery {
  const retainedFilters = copyActiveFilters(filters);
  const queryText = text.trim();
  if (
    !SEARCHABLE_CHARACTER.test(queryText) ||
    !hasAnyFilter(retainedFilters) ||
    entries.length === 0
  ) {
    return unavailable(retainedFilters);
  }

  const inferredEntries = entries.map((entry) =>
    inferFields(structuredClone(entry)),
  );
  const current = searchIndex(inferredEntries, {
    text: queryText,
    filters: retainedFilters,
    limit: 1,
  });
  if (current.total > 0 || current.hidden.total > 0) {
    return unavailable(retainedFilters);
  }

  const withoutText = searchIndex(inferredEntries, {
    filters: retainedFilters,
    limit: 1,
  });
  if (withoutText.total === 0) {
    return unavailable(retainedFilters);
  }

  const restoredCount = withoutText.total;
  const countText = resultCountText(restoredCount);
  const label = `Clear search text (${countText})`;
  const announcement = `0 results; no items match the search text “${queryText}”. Clear search text to restore ${countText}.`;

  const hidden: Record<string, string> = {};
  if (retainedFilters.task !== undefined) hidden.task = retainedFilters.task;
  if (retainedFilters.category !== undefined) {
    hidden.category = retainedFilters.category;
  }
  if (retainedFilters.kind !== undefined) hidden.kind = retainedFilters.kind;

  return {
    available: true,
    retainedFilters,
    restoredCount,
    label,
    announcement,
    control: actionForm(
      "filter-index",
      hidden,
      el("button", { type: "submit", id: "clear-search-text" }, label),
    ),
  };
}
