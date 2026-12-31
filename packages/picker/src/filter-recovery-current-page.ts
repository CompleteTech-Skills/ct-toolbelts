import type { IndexEntry } from "../../core/src/index-entry.ts";
import {
  rankIndexEntries,
  searchIndex,
  validateIndexPagination,
} from "../../core/src/index-search.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";

const filterNames: readonly FilterName[] = ["task", "category", "kind"];
// Filtered navigation drops punctuation-only text and tasks before searching.
const searchable = /[\p{L}\p{M}\p{N}]/u;

function pickerText(text = ""): string {
  const trimmed = text.trim();
  return searchable.test(trimmed) ? trimmed : "";
}

// Core search accepts extra filters that the picker cannot display or clear.
function pickerFilters({ task, category, kind }: IndexFilters): IndexFilters {
  const active: IndexFilters = {};
  if (task !== undefined && searchable.test(task)) active.task = task;
  if (category !== undefined) active.category = category;
  if (kind !== undefined) active.kind = kind;
  return active;
}

function label(name: FilterName): string {
  return name === "kind" ? "type" : name;
}

export type FilterRecoveryState = {
  readonly rememberedId: string | null;
  readonly selectedIds: readonly string[];
  readonly text: string;
  readonly filters: Readonly<IndexFilters>;
  readonly pageSize: number;
};

export type FilterRecoveryPage = FilterRecoveryState & {
  readonly status: "browsing" | "hidden" | "missing" | "restored";
  readonly total: number;
  readonly pageNumber: number;
  readonly offset: number;
  readonly entries: readonly IndexEntry[];
  /** Native control ID in the picker rendering this page. */
  readonly focusTarget: string;
  readonly announcement: string;
};

/**
 * Pass all candidates in the picker's current order with worked-out fields,
 * and the active search text, if any. Capture focus separately from selection.
 */
export function applyFiltersWithFocus(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: {
    readonly focusedId: string | null;
    readonly selectedIds: readonly string[];
    readonly text?: string;
    readonly pageSize: number;
  },
): FilterRecoveryPage {
  return currentPage(
    entries,
    {
      rememberedId: options.focusedId,
      selectedIds: [...options.selectedIds],
      text: pickerText(options.text),
      filters: pickerFilters(filters),
      pageSize: options.pageSize,
    },
    false,
  );
}

/** Only an explicit removal requests a jump. Use fresh candidates on each call. */
export function removeFilterAndRecover(
  entries: readonly IndexEntry[],
  previous: FilterRecoveryState,
  filter: FilterName,
  pageSize = previous.pageSize,
): FilterRecoveryPage {
  const filters = pickerFilters(previous.filters);
  if (!filterNames.includes(filter) || filters[filter] === undefined) {
    throw new RangeError("Choose an active filter to remove");
  }
  delete filters[filter];
  return currentPage(
    entries,
    {
      rememberedId: previous.rememberedId,
      selectedIds: [...previous.selectedIds],
      text: pickerText(previous.text),
      filters,
      pageSize,
    },
    true,
  );
}

function hasQuery(text: string, filters: IndexFilters): boolean {
  return text !== "" || filterNames.some((name) => filters[name] !== undefined);
}

function orderedMatches(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): IndexEntry[] {
  // Use the full search for membership only. The caller owns the page order.
  const { visible } = rankIndexEntries(entries, { text, filters });
  const matches = new Set(visible.map(({ entry }) => entry));
  return entries.filter((entry) => matches.has(entry));
}

function suggestRemoval(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): FilterName | undefined {
  let best: FilterName | undefined;
  let most = 0;
  for (const name of filterNames) {
    if (filters[name] === undefined) continue;
    const remaining = { ...filters };
    delete remaining[name];
    const count = hasQuery(text, remaining)
      ? searchIndex(entries, { text, filters: remaining, limit: 1 }).total
      : entries.length;
    if (count > most) {
      best = name;
      most = count;
    }
  }
  return best;
}

function currentPage(
  entries: readonly IndexEntry[],
  state: FilterRecoveryState,
  recover: boolean,
): FilterRecoveryPage {
  const { text, filters, rememberedId } = state;
  const { limit: pageSize } = validateIndexPagination({
    limit: state.pageSize,
  });
  const browsing = !hasQuery(text, filters);
  const matches = browsing ? [] : orderedMatches(entries, text, filters);
  const total = matches.length;
  const position = matches.findIndex((entry) => entry.id === rememberedId);
  const offset =
    recover && position >= 0 ? Math.floor(position / pageSize) * pageSize : 0;
  const pageNumber = offset / pageSize + 1;
  const page = {
    ...state,
    pageSize,
    total,
    offset,
    pageNumber,
    entries: matches.slice(offset, offset + pageSize),
  };

  if (browsing) {
    const missing =
      rememberedId !== null &&
      !entries.some((entry) => entry.id === rememberedId);
    return {
      ...page,
      status: missing ? "missing" : "browsing",
      focusTarget: "filter-text",
      announcement: missing
        ? "The previously focused item is no longer in these results. Browse by category or enter search text."
        : "Browse by category. Enter search text or choose a filter.",
    };
  }

  if (rememberedId !== null && position < 0) {
    const entry = entries.find((candidate) => candidate.id === rememberedId);
    if (!entry || (text !== "" && searchIndex([entry], { text }).total === 0)) {
      return {
        ...page,
        status: "missing",
        focusTarget: "filter-text",
        announcement:
          "The previously focused item is no longer in these results. Review the search text.",
      };
    }
    const blocking = filterNames.filter(
      (name) =>
        filters[name] !== undefined &&
        searchIndex([entry], { filters: { [name]: filters[name] } }).total ===
          0,
    );
    const names = new Intl.ListFormat("en").format(blocking.map(label));
    const noun = blocking.length === 1 ? "filter" : "filters";
    return {
      ...page,
      status: "hidden",
      focusTarget: `filter-${blocking[0]}`,
      announcement: `The previous result is still hidden by the ${names} ${noun}.`,
    };
  }

  if (recover && position >= 0) {
    return {
      ...page,
      status: "restored",
      focusTarget: `select-result-${position - offset}`,
      announcement: `Returned to result ${position + 1} of ${total} on page ${pageNumber}.`,
    };
  }

  const suggestion =
    total === 0 ? suggestRemoval(entries, text, filters) : undefined;
  return {
    ...page,
    status: "browsing",
    focusTarget: suggestion ? `filter-${suggestion}` : "filter-submit",
    announcement: suggestion
      ? `No results. Remove the ${label(suggestion)} filter.`
      : `${total} ${total === 1 ? "result" : "results"}.`,
  };
}
