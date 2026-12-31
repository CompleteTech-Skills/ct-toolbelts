import {
  CATEGORIES,
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import type {
  IndexHit,
  IndexQuery,
  IndexSearchResult,
} from "../../core/src/index-search.ts";
import {
  searchAllIndexHits,
  searchIndex,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import {
  startLocalQuery,
  type LocalQuerySession,
} from "../../core/src/local-query-pages.ts";
import {
  readIndexFilters,
  taskOptions,
  type FilterName,
  type IndexFilters,
} from "./index-filters.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  buildCategoryBrowseCounts,
  categoryBrowseCountsView,
} from "./filter-browse-category-counts.ts";

const DEFAULT_PAGE_LIMIT = 5;
const MAX_PAGE_LIMIT = 50;
const MAX_TEXT_LENGTH = 200;
const FILTER_NAMES: readonly FilterName[] = ["task", "category", "kind"];
const KINDS = ["skill", "tool", "belt"] as const;

export type FilteredNavigationState = {
  readonly text: string;
  readonly filters: IndexFilters;
  readonly limit: number;
  readonly offset: number;
  readonly session: LocalQuerySession | null;
  readonly result: IndexSearchResult | null;
  readonly selectedEntry: IndexEntry | null;
  readonly view: PickerView;
};

export type FilteredNavigationOutcome =
  | {
      ok: true;
      kind: "browse" | "results" | "selected";
      state: FilteredNavigationState;
      view: PickerView;
      selectedEntry?: IndexEntry;
    }
  | {
      ok: false;
      message: string;
    };

export type FilteredNavigationOptions = {
  readonly limit?: number;
  readonly previous?: FilteredNavigationState;
};

function originText(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "worked out by Tool Belts"
    : "stated by the source";
}

function cloneFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function hasAnyFilter(filters: IndexFilters): boolean {
  return (
    filters.task !== undefined ||
    filters.category !== undefined ||
    filters.kind !== undefined
  );
}

function hiddenStateFields(
  text: string,
  filters: IndexFilters,
  omit?: FilterName | readonly FilterName[],
  offset?: number,
): Record<string, string> {
  const omitted = omit === undefined ? [] : Array.isArray(omit) ? omit : [omit];
  const hidden: Record<string, string> = {};
  if (text !== "") hidden.text = text;
  for (const name of FILTER_NAMES) {
    const value = filters[name];
    if (!omitted.includes(name) && value !== undefined) hidden[name] = value;
  }
  if (offset !== undefined && offset > 0) {
    hidden.offset = String(offset);
  }
  return hidden;
}

function normalizeLimit(limit: number | undefined): number {
  const value = limit ?? DEFAULT_PAGE_LIMIT;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_PAGE_LIMIT
  ) {
    throw new RangeError(
      `limit must be an integer from 1 to ${MAX_PAGE_LIMIT}`,
    );
  }
  return value;
}

function readSingleString(
  values: ActionValues,
  key: string,
):
  | { ok: true; present: false }
  | { ok: true; present: true; value: string }
  | { ok: false; message: string } {
  if (!Object.hasOwn(values, key)) {
    return { ok: true, present: false };
  }
  const supplied = values[key];
  if (!Array.isArray(supplied) || supplied.length !== 1) {
    return { ok: false, message: `Invalid ${key} value` };
  }
  const value = supplied[0];
  if (typeof value !== "string") {
    return { ok: false, message: `Invalid ${key} value` };
  }
  return { ok: true, present: true, value };
}

function snapshotEntries(index: Pick<LocalIndex, "all">): IndexEntry[] {
  return index.all().map((entry) => inferFields(structuredClone(entry)));
}

function countMatches(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): number {
  if (text === "" && !hasAnyFilter(filters)) return entries.length;
  return searchIndex(entries, {
    ...(text === "" ? {} : { text }),
    filters,
    limit: 1,
  }).total;
}

function resultCountText(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

type CategoryProvenanceCounts = {
  readonly stated: number;
  readonly workedOut: number;
  readonly absent: number;
};

function matchingEntriesForFilters(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): IndexEntry[] {
  if (text === "" && !hasAnyFilter(filters)) {
    return [...entries];
  }
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const result = searchAllIndexHits(entries, text, filters);
  return result.hits.flatMap((hit) => {
    const entry = byId.get(hit.id);
    return entry === undefined ? [] : [entry];
  });
}

function categoryProvenanceCounts(
  entries: readonly IndexEntry[],
): CategoryProvenanceCounts {
  let stated = 0;
  let workedOut = 0;
  let absent = 0;
  for (const entry of entries) {
    if (entry.category === undefined) {
      absent += 1;
    } else if (entry.category.origin === "worked-out") {
      workedOut += 1;
    } else {
      stated += 1;
    }
  }
  return { stated, workedOut, absent };
}

function formatCategoryProvenancePreview(
  counts: CategoryProvenanceCounts,
): string {
  const workedOutSummary =
    counts.workedOut > 0
      ? "Includes worked-out categories."
      : "No worked-out categories.";
  const absentLabel =
    counts.absent === 1
      ? "1 with no category"
      : `${counts.absent} with no category`;
  return `${workedOutSummary} Returning categories: ${counts.stated} stated by the source, ${counts.workedOut} worked out by Tool Belts, ${absentLabel}.`;
}

function categoryRemovalPreview(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): string | undefined {
  const without = cloneFilters(filters);
  delete without.category;
  const matches = matchingEntriesForFilters(entries, text, without);
  if (matches.length === 0) return undefined;
  return formatCategoryProvenancePreview(categoryProvenanceCounts(matches));
}

function filterRemovalForm(
  text: string,
  filters: IndexFilters,
  filter: FilterName,
  id: string,
  label: string,
  categoryPreview: string | undefined,
): ViewNode {
  const preview = filter === "category" ? categoryPreview : undefined;
  const descriptionId = "remove-filter-category-provenance";
  return actionForm(
    "filter-index",
    hiddenStateFields(text, filters, filter),
    el(
      "button",
      {
        type: "submit",
        id,
        ...(preview === undefined ? {} : { "aria-describedby": descriptionId }),
      },
      label,
    ),
    ...(preview === undefined ? [] : [el("p", { id: descriptionId }, preview)]),
  );
}

function suggestFilterRemoval(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): { filter: FilterName; found: number }[] {
  if (entries.length === 0) return [];
  if (countMatches(entries, text, filters) > 0) return [];
  // A text query with no matches cannot be repaired by removing a filter.
  if (text !== "" && countMatches(entries, text, {}) === 0) return [];
  return FILTER_NAMES.flatMap((filter) => {
    if (filters[filter] === undefined) return [];
    const without = cloneFilters(filters);
    delete without[filter];
    const found = countMatches(entries, text, without);
    return found > 0 ? [{ filter, found }] : [];
  }).sort(
    (left, right) =>
      right.found - left.found ||
      FILTER_NAMES.indexOf(left.filter) - FILTER_NAMES.indexOf(right.filter),
  );
}

type FilterPairSuggestion = {
  readonly remove: readonly [FilterName, FilterName];
  readonly keep: FilterName;
  readonly keptValue: string;
  readonly found: number;
};

function suggestFilterPairRemoval(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): FilterPairSuggestion[] {
  if (entries.length === 0) return [];
  if (FILTER_NAMES.some((name) => filters[name] === undefined)) return [];
  if (countMatches(entries, text, filters) > 0) return [];
  if (text !== "" && countMatches(entries, text, {}) === 0) return [];
  return FILTER_NAMES.flatMap((keep) => {
    const keptValue = filters[keep];
    if (keptValue === undefined) return [];
    const remove = FILTER_NAMES.filter((name) => name !== keep) as [
      FilterName,
      FilterName,
    ];
    const found = countMatches(entries, text, { [keep]: keptValue });
    return found > 0 ? [{ remove, keep, keptValue, found }] : [];
  }).sort(
    (left, right) =>
      right.found - left.found ||
      FILTER_NAMES.indexOf(left.keep) - FILTER_NAMES.indexOf(right.keep),
  );
}

// Match index-search's normalization order. Lowercasing first can change
// which combining marks compose with the preceding letter.
function searchTaskKey(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function selectField(
  name: FilterName,
  label: string,
  current: string | undefined,
  options: readonly string[],
): ViewNode {
  const id = `filter-${name}`;
  return el(
    "label",
    { for: id },
    label,
    el(
      "select",
      { id, name },
      el("option", { value: "" }, "Any"),
      ...options.map((value) =>
        el(
          "option",
          {
            value,
            ...((
              name === "task"
                ? current !== undefined &&
                  value.toLowerCase() === current.toLowerCase() &&
                  searchTaskKey(value) === searchTaskKey(current)
                : value === current
            )
              ? { selected: true }
              : {}),
          },
          value,
        ),
      ),
    ),
  );
}

function buildFilterForm(
  text: string,
  filters: IndexFilters,
  tasks: readonly string[],
): ViewNode {
  return actionForm(
    "filter-index",
    {},
    el(
      "label",
      { for: "filter-text" },
      "Search text",
      el("input", {
        id: "filter-text",
        type: "search",
        name: "text",
        value: text,
        maxlength: String(MAX_TEXT_LENGTH),
      }),
    ),
    selectField("task", "Task", filters.task, tasks),
    selectField("category", "Category", filters.category, CATEGORIES),
    selectField("kind", "Type", filters.kind, KINDS),
    el("button", { type: "submit", id: "filter-submit" }, "Show results"),
  );
}

function filterLabel(name: FilterName): string {
  return name === "kind" ? "type" : name;
}

function obscuringFiltersForAll(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): FilterName[] {
  const found = new Set<FilterName>();
  for (const entry of entries) {
    if (searchIndex([entry], { text, limit: 1 }).total === 0) continue;
    for (const filter of FILTER_NAMES) {
      if (
        filters[filter] !== undefined &&
        searchIndex([entry], {
          text,
          filters: { [filter]: filters[filter] },
          limit: 1,
        }).total === 0
      ) {
        found.add(filter);
      }
    }
  }
  return FILTER_NAMES.filter((filter) => found.has(filter));
}

function renderEntryFields(entry: IndexEntry): ViewNode[] {
  const nodes: ViewNode[] = [];
  if (entry.description !== undefined) {
    nodes.push(el("p", {}, entry.description));
  }
  nodes.push(
    el(
      "dl",
      {},
      el("dt", {}, "Type"),
      el("dd", {}, `${entry.kind.value} (${originText(entry.kind.origin)})`),
      el("dt", {}, "Category"),
      el(
        "dd",
        {},
        entry.category === undefined
          ? "Category not known"
          : `${entry.category.value} (${originText(entry.category.origin)})`,
      ),
      el("dt", {}, "Tasks"),
      el(
        "dd",
        {},
        entry.tasks === undefined || entry.tasks.value.length === 0
          ? "None listed"
          : entry.tasks.value
              .map(
                (task) =>
                  `${taskText(task)} (${originText(entry.tasks!.origin)})`,
              )
              .join(", "),
      ),
      ...(entry.useCases === undefined || entry.useCases.value.length === 0
        ? []
        : [
            el("dt", {}, "Use cases"),
            el(
              "dd",
              {},
              entry.useCases.value
                .map(
                  (useCase) =>
                    `${useCase} (${originText(entry.useCases!.origin)})`,
                )
                .join(", "),
            ),
          ]),
      el("dt", {}, "Sources"),
      el(
        "dd",
        {},
        `${entry.sources.value.join(", ")} (${originText(entry.sources.origin)})`,
      ),
    ),
  );
  return nodes;
}

function renderHitItem(
  hit: IndexHit,
  entry: IndexEntry,
  index: number,
  text: string,
  filters: IndexFilters,
  offset: number,
): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, entry.name),
    el("p", {}, hit.line),
    ...renderEntryFields(entry),
    actionForm(
      "select-result",
      {
        ...hiddenStateFields(text, filters, undefined, offset),
        id: hit.id,
      },
      el(
        "button",
        { type: "submit", id: `select-result-${index}` },
        `View details for ${entry.name}`,
      ),
    ),
  ];
  return el("li", { id: `result-item-${index}` }, ...children);
}

function renderHiddenSection(
  entries: readonly IndexEntry[],
  result: IndexSearchResult,
  text: string,
  filters: IndexFilters,
): { nodes: ViewNode[]; announcement: string } {
  const hiddenTotal = result.hidden.total;
  const obscuring = obscuringFiltersForAll(entries, text, filters);
  const filterPhrase =
    obscuring.length === 0
      ? "active filters"
      : obscuring.map(filterLabel).join(" and ");
  const countWord = hiddenTotal === 1 ? "text match is" : "text matches are";
  const summaryText =
    obscuring.length === 1
      ? `${hiddenTotal} ${countWord} hidden by the ${filterPhrase} filter.`
      : `${hiddenTotal} ${countWord} hidden by the ${filterPhrase} filters.`;

  const listItems = result.hidden.best.map((hit) => {
    const by = hit.hiddenBy
      .map((name) =>
        FILTER_NAMES.includes(name as FilterName)
          ? filterLabel(name as FilterName)
          : name,
      )
      .join(", ");
    return el("li", {}, `${hit.line} (hidden by ${by})`);
  });

  const categoryPreview =
    result.total === 0 && obscuring.includes("category")
      ? categoryRemovalPreview(entries, text, filters)
      : undefined;
  const clearForms = obscuring.map((filter) =>
    filterRemovalForm(
      text,
      filters,
      filter,
      `clear-hidden-${filter}`,
      `Clear the ${filterLabel(filter)} filter`,
      categoryPreview,
    ),
  );

  const nodes: ViewNode[] = [
    el(
      "section",
      { "aria-label": "Hidden matches" },
      el("h2", {}, "Hidden matches"),
      el("p", {}, summaryText),
      ...(listItems.length > 0 ? [el("ul", {}, ...listItems)] : []),
      ...clearForms,
    ),
  ];

  let announcement = summaryText;
  if (result.total === 0 && obscuring.length === 1) {
    announcement += ` Clear the ${filterLabel(obscuring[0]!)} filter to view it.`;
  }
  if (obscuring[0] === "category" && categoryPreview !== undefined) {
    announcement += ` ${categoryPreview}`;
  }
  return { nodes, announcement };
}

function renderPagination(
  result: IndexSearchResult,
  text: string,
  filters: IndexFilters,
  limit: number,
  offset: number,
): ViewNode[] {
  const controls: ViewNode[] = [];
  if (offset > 0) {
    const prevOffset = Math.max(0, offset - limit);
    controls.push(
      actionForm(
        "filter-index",
        hiddenStateFields(text, filters, undefined, prevOffset),
        el("button", { type: "submit", id: "page-prev" }, "Previous page"),
      ),
    );
  }
  if (result.nextOffset !== undefined) {
    controls.push(
      actionForm(
        "filter-index",
        hiddenStateFields(text, filters, undefined, result.nextOffset),
        el("button", { type: "submit", id: "page-next" }, "Next page"),
      ),
    );
  }
  if (controls.length === 0) return [];
  const pageNumber = Math.floor(offset / limit) + 1;
  return [
    el(
      "section",
      { "aria-label": "Result pages" },
      el("h2", {}, `Page ${pageNumber}`),
      ...controls,
    ),
  ];
}

function renderViewForState(
  allEntries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
  limit: number,
  offset: number,
  session: LocalQuerySession | null,
  result: IndexSearchResult | null,
): PickerView {
  const form = buildFilterForm(
    text,
    filters,
    taskOptions(allEntries, searchTaskKey),
  );
  const browse = categoryBrowseCountsView(
    buildCategoryBrowseCounts(allEntries, text, filters),
    text,
    filters,
  );

  if (session === null || result === null) {
    const announcement =
      allEntries.length === 0
        ? "No indexed items available."
        : "Browse by category. Enter search text or choose a filter.";
    return {
      title: "Browse and filter index",
      body: [
        form,
        browse,
        el(
          "p",
          {},
          allEntries.length === 0
            ? "No indexed items are available yet."
            : "Enter search text or choose a category, task, or type to see results.",
        ),
      ],
      announcement,
    };
  }

  const body: ViewNode[] = [form, browse];
  const pageNumber = Math.floor(offset / limit) + 1;
  let announcement: string;

  if (result.hits.length > 0) {
    const items = result.hits.map((hit, idx) => {
      const details = session.details(hit.id);
      if (details === undefined) {
        return el("li", { id: `result-item-${idx}` }, el("p", {}, hit.line));
      }
      return renderHitItem(hit, details, idx, text, filters, offset);
    });
    body.push(
      el(
        "section",
        { "aria-label": "Results" },
        el("h2", {}, "Results"),
        el("ol", { id: "filtered-results" }, ...items),
      ),
    );
    body.push(...renderPagination(result, text, filters, limit, offset));
    const countLabel = `${result.total} ${result.total === 1 ? "result" : "results"}`;
    announcement = `${result.hits.length} of ${countLabel}, page ${pageNumber}.`;
  } else {
    body.push(el("p", {}, "No results match these filters."));
    announcement = "0 results.";
  }

  if (result.hidden.total > 0) {
    const hiddenSection = renderHiddenSection(
      allEntries,
      result,
      text,
      filters,
    );
    body.push(...hiddenSection.nodes);
    announcement =
      result.hits.length === 0
        ? `0 results; ${hiddenSection.announcement}`
        : `${announcement} ${hiddenSection.announcement}`;
  } else if (result.hits.length === 0) {
    const suggestions = suggestFilterRemoval(allEntries, text, filters);
    const first = suggestions[0];
    if (first === undefined) {
      const pairSuggestions = suggestFilterPairRemoval(
        allEntries,
        text,
        filters,
      );
      const firstPair = pairSuggestions[0];
      if (firstPair !== undefined) {
        for (const pair of pairSuggestions) {
          body.push(
            actionForm(
              "filter-index",
              hiddenStateFields(text, filters, pair.remove),
              el(
                "button",
                {
                  type: "submit",
                  id: `remove-filters-${pair.remove[0]}-${pair.remove[1]}`,
                },
                `Remove the ${filterLabel(pair.remove[0])} and ${filterLabel(pair.remove[1])} filters, keeping ${filterLabel(pair.keep)} “${pair.keptValue}” (${resultCountText(pair.found)})`,
              ),
            ),
          );
        }
        body.push(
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
        announcement = `0 results; remove the ${filterLabel(firstPair.remove[0])} and ${filterLabel(firstPair.remove[1])} filters, keeping ${filterLabel(firstPair.keep)} “${firstPair.keptValue}” (${resultCountText(firstPair.found)}).`;
      } else {
        const textHasMatches =
          text !== "" && countMatches(allEntries, text, {}) > 0;
        if (hasAnyFilter(filters) && (text === "" || textHasMatches)) {
          body.push(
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
        announcement =
          text !== "" && !textHasMatches
            ? `No items match the search text “${text}”.`
            : "0 results match these filters.";
      }
    } else {
      const categoryPreview = suggestions.some(
        ({ filter }) => filter === "category",
      )
        ? categoryRemovalPreview(allEntries, text, filters)
        : undefined;
      for (const { filter, found } of suggestions) {
        body.push(
          filterRemovalForm(
            text,
            filters,
            filter,
            `remove-filter-${filter}`,
            `Remove the ${filterLabel(filter)} filter (${resultCountText(found)})`,
            categoryPreview,
          ),
        );
      }
      announcement = `0 results; remove the ${filterLabel(first.filter)} filter (${resultCountText(first.found)}).`;
      if (first.filter === "category" && categoryPreview !== undefined) {
        announcement += ` ${categoryPreview}`;
      }
    }
  }

  return {
    title: "Browse and filter index",
    body,
    announcement,
  };
}

function renderSelectedView(
  entry: IndexEntry,
  text: string,
  filters: IndexFilters,
  offset: number,
): PickerView {
  return {
    title: entry.name,
    body: [
      el(
        "section",
        { "aria-label": "Selected item details" },
        el("h2", {}, entry.name),
        ...renderEntryFields(entry),
      ),
      actionForm(
        "filter-index",
        hiddenStateFields(text, filters, undefined, offset),
        el(
          "button",
          { type: "submit", id: "back-to-results" },
          "Back to results",
        ),
      ),
    ],
    announcement: `Selected ${entry.name}.`,
  };
}

function buildState(
  index: Pick<LocalIndex, "all">,
  text: string,
  filters: IndexFilters,
  limit: number,
  offset: number,
): FilteredNavigationState {
  const allEntries = snapshotEntries(index);
  const queryText = text.trim();
  const hasSearchableText = /[\p{L}\p{M}\p{N}]/u.test(queryText);
  const effectiveText = hasSearchableText ? queryText : "";
  const effectiveFilters = cloneFilters(filters);
  if (
    effectiveFilters.task !== undefined &&
    !/[\p{L}\p{M}\p{N}]/u.test(effectiveFilters.task)
  ) {
    delete effectiveFilters.task;
  }
  const hasQuery = hasSearchableText || hasAnyFilter(effectiveFilters);

  if (!hasQuery) {
    const view = renderViewForState(allEntries, "", {}, limit, 0, null, null);
    return {
      text: "",
      filters: {},
      limit,
      offset: 0,
      session: null,
      result: null,
      selectedEntry: null,
      view,
    };
  }

  const query: IndexQuery = {
    ...(effectiveText === "" ? {} : { text: effectiveText }),
    ...(hasAnyFilter(effectiveFilters)
      ? { filters: cloneFilters(effectiveFilters) }
      : {}),
    limit,
    offset,
  };
  let session = startLocalQuery(index, query);
  let result = session.result;
  if (offset > 0 && offset >= result.total) {
    const safeOffset =
      result.total === 0 ? 0 : Math.floor((result.total - 1) / limit) * limit;
    session = startLocalQuery(index, { ...query, offset: safeOffset });
    result = session.result;
    offset = safeOffset;
  }
  const view = renderViewForState(
    allEntries,
    effectiveText,
    cloneFilters(effectiveFilters),
    limit,
    offset,
    session,
    result,
  );
  return {
    text: effectiveText,
    filters: cloneFilters(effectiveFilters),
    limit,
    offset,
    session,
    result,
    selectedEntry: null,
    view,
  };
}

/**
 * Create the initial filtered navigation state and view for browsing a local index.
 */
export function startFilteredNavigation(
  index: Pick<LocalIndex, "all">,
  options: { text?: string; filters?: IndexFilters; limit?: number } = {},
): FilteredNavigationState {
  const limit = normalizeLimit(options.limit);
  const text = (options.text ?? "").trim();
  if (text.length > MAX_TEXT_LENGTH) {
    throw new RangeError(`text must be at most ${MAX_TEXT_LENGTH} characters`);
  }
  const filters = options.filters ? cloneFilters(options.filters) : {};
  return buildState(index, text, filters, limit, 0);
}

/**
 * Handle a submitted picker form action for filtered index browsing, paging,
 * clearing obscuring filters, or selecting a visible result.
 */
export function handleFilteredNavigation(
  index: Pick<LocalIndex, "all">,
  values: ActionValues,
  options: FilteredNavigationOptions = {},
): FilteredNavigationOutcome {
  let limit: number;
  try {
    limit = normalizeLimit(options.limit ?? options.previous?.limit);
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "Invalid page limit",
    };
  }

  const actionResult = readSingleString(values, "action");
  if (!actionResult.ok) return actionResult;
  const action = actionResult.present ? actionResult.value : "filter-index";

  if (action === "select-result") {
    const allowedKeys = new Set([
      "action",
      "id",
      "text",
      "offset",
      ...FILTER_NAMES,
    ]);
    if (Object.keys(values).some((key) => !allowedKeys.has(key))) {
      return { ok: false, message: "Unknown selection parameter" };
    }
    const idResult = readSingleString(values, "id");
    if (!idResult.ok || !idResult.present || idResult.value.trim() === "") {
      return { ok: false, message: "Select a valid result" };
    }

    const previous = options.previous;
    if (
      previous === undefined ||
      previous.session === null ||
      previous.result === null
    ) {
      return { ok: false, message: "No active results to select from" };
    }
    const visibleHit = previous.result.hits.find(
      (hit) => hit.id === idResult.value,
    );
    if (visibleHit === undefined) {
      return {
        ok: false,
        message: "Selected result is not on the current page",
      };
    }
    const entry = previous.session.details(visibleHit.id);
    if (entry === undefined) {
      return { ok: false, message: "Selected result is no longer available" };
    }

    const view = renderSelectedView(
      entry,
      previous.text,
      previous.filters,
      previous.offset,
    );
    const state: FilteredNavigationState = {
      ...previous,
      selectedEntry: entry,
      view,
    };
    return {
      ok: true,
      kind: "selected",
      state,
      view,
      selectedEntry: entry,
    };
  }

  if (action !== "filter-index") {
    return { ok: false, message: "Unknown filter action" };
  }

  const textResult = readSingleString(values, "text");
  if (!textResult.ok) return textResult;
  const text = textResult.present ? textResult.value.trim() : "";
  if (text.length > MAX_TEXT_LENGTH) {
    return {
      ok: false,
      message: `Search text must be at most ${MAX_TEXT_LENGTH} characters`,
    };
  }

  const offsetResult = readSingleString(values, "offset");
  if (!offsetResult.ok) return offsetResult;
  let offset = 0;
  if (offsetResult.present && offsetResult.value !== "") {
    if (!/^\d+$/.test(offsetResult.value)) {
      return { ok: false, message: "Invalid page offset" };
    }
    offset = Number(offsetResult.value);
    if (!Number.isSafeInteger(offset)) {
      return { ok: false, message: "Invalid page offset" };
    }
  }

  const filterValues: Record<string, readonly string[]> = {};
  for (const [key, value] of Object.entries(values)) {
    if (key === "text" || key === "offset") continue;
    filterValues[key] = value;
  }

  const parsed = readIndexFilters(filterValues);
  if (!parsed.ok) return parsed;

  const nextState = buildState(index, text, parsed.filters, limit, offset);
  return {
    ok: true,
    kind: nextState.session === null ? "browse" : "results",
    state: nextState,
    view: nextState.view,
  };
}
