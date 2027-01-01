import { searchIndex, type IndexHit } from "../../core/src/index-search.ts";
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

// Filtered navigation keeps the full names in the result headings. The
// search lines can truncate them or collapse distinct whitespace.
function displayedNames(view: PickerView) {
  for (const section of view.body) {
    if (typeof section === "string" || section.tag !== "section") continue;
    const list = section.children.find(
      (node) =>
        typeof node !== "string" && node.attrs.id === "filtered-results",
    );
    if (!list || typeof list === "string") continue;
    return list.children.map((item) => {
      if (typeof item === "string") return undefined;
      const heading = item.children[0];
      if (typeof heading === "string" || heading?.tag !== "h3")
        return undefined;
      return heading.children.length === 1 ? heading.children[0] : undefined;
    });
  }
  return [];
}

// Search lines omit tags and can truncate text. The same query returns
// matches in a stable order, so compare every field and word as well.
function sameHit(displayed: IndexHit, current: IndexHit | undefined): boolean {
  return (
    current !== undefined &&
    current.id === displayed.id &&
    current.line === displayed.line &&
    current.matched.length === displayed.matched.length &&
    current.matched.every(
      ({ field, word }, i) =>
        field === displayed.matched[i].field &&
        word === displayed.matched[i].word,
    )
  );
}

/** A standalone section for the visible hits of a category browse page. */
export function filterCategoryProvenanceReviewView(
  state: FilteredNavigationState,
): PickerView | null {
  const { filters, result, session, selectedEntry, offset, limit, text } =
    state;
  const { category, task, kind } = filters;
  if (category === undefined || !result || selectedEntry) return null;

  const stated: string[] = [];
  const workedOut: string[] = [];
  const unavailable: string[] = [];
  const names = displayedNames(state.view);
  // After an offset correction, session.result can still be the empty page.
  // Read the displayed range without moving the session's pagination cursor.
  const hits = session?.readPage({ offset, limit }).hits;
  const pageSession =
    hits?.length === result.hits.length &&
    result.hits.every((hit, i) => sameHit(hit, hits[i]))
      ? session
      : null;
  for (const [index, hit] of result.hits.entries()) {
    const rank = `Result ${offset + index + 1}`;
    const entry = pageSession?.details(hit.id);
    if (
      !entry ||
      entry.id !== hit.id ||
      entry.name !== names[index] ||
      entry.category?.value !== category ||
      !sameHit(hit, searchIndex([entry], { text, filters }).hits[0])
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
