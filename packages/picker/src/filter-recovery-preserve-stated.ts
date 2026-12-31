import type { FieldOrigin, IndexEntry } from "../../core/src/index-entry.ts";
import {
  rankIndexEntries,
  type IndexQuery,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

export type RemovedFieldOrigin = "inferred" | "stated" | "absent";

export type RemovedFieldOriginCounts = {
  readonly inferred: number;
  readonly stated: number;
  readonly absent: number;
};

export type FilterRecoveryQuery = {
  readonly text?: string;
  readonly filters: IndexFilters;
};

export type FilterRemovalOriginRecovery = {
  readonly filter: FilterName;
  readonly found: number;
  readonly counts: RemovedFieldOriginCounts;
};

export type FilterRecoveryPreserveStatedResult = {
  readonly hasEmptyResults: boolean;
  readonly currentCount: number;
  readonly suggestions: readonly FilterRemovalOriginRecovery[];
};

const FILTER_NAMES: readonly FilterName[] = ["task", "category", "kind"];

// Navigation checks the original text and task before search applies NFKC.
const SEARCHABLE_CHARACTER = /[\p{L}\p{M}\p{N}]/u;

function copyFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function omitFilter(filters: IndexFilters, omit: FilterName): IndexFilters {
  const copy = copyFilters(filters);
  delete copy[omit];
  return copy;
}

function hasAnyFilter(filters: IndexFilters): boolean {
  return (
    filters.task !== undefined ||
    filters.category !== undefined ||
    filters.kind !== undefined
  );
}

function filterLabel(name: FilterName): string {
  return name === "kind" ? "type" : name;
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function hiddenStateFields(
  text: string,
  filters: IndexFilters,
  omit?: FilterName,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (text !== "") hidden.text = text;
  for (const name of FILTER_NAMES) {
    const value = filters[name];
    if (name !== omit && value !== undefined) {
      hidden[name] = value;
    }
  }
  return hidden;
}

function normalizeQuery(query: FilterRecoveryQuery): {
  text: string;
  hasText: boolean;
  filters: IndexFilters;
} {
  const rawText = (query.text ?? "").trim();
  const hasText = SEARCHABLE_CHARACTER.test(rawText);
  const text = hasText ? rawText : "";
  const filters = copyFilters(query.filters);
  if (filters.task !== undefined && !SEARCHABLE_CHARACTER.test(filters.task)) {
    delete filters.task;
  }
  return { text, hasText, filters };
}

function toIndexQuery(text: string, filters: IndexFilters): IndexQuery {
  return {
    ...(text === "" ? {} : { text }),
    ...(hasAnyFilter(filters) ? { filters: copyFilters(filters) } : {}),
  };
}

function classifyOrigin(origin: FieldOrigin | undefined): RemovedFieldOrigin {
  if (origin === "worked-out") return "inferred";
  if (origin === "stated") return "stated";
  return "absent";
}

function classifyRemovedField(
  entry: IndexEntry,
  filter: FilterName,
): RemovedFieldOrigin {
  if (filter === "category") {
    return classifyOrigin(entry.category?.origin);
  }
  if (filter === "task") {
    if (entry.tasks === undefined || entry.tasks.value.length === 0) {
      return "absent";
    }
    return classifyOrigin(entry.tasks.origin);
  }
  return classifyOrigin(entry.kind?.origin);
}

function countRemovedFieldOrigins(
  entries: readonly IndexEntry[],
  filter: FilterName,
): RemovedFieldOriginCounts {
  let inferred = 0;
  let stated = 0;
  let absent = 0;
  for (const entry of entries) {
    const bucket = classifyRemovedField(entry, filter);
    if (bucket === "inferred") inferred += 1;
    else if (bucket === "stated") stated += 1;
    else absent += 1;
  }
  return { inferred, stated, absent };
}

/**
 * For empty results, keep the existing single-filter removal suggestion order
 * and count how many newly visible matches (reusing the current word query and
 * remaining filters) had an inferred, explicitly stated, or absent removed field.
 * Does not perform inference or change suggestion ranking.
 */
export function buildFilterRecoveryPreserveStated(
  entries: readonly IndexEntry[],
  query: FilterRecoveryQuery,
): FilterRecoveryPreserveStatedResult {
  const snapshot = entries.slice();
  const { text, hasText, filters } = normalizeQuery(query);
  const hasQuery = hasText || hasAnyFilter(filters);

  if (!hasQuery) {
    return {
      hasEmptyResults: snapshot.length === 0,
      currentCount: snapshot.length,
      suggestions: [],
    };
  }

  const currentVisible = rankIndexEntries(
    snapshot,
    toIndexQuery(text, filters),
  ).visible;
  if (currentVisible.length > 0) {
    return {
      hasEmptyResults: false,
      currentCount: currentVisible.length,
      suggestions: [],
    };
  }

  if (snapshot.length === 0) {
    return {
      hasEmptyResults: true,
      currentCount: 0,
      suggestions: [],
    };
  }

  // A word query with no matches cannot be repaired by removing a filter.
  if (hasText && rankIndexEntries(snapshot, { text }).visible.length === 0) {
    return {
      hasEmptyResults: true,
      currentCount: 0,
      suggestions: [],
    };
  }

  const suggestions: FilterRemovalOriginRecovery[] = FILTER_NAMES.flatMap(
    (filter) => {
      if (filters[filter] === undefined) return [];
      const without = omitFilter(filters, filter);
      const withoutHasQuery = hasText || hasAnyFilter(without);
      const newlyVisibleEntries = withoutHasQuery
        ? rankIndexEntries(snapshot, toIndexQuery(text, without)).visible.map(
            (scored) => scored.entry,
          )
        : snapshot;
      if (newlyVisibleEntries.length === 0) return [];
      return [
        {
          filter,
          found: newlyVisibleEntries.length,
          counts: countRemovedFieldOrigins(newlyVisibleEntries, filter),
        },
      ];
    },
  ).sort(
    (left, right) =>
      right.found - left.found ||
      FILTER_NAMES.indexOf(left.filter) - FILTER_NAMES.indexOf(right.filter),
  );

  return {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions,
  };
}

function originCountsText(
  filter: FilterName,
  counts: RemovedFieldOriginCounts,
): string {
  return `Removed ${filterLabel(filter)} field: ${counts.inferred} inferred, ${counts.stated} stated, ${counts.absent} absent.`;
}

/**
 * Render removal actions and origin counts for already prepared entries.
 * This skips inference and returns null when results are not empty.
 */
export function filterRecoveryPreserveStatedSection(
  entries: readonly IndexEntry[],
  query: FilterRecoveryQuery,
): ViewElement | null {
  const snapshot = entries.slice();
  const result = buildFilterRecoveryPreserveStated(snapshot, query);
  return renderRecoverySection(snapshot, query, result);
}

function renderRecoverySection(
  snapshot: readonly IndexEntry[],
  query: FilterRecoveryQuery,
  result: FilterRecoveryPreserveStatedResult,
): ViewElement | null {
  if (!result.hasEmptyResults) {
    return null;
  }

  const { text, hasText, filters } = normalizeQuery(query);
  const heading = el(
    "h2",
    { id: "filter-recovery-preserve-stated-heading" },
    "Filter removal recovery",
  );

  if (result.suggestions.length === 0) {
    const textHasMatches =
      hasText && rankIndexEntries(snapshot, { text }).visible.length > 0;
    const message =
      hasText && !textHasMatches
        ? `No entries match the search text “${text}”. Removing a filter will not reveal matches.`
        : "No single filter removal returns any results.";
    const actions: ViewElement[] = [];
    if (hasAnyFilter(filters) && (!hasText || textHasMatches)) {
      actions.push(
        actionForm(
          "filter-index",
          text === "" ? {} : { text },
          el(
            "button",
            { type: "submit", id: "remove-all-filters" },
            "Remove all filters",
          ),
        ),
      );
    }
    return el(
      "section",
      {
        id: "filter-recovery-preserve-stated",
        "aria-labelledby": "filter-recovery-preserve-stated-heading",
      },
      heading,
      el("p", {}, message),
      ...actions,
    );
  }

  const items = result.suggestions.map((suggestion) => {
    const label = filterLabel(suggestion.filter);
    const countsId = `remove-filter-${suggestion.filter}-origins`;
    const buttonId = `remove-filter-${suggestion.filter}`;
    return el(
      "li",
      { id: `filter-recovery-option-${suggestion.filter}` },
      actionForm(
        "filter-index",
        hiddenStateFields(text, filters, suggestion.filter),
        el(
          "button",
          {
            type: "submit",
            id: buttonId,
            "aria-describedby": countsId,
          },
          `Remove the ${label} filter (${countLabel(suggestion.found)})`,
        ),
      ),
      el(
        "p",
        { id: countsId },
        originCountsText(suggestion.filter, suggestion.counts),
      ),
    );
  });

  return el(
    "section",
    {
      id: "filter-recovery-preserve-stated",
      "aria-labelledby": "filter-recovery-preserve-stated-heading",
    },
    heading,
    el(
      "p",
      {},
      "Counts show newly visible matches whose removed field was inferred, explicitly stated, or absent.",
    ),
    el("ul", {}, ...items),
  );
}

/**
 * Prepare raw local entries as navigation does, then render recovery actions
 * and announce the first suggestion using the same origin counts.
 */
export function filterRecoveryPreserveStatedView(
  entries: readonly IndexEntry[],
  query: FilterRecoveryQuery,
): PickerView {
  // Match startLocalQuery so submitting a suggestion searches the same fields.
  const snapshot = entries.map((entry) => inferFields(structuredClone(entry)));
  const result = buildFilterRecoveryPreserveStated(snapshot, query);
  const section = renderRecoverySection(snapshot, query, result);
  const first = result.suggestions[0];
  const announcement = !result.hasEmptyResults
    ? `${result.currentCount} ${result.currentCount === 1 ? "result" : "results"}.`
    : first === undefined
      ? "0 results; no single filter removal returns any results."
      : `0 results; remove the ${filterLabel(first.filter)} filter (${countLabel(first.found)}: ${first.counts.inferred} inferred, ${first.counts.stated} stated, ${first.counts.absent} absent).`;

  return {
    title: "Browse and filter index",
    body: section === null ? [] : [section],
    announcement,
  };
}
