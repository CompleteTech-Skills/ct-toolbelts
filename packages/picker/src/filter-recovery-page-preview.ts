import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  prepareIndexSearch,
  validateIndexPagination,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import {
  readIndexFilters,
  type FilterName,
  type IndexFilters,
} from "./index-filters.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

const names: readonly FilterName[] = ["task", "category", "kind"];
const labels = { task: "task", category: "category", kind: "type" };
const searchable = /[\p{L}\p{M}\p{N}]/u;
const list = new Intl.ListFormat("en");

type CurrentQuery = Pick<FilteredNavigationState, "text" | "filters" | "limit">;

type PageMatch = Readonly<
  Pick<IndexEntry, "id" | "name" | "kind" | "category" | "tasks">
> & {
  /** Position in the resulting page, including matches already visible. */
  readonly rank: number;
};

export type FilterRemovalPage = {
  readonly filter: FilterName;
  readonly remainingFilters: Readonly<IndexFilters>;
  readonly total: number;
  readonly newOnFirstPage: readonly PageMatch[];
  readonly beyondFirstPage: number;
  readonly newBeyondFirstPage: number;
};

export type FilterRecoveryPagePreview = CurrentQuery & {
  readonly currentCount: number;
  readonly suggestions: readonly FilterRemovalPage[];
};

function pickerQuery(current: CurrentQuery): CurrentQuery {
  const { limit } = validateIndexPagination({ limit: current.limit });
  const text = current.text.trim();
  const values: Record<string, string[]> = {};
  for (const key of names) {
    const value = current.filters[key];
    if (value !== undefined) values[key] = [value];
  }
  const parsed = readIndexFilters(values);
  if (!parsed.ok) throw new RangeError(parsed.message);
  const { filters } = parsed;
  if (text.length > 200)
    throw new RangeError("Search text must be at most 200 characters");
  // HTML and FormData would replace these characters on submission.
  if (
    /[\0\p{Surrogate}]/u.test(text) ||
    /[\0\p{Surrogate}]/u.test(filters.task ?? "")
  ) {
    throw new RangeError(
      "Search text and task must round-trip through the picker form",
    );
  }
  // Filtered navigation drops punctuation-only values before index search.
  if (filters.task !== undefined && !searchable.test(filters.task))
    delete filters.task;
  return { text: searchable.test(text) ? text : "", filters, limit };
}

/**
 * Supply the same local index contents as filtered navigation. Read them
 * once to compare the current query with each single removal.
 * Never page the caller's session. A removal starts at offset zero even if
 * the user is reading a later page or has opened a result.
 */
export function buildFilterRecoveryPagePreview(
  index: Pick<LocalIndex, "all">,
  current: CurrentQuery,
): FilterRecoveryPagePreview {
  const query = pickerQuery(current);
  const { text, filters, limit } = query;
  const entries = structuredClone(index.all()).map(inferFields);
  if (new Set(entries.map(({ id }) => id)).size !== entries.length) {
    throw new TypeError("Duplicate index entry ID");
  }
  const active = names.filter((name) => filters[name] !== undefined);
  const before =
    text || active.length ? prepareIndexSearch(entries, query).visible : [];
  const eligible = new Set(before.map(({ entry }) => entry.id));
  const suggestions: FilterRemovalPage[] = [];
  for (const filter of active) {
    const remainingFilters = { ...filters };
    delete remainingFilters[filter];
    let total: number;
    let firstPage: IndexEntry[];
    if (!text && active.length === 1) {
      // Clearing the form returns to category browse. Removing the only
      // filter instead opens the whole index, including when some results
      // already match that filter.
      total = entries.length;
      firstPage = entries
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        .slice(0, limit);
    } else {
      const { visible } = prepareIndexSearch(entries, {
        text,
        filters: remainingFilters,
        limit,
      });
      total = visible.length;
      firstPage = visible.slice(0, limit).map(({ entry }) => entry);
    }
    // Filters are conjunctive. Every original match still qualifies, even
    // if a higher ranked new match pushes it onto a later page.
    const added = total - eligible.size;
    if (!added) continue;
    const newOnFirstPage = firstPage.flatMap((entry, position) => {
      const { id, name, kind, category, tasks } = entry;
      return eligible.has(id)
        ? []
        : [{ id, name, rank: position + 1, kind, category, tasks }];
    });
    suggestions.push({
      filter,
      remainingFilters,
      total,
      newOnFirstPage,
      beyondFirstPage: total - firstPage.length,
      newBeyondFirstPage: added - newOnFirstPage.length,
    });
  }
  // Hidden text controls follow picker order. Filter-only recovery puts the
  // largest result set first, retaining picker order for ties.
  if (!text) suggestions.sort((a, b) => b.total - a.total);
  return { ...query, currentCount: eligible.size, suggestions };
}

function marked(value: string, origin: FieldOrigin) {
  const source =
    origin === "worked-out"
      ? "worked out by Tool Belts"
      : "stated by the source";
  return `${value} (${source})`;
}

function matchItem({ rank, name, kind, category, tasks }: PageMatch) {
  return el(
    "li",
    {},
    el("strong", {}, `Rank ${rank}. `, name),
    el(
      "dl",
      {},
      el("dt", {}, "Type"),
      el("dd", {}, marked(kind.value, kind.origin)),
      el("dt", {}, "Category"),
      el(
        "dd",
        {},
        category ? marked(category.value, category.origin) : "Unknown",
      ),
      el("dt", {}, "Tasks"),
      el(
        "dd",
        {},
        tasks?.value.length
          ? marked(tasks.value.map(taskText).join(", "), tasks.origin)
          : "None listed",
      ),
    ),
  );
}

function summary(row: FilterRemovalPage) {
  const count = row.newOnFirstPage.length;
  const first = count
    ? `${count} new ${count === 1 ? "match" : "matches"} on the first page.`
    : "No new matches on the first page.";
  const later = row.beyondFirstPage;
  const extra = later ? ` (${row.newBeyondFirstPage} newly visible)` : "";
  return `${first} ${later} ${later === 1 ? "match" : "matches"} beyond the first page${extra}.`;
}

function removalSection(
  { text, filters }: CurrentQuery,
  row: FilterRemovalPage,
) {
  const { filter, remainingFilters, newOnFirstPage } = row;
  const id = `filter-preview-${filter}`;
  const detailsId = `${id}-matches`;
  const label = `the ${labels[filter]} filter “${filters[filter]}”`;
  const kept = text ? [`the search “${text}”`] : [];
  for (const key of names) {
    const value = remainingFilters[key];
    if (value !== undefined) kept.push(`${labels[key]} “${value}”`);
  }
  return el(
    "section",
    { "aria-labelledby": `${id}-heading` },
    el("h2", { id: `${id}-heading` }, `Without ${label}`),
    el(
      "p",
      { id: `${id}-kept` },
      kept.length
        ? `Keep ${list.format(kept)}.`
        : "Show all indexed items in ID order.",
    ),
    el("p", { id: `${id}-counts` }, summary(row)),
    ...(newOnFirstPage.length
      ? [el("ul", { id: detailsId }, ...newOnFirstPage.map(matchItem))]
      : []),
    actionForm(
      "filter-index",
      { ...(text ? { text } : {}), ...remainingFilters },
      el(
        "button",
        {
          id,
          type: "submit",
          "aria-describedby": `${id}-kept ${id}-counts`,
          ...(newOnFirstPage.length ? { "aria-details": detailsId } : {}),
        },
        `Remove ${label}`,
      ),
    ),
  );
}

/** Render the captured preview. Only an explicit submit changes navigation. */
export function filterRecoveryPagePreviewView(
  preview: FilterRecoveryPagePreview,
): PickerView {
  const title = "Preview filter removals";
  const first = preview.suggestions[0];
  if (!first) {
    const message = Object.keys(preview.filters).length
      ? "No single filter removal reveals additional results."
      : "No active filters to remove.";
    return { title, body: [el("p", {}, message)], announcement: message };
  }
  return {
    title,
    announcement: `Preview without the ${labels[first.filter]} filter. ${summary(first)}`,
    body: preview.suggestions.map((row) => removalSection(preview, row)),
  };
}
