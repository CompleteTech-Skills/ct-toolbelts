import type { IndexEntry } from "../../core/src/index-entry.ts";
import { validateIndexPagination } from "../../core/src/index-search.ts";
import {
  applyIndexFilters,
  suggestRemoval,
  type FilterName,
  type IndexFilters,
} from "./index-filters.ts";

const filterNames: readonly FilterName[] = ["task", "category", "kind"];

function label(name: FilterName): string {
  return name === "kind" ? "type" : name;
}

export type FilterRecoveryState = {
  readonly rememberedId: string | null;
  readonly selectedIds: readonly string[];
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
 * Pass the complete, ordered candidates before picker filters, including any
 * worked-out fields. Capture the last result focus separately from selection.
 */
export function applyFiltersWithFocus(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: {
    readonly focusedId: string | null;
    readonly selectedIds: readonly string[];
    readonly pageSize: number;
  },
): FilterRecoveryPage {
  return currentPage(
    entries,
    {
      rememberedId: options.focusedId,
      selectedIds: [...options.selectedIds],
      filters: { ...filters },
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
  if (!filterNames.includes(filter) || previous.filters[filter] === undefined) {
    throw new RangeError("Choose an active filter to remove");
  }
  const filters = { ...previous.filters };
  delete filters[filter];
  return currentPage(
    entries,
    {
      rememberedId: previous.rememberedId,
      selectedIds: [...previous.selectedIds],
      filters,
      pageSize,
    },
    true,
  );
}

function currentPage(
  entries: readonly IndexEntry[],
  state: FilterRecoveryState,
  recover: boolean,
): FilterRecoveryPage {
  const { filters, rememberedId } = state;
  const { limit: pageSize } = validateIndexPagination({
    limit: state.pageSize,
  });
  const matches = applyIndexFilters(entries, filters);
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

  if (rememberedId !== null && position < 0) {
    const entry = entries.find((candidate) => candidate.id === rememberedId);
    if (!entry) {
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
        applyIndexFilters([entry], { [name]: filters[name] }).length === 0,
    );
    const names = new Intl.ListFormat("en").format(blocking.map(label));
    const noun = blocking.length === 1 ? "filter" : "filters";
    return {
      ...page,
      status: "hidden",
      focusTarget: `filter-${blocking[0]}`,
      announcement: `The previous result is still hidden. Remove the ${names} ${noun} to see it.`,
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
    total === 0 ? suggestRemoval(entries, filters)[0] : undefined;
  return {
    ...page,
    status: "browsing",
    focusTarget: suggestion ? `filter-${suggestion.filter}` : "filter-submit",
    announcement: suggestion
      ? `No results. Remove the ${label(suggestion.filter)} filter to see matches.`
      : `${total} ${total === 1 ? "result" : "results"}.`,
  };
}
