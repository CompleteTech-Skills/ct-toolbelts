import { taskText } from "../../core/src/index-entry.ts";
import {
  formatLine,
  searchValueMatchesQueryWord,
} from "../../core/src/index-search.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

function group(label: string, rows: string[]): ViewNode[] {
  if (!rows.length) return [];
  return [
    el("h3", {}, `${label} (${rows.length})`),
    el("ul", {}, ...rows.map((row) => el("li", {}, row))),
  ];
}

/** A standalone section for the visible hits of a category browse page. */
export function filterCategoryProvenanceReviewView(
  state: FilteredNavigationState,
): PickerView | null {
  const { filters, result, session, selectedEntry, offset, text } = state;
  const { category, task, kind } = filters;
  if (category === undefined || !result || selectedEntry) return null;

  const stated: string[] = [];
  const workedOut: string[] = [];
  const unavailable: string[] = [];
  for (const [index, hit] of result.hits.entries()) {
    const rank = `Result ${offset + index + 1}`;
    const entry = session?.details(hit.id);
    // A refresh can pair the displayed hit with newer details. Check the
    // identity and displayed summary before attributing an origin to it.
    if (
      !entry ||
      entry.id !== hit.id ||
      entry.category?.value !== category ||
      (kind !== undefined && entry.kind.value !== kind) ||
      (task !== undefined &&
        !entry.tasks?.value.some((value) =>
          searchValueMatchesQueryWord(taskText(value), task),
        )) ||
      formatLine(entry) !== hit.line
    ) {
      unavailable.push(rank);
      continue;
    }
    const rows = entry.category.origin === "worked-out" ? workedOut : stated;
    rows.push(`${rank}. ${entry.name} (${entry.kind.value})`);
  }

  const title = `Category origins for ${category} on this page`;
  const empty = "No results on this page.";
  const summary =
    result.hits.length === 0
      ? empty
      : `${stated.length} stated by the source, ${workedOut.length} worked out by Tool Belts` +
        (unavailable.length ? `, ${unavailable.length} unavailable.` : ".");
  const retained: Record<string, string> = {};
  if (text !== "") retained.text = text;
  if (task !== undefined) retained.task = task;
  if (kind !== undefined) retained.kind = kind;
  const clear = "Clear category filter";
  const headingId = "filter-category-provenance-heading";
  return {
    title,
    body: [
      el(
        "section",
        { "aria-labelledby": headingId },
        el("h2", { id: headingId }, title),
        ...(result.hits.length === 0 ? [el("p", {}, empty)] : []),
        ...group("Category stated by the source", stated),
        ...group("Category worked out by Tool Belts", workedOut),
        ...group("Details unavailable", unavailable),
        actionForm(
          "filter-index",
          retained,
          el(
            "button",
            { type: "submit", id: "filter-category-provenance-clear" },
            clear,
          ),
        ),
      ),
    ],
    announcement: `${title}. ${summary} ${clear}.`,
  };
}
