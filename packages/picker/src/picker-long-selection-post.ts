import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { pickerResultControlContext } from "./picker-result-control-context.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import type { SearchSelectionSnapshot } from "./search-result-selection.ts";
import { readPicks, searchView, type SearchState } from "./search-view.ts";

const MAX_PAGE_SIZE = 50;
const FORM = "pick-items-form";
const ACTION = "pick-page-items";
const REVIEW =
  "Search results changed. Review the current page and choose again.";
const INVALID = "Review the selection on this page and try again.";

type Results = Extract<SearchState, { state: "results" | "offline" }>;
type Query = {
  snapshot: SearchSelectionSnapshot;
  state: Results;
  offset: number;
  selected: Set<string>;
};

export type LongSelectionResult =
  | { ok: true; kind: "page"; view: PickerView }
  | { ok: true; kind: "preview"; values: ActionValues }
  | { ok: false; message: string };

function matches(query: Query, snapshot: SearchSelectionSnapshot): boolean {
  return (
    query.snapshot === snapshot &&
    query.state.text === snapshot.text &&
    isDeepStrictEqual(query.state, snapshot.state) &&
    "rows" in snapshot.state &&
    isDeepStrictEqual(snapshot.state.rows, snapshot.rows)
  );
}

function single(values: ActionValues, key: string): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const list = values[key];
  return Array.isArray(list) && list.length === 1 && typeof list[0] === "string"
    ? list[0]
    : undefined;
}

// Change only the external item controls. Belt forms and the visible row details
// keep their original values, including the IDs in the selection summary.
function compactControl(
  node: ViewNode,
  positions: ReadonlyMap<string, string>,
): ViewNode {
  if (typeof node === "string") return node;
  const { attrs } = node;
  if (node.tag === "input" && attrs.form === FORM && attrs.name === "item") {
    const value = positions.get(String(attrs.value));
    if (value === undefined)
      throw new RangeError("Unknown search result control.");
    return { ...node, attrs: { ...attrs, name: "position", value } };
  }
  return {
    ...node,
    children: node.children.map((child) => compactControl(child, positions)),
  };
}

function pageSelectionSummary(
  section: ViewElement,
  empty: boolean,
): ViewElement {
  return {
    ...section,
    children: section.children.map((child) => {
      if (typeof child === "string") return child;
      if (child.tag === "h2")
        return el("h2", child.attrs, "Selected results on this page");
      if (empty && child.tag === "p")
        return el(
          "p",
          child.attrs,
          "No individual results selected on this page (0 skills, 0 tools).",
        );
      return child;
    }),
  };
}

/**
 * Keep one active form per picker. Pass the same snapshot to show on return
 * from preview and to read on submission. Reset as soon as a new query starts,
 * even if it repeats the text. Only expanded values go to selectSearchResult.
 */
export function createLongSelectionPost(pageSize = MAX_PAGE_SIZE) {
  // Match the index page limit. Even all 50 encoded positions fit well below 64 KiB.
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
    throw new RangeError("Page size must be an integer from 1 to 50.");
  }

  let query: Query | undefined;
  let page: string | undefined;

  function reset(): void {
    query = undefined;
    page = undefined;
  }

  function render(current: Query): PickerView {
    const { state, offset, selected } = current;
    const rows = state.rows.slice(offset, offset + pageSize);
    const positions = new Map(
      rows.map((row, index) => [row.id, String(index)]),
    );
    const selectedIds = rows
      .filter((row) => selected.has(row.id))
      .map((row) => row.id);
    const view = pickerResultControlContext({ ...state, rows, selectedIds });
    page = undefined;
    if (rows.length === 0) return view;

    const buttons: ViewNode[] = [];
    if (rows.some((row) => row.kind !== "belt") || selected.size > 0) {
      buttons.push(
        el(
          "button",
          { type: "submit", id: "pick-items-submit" },
          "Choose selected",
        ),
      );
    }
    if (offset > 0)
      buttons.push(
        el(
          "button",
          { type: "submit", name: "move", value: "previous" },
          "Previous page",
        ),
      );
    if (offset + pageSize < state.rows.length)
      buttons.push(
        el(
          "button",
          { type: "submit", name: "move", value: "next" },
          "Next page",
        ),
      );
    if (buttons.length === 0) return view;

    page = randomUUID();
    const summary = `Page ${offset / pageSize + 1} of ${Math.ceil(state.rows.length / pageSize)}. ${selected.size - selectedIds.length} selected on other pages.`;
    const form = actionForm(ACTION, { page }, el("p", {}, summary), ...buttons);
    const body = view.body
      .filter((node) => typeof node === "string" || node.attrs.id !== FORM)
      .map((node) =>
        state.rows.length > pageSize &&
        typeof node !== "string" &&
        node.attrs.id === "selection-summary"
          ? pageSelectionSummary(node, selectedIds.length === 0)
          : compactControl(node, positions),
      );
    return {
      ...view,
      body: [...body, { ...form, attrs: { id: FORM } }],
      announcement: [view.announcement, summary].join(" "),
    };
  }

  function show(snapshot: SearchSelectionSnapshot): PickerView {
    if (query && matches(query, snapshot)) return render(query);
    reset();
    const { state, rows, text } = snapshot;
    if (state.state !== "results" && state.state !== "offline")
      return searchView(state);
    if (text !== state.text || !isDeepStrictEqual(rows, state.rows))
      throw new RangeError(REVIEW);
    if (new Set(rows.map((row) => row.id)).size !== rows.length)
      throw new RangeError("Duplicate search result ID.");
    const selectedIds = state.selectedIds ?? [];
    if (selectedIds.length > 0) {
      const picks = readPicks({ item: selectedIds }, rows);
      if (!picks.ok) throw new RangeError(picks.message);
    }
    query = {
      snapshot,
      state: structuredClone(state),
      offset: 0,
      selected: new Set(selectedIds),
    };
    return render(query);
  }

  function read(
    values: ActionValues,
    current: SearchSelectionSnapshot,
  ): LongSelectionResult {
    if (
      !query ||
      !page ||
      single(values, "page") !== page ||
      !matches(query, current)
    ) {
      return { ok: false, message: REVIEW };
    }
    const move = single(values, "move");
    const { offset, state, selected } = query;
    const invalid = { ok: false, message: INVALID } as const;
    if (
      single(values, "action") !== ACTION ||
      Object.keys(values).some(
        (key) => !["action", "page", "position", "move"].includes(key),
      ) ||
      (Object.hasOwn(values, "move") &&
        move !== "previous" &&
        move !== "next") ||
      (move === "previous" && offset === 0) ||
      (move === "next" && offset + pageSize >= state.rows.length)
    )
      return invalid;

    const positions = Object.hasOwn(values, "position") ? values.position : [];
    const rows = state.rows.slice(offset, offset + pageSize);
    if (!Array.isArray(positions) || positions.length > rows.length)
      return invalid;

    // Replace this page atomically. An absent checkbox only clears a visible row.
    const next = new Set(selected);
    for (const row of rows) next.delete(row.id);
    for (const position of positions) {
      if (typeof position !== "string") return invalid;
      const index = Number(position);
      if (!Number.isInteger(index) || String(index) !== position)
        return invalid;
      const row = rows[index];
      if (!row || row.kind === "belt" || next.has(row.id)) return invalid;
      next.add(row.id);
    }
    if (move !== undefined) {
      query.offset += move === "next" ? pageSize : -pageSize;
      query.selected = next;
      return { ok: true, kind: "page", view: render(query) };
    }

    const ids = state.rows
      .filter((row) => next.has(row.id))
      .map((row) => row.id);
    const picks = readPicks({ item: ids }, state.rows);
    if (!picks.ok) return picks;
    page = undefined;
    query.selected = next;
    return {
      ok: true,
      kind: "preview",
      values: { action: ["pick-items"], item: picks.ids },
    };
  }

  return { show, read, reset };
}
