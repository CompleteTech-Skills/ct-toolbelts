import {
  CATEGORIES,
  type Category,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import { searchIndex } from "../../core/src/index-search.ts";
import type { IndexFilters } from "./index-filters.ts";
import { actionForm, el, type ViewNode } from "./picker-view.ts";

export type CategoryBrowseCount = {
  readonly category: Category;
  readonly total: number;
  readonly stated: number;
  readonly workedOut: number;
};

export type CategoryBrowseCounts = {
  readonly categories: readonly CategoryBrowseCount[];
  readonly unclassified: number;
};

function enrichedSnapshot(entries: readonly IndexEntry[]): IndexEntry[] {
  return entries.map((entry) => inferFields(structuredClone(entry)));
}

/** Count complete local query results after replacing only the category filter. */
export function buildCategoryBrowseCounts(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
): CategoryBrowseCounts {
  const snapshot = enrichedSnapshot(entries);
  const { category: _replacedCategory, ...baseFilters } = filters;
  const categories = CATEGORIES.map((category) => {
    const result = searchIndex(snapshot, {
      ...(text === "" ? {} : { text }),
      filters: { ...filters, category },
      limit: 1,
    });
    let stated = 0;
    let workedOut = 0;
    for (const entry of snapshot) {
      if (entry.category?.value !== category) continue;
      if (
        searchIndex([entry], {
          ...(text === "" ? {} : { text }),
          filters: { ...filters, category },
          limit: 1,
        }).total === 0
      ) {
        continue;
      }
      if (entry.category.origin === "stated") stated += 1;
      else workedOut += 1;
    }
    return { category, total: result.total, stated, workedOut };
  });
  const unclassified = snapshot.filter(
    (entry) =>
      entry.category === undefined &&
      searchIndex([entry], {
        ...(text === "" ? {} : { text }),
        filters: baseFilters,
        limit: 1,
      }).total > 0,
  ).length;

  return { categories, unclassified };
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** Render category choices that retain the current text, task and type values. */
export function categoryBrowseCountsView(
  summary: CategoryBrowseCounts,
  text: string,
  filters: IndexFilters,
): ViewNode {
  const hidden: Record<string, string> = {};
  if (text !== "") hidden.text = text;
  if (filters.task !== undefined) hidden.task = filters.task;
  if (filters.kind !== undefined) hidden.kind = filters.kind;

  return el(
    "section",
    { "aria-label": "Browse by category" },
    el("h2", {}, "Browse by category"),
    ...summary.categories.map((item) =>
      actionForm(
        "filter-index",
        { ...hidden, category: item.category },
        el(
          "button",
          { type: "submit", id: `browse-category-${item.category}` },
          `${item.category} (${item.total})`,
        ),
        el(
          "p",
          { "aria-label": `${item.category} category origins` },
          `${item.stated} stated, ${item.workedOut} worked out by Tool Belts`,
        ),
      ),
    ),
    el(
      "p",
      {},
      `${countLabel(summary.unclassified, "entry", "entries")} have no category (unclassified). Choosing other selects only entries labelled other.`,
    ),
  );
}
