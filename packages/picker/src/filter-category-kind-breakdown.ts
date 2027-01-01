import type { Category, IndexEntry } from "../../core/src/index-entry.ts";
import { rankIndexEntries } from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { IndexFilters } from "./index-filters.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

const kinds = ["skill", "tool", "belt"] as const;

export type CategoryKindCount = {
  readonly kind: IndexEntry["kind"]["value"];
  readonly selected: boolean;
  readonly total: number;
  readonly stated: number;
  readonly workedOut: number;
};

export type CategoryKindBreakdown = {
  readonly category: Category;
  readonly total: number;
  readonly kinds: readonly CategoryKindCount[];
};

/** Use the full local snapshot, before paging or applying the chosen type. */
export function buildCategoryKindBreakdown(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  text = "",
): CategoryKindBreakdown | null {
  const { category, task } = filters;
  if (category === undefined) return null;

  const { visible } = rankIndexEntries(entries.map(inferFields), {
    text,
    filters: { category, task },
  });
  const counts = {
    skill: { stated: 0, workedOut: 0 },
    tool: { stated: 0, workedOut: 0 },
    belt: { stated: 0, workedOut: 0 },
  };
  for (const { entry } of visible) {
    const count = counts[entry.kind.value];
    if (entry.category?.origin === "worked-out") count.workedOut++;
    else count.stated++;
  }

  return {
    category,
    total: visible.length,
    kinds: kinds.map((kind) => ({
      kind,
      selected: filters.kind === kind,
      total: counts[kind].stated + counts[kind].workedOut,
      ...counts[kind],
    })),
  };
}

function kindLabel(row: CategoryKindCount): string {
  const name = row.total === 1 ? row.kind : row.kind + "s";
  const label = `${row.total} ${name}${row.selected ? " (selected)" : ""}`;
  if (row.total === 0) return label;
  if (row.workedOut === 0) return `${label}. Category stated by the source`;
  if (row.stated === 0) return `${label}. Category worked out by Tool Belts`;
  return `${label}. Category stated for ${row.stated}, worked out by Tool Belts for ${row.workedOut}`;
}

/** Each native button replaces just the type and starts on the first page. */
export function categoryKindBreakdownView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  text = "",
): PickerView | null {
  const summary = buildCategoryKindBreakdown(entries, filters, text);
  if (summary === null) return null;

  const title = `Result types in ${summary.category}`;
  const retained: Record<string, string> = { category: summary.category };
  if (text !== "") retained.text = text;
  if (filters.task !== undefined) retained.task = filters.task;

  const results = `${summary.total} ${summary.total === 1 ? "result" : "results"}`;
  const scope = `${results} across all types`;
  const announcement = [title, scope];
  const controls = summary.kinds.map((row) => {
    const label = kindLabel(row);
    announcement.push(label);
    return actionForm(
      "filter-index",
      { ...retained, kind: row.kind },
      el(
        "button",
        { type: "submit", ...(row.selected ? { "aria-current": "true" } : {}) },
        label,
      ),
    );
  });
  if (filters.kind !== undefined) {
    const clear =
      summary.total === 0
        ? "Clear type filter"
        : `Clear type filter to show ${results}`;
    announcement.push(clear);
    controls.push(
      actionForm(
        "filter-index",
        retained,
        el("button", { type: "submit" }, clear),
      ),
    );
  }

  return {
    title,
    body: [
      el(
        "section",
        { "aria-labelledby": "category-kind-heading" },
        el("h2", { id: "category-kind-heading" }, title),
        ...(text === "" ? [] : [el("p", {}, `Search results for “${text}”`)]),
        ...(filters.task === undefined
          ? []
          : [el("p", {}, `Task “${filters.task}”`)]),
        el("p", {}, scope),
        ...controls,
      ),
    ],
    announcement: announcement.join(". ") + ".",
  };
}
