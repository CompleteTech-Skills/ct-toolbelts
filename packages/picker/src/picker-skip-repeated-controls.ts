import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  readPicks,
  searchView,
  type ResultRow,
  type SearchState,
} from "./search-view.ts";

export const SKIP_TO_SELECTION_ACTION = "skip-to-selection-actions";
export const RETURN_TO_RESULTS_ACTION = "return-to-search-results";
export const PICK_ITEMS_ACTION = "pick-items";
export const PICK_ITEMS_FORM_ID = "pick-items-form";

export const SKIP_NAVIGATION_ID = "skip-repeated-controls";
export const SKIP_TO_SELECTION_BUTTON_ID = "skip-to-selection-actions";
export const RETURN_TO_RESULTS_BUTTON_ID = "return-to-search-results";
export const SELECTION_ACTIONS_SECTION_ID = "selection-actions-section";
export const REMOVED_SELECTION_NOTICE_ID = "removed-selection-notice";

export type SkipRepeatedControlsMode = "results" | "selection";

export type SkipRepeatedControlsState = {
  readonly search: SearchState;
  readonly mode: SkipRepeatedControlsMode;
  readonly selectedIds: readonly string[];
  readonly removedSelectionIds: readonly string[];
  readonly notice?: string;
};

export type SkipRepeatedControlsActionResult =
  | {
      readonly ok: true;
      readonly kind: "navigate";
      readonly destination: SkipRepeatedControlsMode;
      readonly state: SkipRepeatedControlsState;
      readonly announcement: string;
    }
  | {
      readonly ok: true;
      readonly kind: "pick";
      readonly ids: string[];
      readonly state: SkipRepeatedControlsState;
      readonly announcement: string;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

export type CreateSkipRepeatedControlsOptions = {
  readonly mode?: SkipRepeatedControlsMode;
  readonly selectedIds?: readonly string[];
};

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function uniqueIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      unique.push(id);
    }
  }
  return unique;
}

function isResultOrOffline(
  state: SearchState,
): state is Extract<SearchState, { state: "results" | "offline" }> {
  return state.state === "results" || state.state === "offline";
}

function hasResultControls(search: SearchState): boolean {
  return isResultOrOffline(search) && search.rows.length > 0;
}

function isElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function pickableRows(rows: readonly ResultRow[]): ResultRow[] {
  return rows.filter((row) => row.kind !== "belt");
}

function currentPickedRows(
  search: Extract<SearchState, { state: "results" | "offline" }>,
  selectedIds: readonly string[],
): ResultRow[] {
  const selected = new Set(selectedIds);
  return search.rows.filter(
    (row) => row.kind !== "belt" && selected.has(row.id),
  );
}

function withSelectedIds(
  search: SearchState,
  selectedIds: readonly string[],
): SearchState {
  if (!isResultOrOffline(search)) return search;
  return { ...search, selectedIds };
}

function convertPickFormActionToButton(node: ViewNode): ViewNode {
  if (!isElement(node)) return node;
  if (node.tag === "form" && node.attrs.id === PICK_ITEMS_FORM_ID) {
    const children = node.children
      .filter(
        (child) =>
          !(
            isElement(child) &&
            child.tag === "input" &&
            child.attrs.type === "hidden" &&
            child.attrs.name === "action" &&
            child.attrs.value === PICK_ITEMS_ACTION
          ),
      )
      .map((child) => {
        if (
          isElement(child) &&
          child.tag === "button" &&
          child.attrs.id === "pick-items-submit"
        ) {
          return {
            ...child,
            attrs: {
              ...child.attrs,
              name: "action",
              value: PICK_ITEMS_ACTION,
            },
          };
        }
        return child;
      });
    return { ...node, children };
  }
  return node;
}

function renderSkipNavigation(
  destination: "selection" | "results",
  bindToPickForm: boolean,
  pickedCount: number,
  totalCount: number,
): ViewNode {
  if (destination === "selection") {
    const summary =
      pickedCount === 0
        ? "No results currently checked."
        : `${countLabel(pickedCount, "result", "results")} currently checked.`;
    const button = el(
      "button",
      {
        type: "submit",
        id: SKIP_TO_SELECTION_BUTTON_ID,
        name: "action",
        value: SKIP_TO_SELECTION_ACTION,
        ...(bindToPickForm
          ? { form: PICK_ITEMS_FORM_ID, formnovalidate: true }
          : {}),
      },
      "Skip to selection actions",
    );
    return el(
      "section",
      { id: SKIP_NAVIGATION_ID, "aria-label": "Result navigation" },
      el(
        "p",
        {},
        `Jump past ${countLabel(totalCount, "result", "results")} to review your selection. ${summary}`,
      ),
      bindToPickForm
        ? button
        : actionForm(
            SKIP_TO_SELECTION_ACTION,
            {},
            el(
              "button",
              { type: "submit", id: SKIP_TO_SELECTION_BUTTON_ID },
              "Skip to selection actions",
            ),
          ),
    );
  }

  const button = el(
    "button",
    {
      type: "submit",
      id: RETURN_TO_RESULTS_BUTTON_ID,
      name: "action",
      value: RETURN_TO_RESULTS_ACTION,
      ...(bindToPickForm
        ? { form: PICK_ITEMS_FORM_ID, formnovalidate: true }
        : {}),
    },
    "Return to full results",
  );
  return el(
    "section",
    { id: SKIP_NAVIGATION_ID, "aria-label": "Result navigation" },
    el(
      "p",
      {},
      `Showing compact selection review for ${countLabel(totalCount, "result", "results")}.`,
    ),
    bindToPickForm
      ? button
      : actionForm(
          RETURN_TO_RESULTS_ACTION,
          {},
          el(
            "button",
            { type: "submit", id: RETURN_TO_RESULTS_BUTTON_ID },
            "Return to full results",
          ),
        ),
  );
}

function renderRemovedSelectionNotice(
  removedIds: readonly string[],
): ViewNode | null {
  if (removedIds.length === 0) return null;
  return el(
    "p",
    {
      id: REMOVED_SELECTION_NOTICE_ID,
      class: "error",
      "aria-label": "Previous selection removed",
    },
    `Previous selection removed after refresh: ${removedIds.join(", ")}.`,
  );
}

function renderCompactSelectionSection(
  picked: readonly ResultRow[],
  removedIds: readonly string[],
  notice?: string,
): ViewNode {
  const skills = picked.filter((row) => row.kind === "skill").length;
  const tools = picked.filter((row) => row.kind === "tool").length;
  const children: ViewNode[] = [el("h2", {}, "Current selection actions")];

  if (notice !== undefined && notice !== "") {
    children.push(el("p", { id: "skip-navigation-notice" }, notice));
  }

  const removedNotice = renderRemovedSelectionNotice(removedIds);
  if (removedNotice !== null) {
    children.push(removedNotice);
  }

  if (picked.length === 0) {
    children.push(
      el("p", {}, "No individual results selected (0 skills, 0 tools)."),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `${countLabel(picked.length, "selected result", "selected results")}: ${countLabel(skills, "skill", "skills")}, ${countLabel(tools, "tool", "tools")}.`,
      ),
      el(
        "ul",
        { id: "compact-selected-results" },
        ...picked.map((row, index) => {
          const checkboxId = `selected-item-${index}`;
          return el(
            "li",
            { "data-selected-id": row.id },
            el("input", {
              id: checkboxId,
              type: "checkbox",
              name: "item",
              value: row.id,
              form: PICK_ITEMS_FORM_ID,
              checked: true,
            }),
            el(
              "label",
              { for: checkboxId },
              `Keep ${row.name} (${row.kind}, ${row.provider ?? "Provider not known"})`,
            ),
          );
        }),
      ),
      el(
        "form",
        { id: PICK_ITEMS_FORM_ID },
        el(
          "button",
          {
            type: "submit",
            id: "pick-items-submit",
            name: "action",
            value: PICK_ITEMS_ACTION,
          },
          "Choose selected",
        ),
      ),
    );
  }

  return el(
    "section",
    {
      id: SELECTION_ACTIONS_SECTION_ID,
      "aria-label": "Current selection actions",
    },
    ...children,
  );
}

function buildAnnouncement(
  state: SkipRepeatedControlsState,
  baseAnnouncement: string | null,
): string | null {
  const search = state.search;
  if (!hasResultControls(search) || !isResultOrOffline(search)) {
    if (
      isResultOrOffline(search) &&
      state.removedSelectionIds.length > 0 &&
      baseAnnouncement !== null
    ) {
      return `${baseAnnouncement} Previous selection removed after refresh: ${state.removedSelectionIds.join(", ")}.`;
    }
    return baseAnnouncement;
  }

  const pickedCount = currentPickedRows(search, state.selectedIds).length;
  const parts: string[] = [];

  if (state.notice !== undefined && state.notice !== "") {
    parts.push(state.notice);
  }

  if (state.mode === "selection") {
    parts.push(
      `Selection review. ${countLabel(pickedCount, "selected result", "selected results")} out of ${countLabel(search.rows.length, "result", "results")}.`,
    );
  } else {
    parts.push(
      `Full search results. ${countLabel(search.rows.length, "result", "results")}, ${countLabel(pickedCount, "selected result", "selected results")}.`,
    );
  }

  if (search.state === "offline") {
    parts.push("Offline.");
  } else if (search.allSourcesFailed === true && search.skipped.length > 0) {
    parts.push("All sources failed.");
  } else if (search.skipped.length > 0) {
    parts.push(
      `Partial results: ${countLabel(search.skipped.length, "skipped source", "skipped sources")}.`,
    );
  }

  if (
    search.state === "results" &&
    search.pendingSources &&
    search.pendingSources.length > 0
  ) {
    parts.push(
      `${countLabel(search.pendingSources.length, "source still searching", "sources still searching")}.`,
    );
  }

  if (state.removedSelectionIds.length > 0) {
    parts.push(
      `Previous selection removed after refresh: ${state.removedSelectionIds.join(", ")}.`,
    );
  }

  return parts.join(" ");
}

/**
 * Create initial state for the skip-repeated-controls search picker composition.
 */
export function createSkipRepeatedControlsState(
  search: SearchState,
  options: CreateSkipRepeatedControlsOptions = {},
): SkipRepeatedControlsState {
  const rawSelected =
    options.selectedIds !== undefined
      ? options.selectedIds
      : isResultOrOffline(search) && search.selectedIds !== undefined
        ? search.selectedIds
        : [];
  const selectedIds = uniqueIds(rawSelected);
  const mode: SkipRepeatedControlsMode = hasResultControls(search)
    ? (options.mode ?? "results")
    : "results";
  return {
    search,
    mode,
    selectedIds,
    removedSelectionIds: [],
  };
}

/**
 * Replace the underlying search state (for example after a refresh), keeping
 * only selections that are still pickable and recording any removed IDs.
 * Resets to full results mode when the new search has no result controls.
 */
export function refreshSkipRepeatedControlsSearch(
  state: SkipRepeatedControlsState,
  nextSearch: SearchState,
): SkipRepeatedControlsState {
  if (!isResultOrOffline(nextSearch)) {
    return {
      search: nextSearch,
      mode: "results",
      selectedIds: [],
      removedSelectionIds: [],
    };
  }

  const pickableIds = new Set(pickableRows(nextSearch.rows).map((r) => r.id));
  const kept: string[] = [];
  const removed: string[] = [];
  for (const id of state.selectedIds) {
    if (pickableIds.has(id)) {
      kept.push(id);
    } else {
      removed.push(id);
    }
  }

  return {
    search: { ...nextSearch, selectedIds: kept },
    mode: hasResultControls(nextSearch) ? state.mode : "results",
    selectedIds: kept,
    removedSelectionIds: removed,
    ...(removed.length > 0
      ? {
          notice: `Previous selection removed after refresh (${countLabel(removed.length, "item", "items")}).`,
        }
      : {}),
  };
}

/**
 * Compose the existing `searchView` with a labelled keyboard shortcut past
 * repeated result controls to a compact selection review, and a return action
 * that restores the full results list.
 *
 * Navigation is omitted completely when there are no result controls.
 * Native controls, normal tab order and live announcements are preserved.
 */
export function skipRepeatedControlsView(
  state: SkipRepeatedControlsState,
): PickerView {
  const effectiveSearch = withSelectedIds(state.search, state.selectedIds);
  const baseView = searchView(effectiveSearch);

  if (
    !hasResultControls(effectiveSearch) ||
    !isResultOrOffline(effectiveSearch)
  ) {
    const removedNotice = isResultOrOffline(effectiveSearch)
      ? renderRemovedSelectionNotice(state.removedSelectionIds)
      : null;
    if (removedNotice === null) {
      return baseView;
    }
    return {
      title: baseView.title,
      body: [...baseView.body, removedNotice],
      announcement: buildAnnouncement(state, baseView.announcement),
    };
  }

  const picked = currentPickedRows(effectiveSearch, state.selectedIds);
  const hasPickable = pickableRows(effectiveSearch.rows).length > 0;

  if (state.mode === "selection") {
    const prefix: ViewNode[] = [];
    const suffix: ViewNode[] = [];
    let pastResults = false;

    for (const node of baseView.body) {
      if (isElement(node)) {
        const id = node.attrs.id;
        if (id === "search-results") {
          pastResults = true;
          continue;
        }
        if (id === "selection-summary" || id === PICK_ITEMS_FORM_ID) {
          pastResults = true;
          continue;
        }
      }
      if (pastResults) {
        suffix.push(node);
      } else {
        prefix.push(node);
      }
    }

    const bindToPickForm = picked.length > 0;
    const nav = renderSkipNavigation(
      "results",
      bindToPickForm,
      picked.length,
      effectiveSearch.rows.length,
    );
    const compact = renderCompactSelectionSection(
      picked,
      state.removedSelectionIds,
      state.notice,
    );

    return {
      title: baseView.title,
      body: [...prefix, nav, compact, ...suffix],
      announcement: buildAnnouncement(state, baseView.announcement),
    };
  }

  // Full results mode: insert skip navigation before #search-results and wrap
  // the selection summary + pick form inside #selection-actions-section.
  const body: ViewNode[] = [];
  const selectionNodes: ViewNode[] = [];
  const trailingNodes: ViewNode[] = [];

  for (const node of baseView.body) {
    if (isElement(node) && node.attrs.id === "search-results") {
      if (state.notice !== undefined && state.notice !== "") {
        body.push(el("p", { id: "skip-navigation-notice" }, state.notice));
      }
      body.push(
        renderSkipNavigation(
          "selection",
          hasPickable,
          picked.length,
          effectiveSearch.rows.length,
        ),
      );
      body.push(el("h2", {}, "Search results"));
      body.push(node);
      continue;
    }
    if (
      isElement(node) &&
      (node.attrs.id === "selection-summary" ||
        node.attrs.id === PICK_ITEMS_FORM_ID)
    ) {
      selectionNodes.push(convertPickFormActionToButton(node));
      continue;
    }
    if (selectionNodes.length > 0) {
      trailingNodes.push(node);
    } else {
      body.push(node);
    }
  }

  const removedNotice = renderRemovedSelectionNotice(state.removedSelectionIds);
  if (selectionNodes.length > 0 || removedNotice !== null) {
    body.push(
      el(
        "section",
        {
          id: SELECTION_ACTIONS_SECTION_ID,
          "aria-label": "Current selection actions",
        },
        ...(removedNotice !== null ? [removedNotice] : []),
        ...selectionNodes,
      ),
    );
  }
  body.push(...trailingNodes);

  return {
    title: baseView.title,
    body,
    announcement: buildAnnouncement(state, baseView.announcement),
  };
}

function readOptionalItemIds(
  values: ActionValues,
  rows: readonly ResultRow[],
): { ok: true; ids: string[] } | { ok: false; message: string } {
  const raw = Object.hasOwn(values, "item") ? values.item : undefined;
  if (!raw || raw.length === 0) {
    return { ok: true, ids: [] };
  }
  return readPicks(values, rows);
}

/**
 * Apply a navigation (`skip-to-selection-actions`, `return-to-search-results`)
 * or load (`pick-items`) action without starting a search or load on navigation.
 * Refused requests return `{ ok: false, message }` without mutating state.
 */
export function applySkipRepeatedControlsAction(
  state: SkipRepeatedControlsState,
  values: ActionValues,
): SkipRepeatedControlsActionResult {
  const search = state.search;
  if (!hasResultControls(search) || !isResultOrOffline(search)) {
    return {
      ok: false,
      message: "Result navigation is only available when results are loaded.",
    };
  }

  const actions = Object.hasOwn(values, "action") ? values.action : undefined;
  if (!actions || actions.length !== 1) {
    return { ok: false, message: "Provide exactly one valid action." };
  }

  const action = actions[0];
  if (action === PICK_ITEMS_ACTION) {
    const picks = readPicks(values, search.rows);
    if (!picks.ok) {
      return picks;
    }
    const nextState: SkipRepeatedControlsState = {
      search: { ...search, selectedIds: picks.ids },
      mode: state.mode,
      selectedIds: picks.ids,
      removedSelectionIds: state.removedSelectionIds,
    };
    return {
      ok: true,
      kind: "pick",
      ids: picks.ids,
      state: nextState,
      announcement: `Submitting ${countLabel(picks.ids.length, "selected result", "selected results")} to load.`,
    };
  }

  if (
    action !== SKIP_TO_SELECTION_ACTION &&
    action !== RETURN_TO_RESULTS_ACTION
  ) {
    return { ok: false, message: `Unsupported action: ${action}.` };
  }

  const allowedRows =
    state.mode === "selection"
      ? currentPickedRows(search, state.selectedIds)
      : search.rows;
  const picks = readOptionalItemIds(values, allowedRows);
  if (!picks.ok) {
    return picks;
  }

  // Keep any selected IDs that are still in the search but not rendered here
  // (for example, in a different state) only when explicitly present.
  const keptIds = uniqueIds(picks.ids);
  const destination: SkipRepeatedControlsMode =
    action === SKIP_TO_SELECTION_ACTION ? "selection" : "results";
  const nextState: SkipRepeatedControlsState = {
    search: { ...search, selectedIds: keptIds },
    mode: destination,
    selectedIds: keptIds,
    removedSelectionIds: state.removedSelectionIds,
    notice:
      destination === "selection"
        ? "Moved to current selection actions."
        : "Returned to full search results.",
  };

  const view = skipRepeatedControlsView(nextState);
  return {
    ok: true,
    kind: "navigate",
    destination,
    state: nextState,
    announcement: view.announcement ?? "",
  };
}
