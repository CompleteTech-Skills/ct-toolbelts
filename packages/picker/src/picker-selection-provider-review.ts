import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

const title = "Selected results by provider";

function selectedResult(row: ResultRow): ViewElement {
  return el(
    "li",
    {},
    el("h4", {}, row.name, " (", row.kind, ")"),
    el(
      "dl",
      {},
      el("dt", {}, "Result ID"),
      el("dd", {}, row.id),
      el("dt", {}, "Sources"),
      el(
        "dd",
        {},
        row.sources.length ? row.sources.join(", ") : "No source listed",
      ),
      el("dt", {}, "Trust"),
      el("dd", {}, row.trust),
    ),
  );
}

function idList(heading: string, ids: readonly string[]): ViewElement {
  return el(
    "div",
    {},
    el("h3", {}, heading),
    el("ul", {}, ...ids.map((id) => el("li", {}, id))),
  );
}

/** Review the current selection in pick order, including each belt as a single row. */
export function pickerSelectionProviderReview(
  state: SearchState,
): ViewElement | null {
  if (state.state !== "results" && state.state !== "offline") return null;

  const selected = new Set(state.selectedIds);
  // As in selectSearchResult, a repeated row ID cannot identify a unique result.
  const matches = new Map<string, ResultRow | null>();
  for (const row of state.rows) {
    if (selected.has(row.id))
      matches.set(row.id, matches.has(row.id) ? null : row);
  }

  const groups = new Map<string | null, ResultRow[]>();
  const missing: string[] = [];
  const ambiguous: string[] = [];
  for (const id of selected) {
    const row = matches.get(id);
    if (row === undefined) {
      missing.push(id);
    } else if (row === null) {
      ambiguous.push(id);
    } else {
      const provider = row.provider?.trim() ? row.provider : null;
      const group = groups.get(provider);
      if (group) group.push(row);
      else groups.set(provider, [row]);
    }
  }

  const children: ViewNode[] = [el("h2", {}, title)];
  if (!selected.size) children.push(el("p", {}, "No results selected."));
  else if (state.state === "offline")
    children.push(el("p", {}, "Offline. Showing saved results only."));

  for (const [provider, rows] of groups) {
    children.push(
      provider === null
        ? el("h3", {}, "Provider not known")
        : el("h3", {}, "Listed provider — ", provider),
      el("ul", {}, ...rows.map(selectedResult)),
    );
  }
  if (missing.length)
    children.push(idList("No longer in current results", missing));
  if (ambiguous.length)
    children.push(idList("Ambiguous result IDs", ambiguous));
  return el("section", { "aria-label": title }, ...children);
}

/** Keep the review beside the selection summary, before the existing preview action. */
export function pickerSelectionProviderReviewView(
  state: SearchState,
): PickerView {
  const view = searchView(state);
  const review = pickerSelectionProviderReview(state);
  if (!review) return view;
  const body = [...view.body];
  const action = body.findIndex(
    (node) => typeof node !== "string" && node.attrs.id === "pick-items-form",
  );
  body.splice(action < 0 ? body.length : action, 0, review);
  return { ...view, body };
}
