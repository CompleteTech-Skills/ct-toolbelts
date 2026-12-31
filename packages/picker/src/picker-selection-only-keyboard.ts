import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  readPicks,
  searchView,
  type ResultRow,
  type SearchState,
} from "./search-view.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import type { SourceScore } from "../../connectors/src/connector-contract.ts";

export type SelectionReviewMode = "all" | "selected";

export type SelectionReviewState = {
  readonly search: SearchState;
  readonly mode: SelectionReviewMode;
  readonly selectedIds: readonly string[];
  readonly notice?: string;
};

export type SelectionReviewActionResult =
  | {
      readonly ok: true;
      readonly kind: "review";
      readonly state: SelectionReviewState;
      readonly announcement: string;
    }
  | {
      readonly ok: true;
      readonly kind: "pick";
      readonly ids: string[];
      readonly state: SelectionReviewState;
      readonly announcement: string;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

export const REVIEW_SELECTED_ACTION = "review-selected";
export const SHOW_ALL_RESULTS_ACTION = "show-all-results";
export const PICK_ITEMS_ACTION = "pick-items";
export const PICK_ITEMS_FORM_ID = "pick-items-form";

const TITLE = "Search skills, tools and belts";

const SKIPPED_REASON_LABELS: Record<SkippedSource["reason"], string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function retryTimeLabel(entry: SkippedSource): string {
  if (entry.reason !== "limit-reached" || entry.retryAt === undefined) {
    return "";
  }
  const date = new Date(entry.retryAt);
  if (!Number.isFinite(entry.retryAt) || !Number.isFinite(date.getTime())) {
    return "";
  }
  return ` (retry at ${date.toISOString()})`;
}

function uniqueSelectedIds(ids: readonly string[]): string[] {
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

function pickableRows(rows: readonly ResultRow[]): readonly ResultRow[] {
  return rows.filter((row) => row.kind !== "belt");
}

function partitionSelectedIds(
  rows: readonly ResultRow[],
  selectedIds: readonly string[],
): {
  readonly matchedRows: ResultRow[];
  readonly matchedIds: string[];
  readonly missingIds: string[];
} {
  const selectedSet = new Set(selectedIds);
  const matchedRows = rows.filter(
    (row) => row.kind !== "belt" && selectedSet.has(row.id),
  );
  const matchedIdSet = new Set(matchedRows.map((row) => row.id));
  const rowIdSet = new Set(rows.map((row) => row.id));
  const matchedIds = matchedRows.map((row) => row.id);
  const missingIds = uniqueSelectedIds(selectedIds).filter(
    (id) => !rowIdSet.has(id) || !matchedIdSet.has(id),
  );
  return { matchedRows, matchedIds, missingIds };
}

function rowLabelQualifier(row: ResultRow, rows: readonly ResultRow[]): string {
  const sameName = rows.filter((candidate) => candidate.name === row.name);
  if (sameName.length <= 1) {
    return "";
  }
  const provider = row.provider ?? "Provider not known";
  const sameNameAndProvider = sameName.filter(
    (candidate) => (candidate.provider ?? "Provider not known") === provider,
  );
  if (sameNameAndProvider.length <= 1) {
    return ` (${provider})`;
  }
  return ` (${provider}, ${row.id})`;
}

function searchForm(text: string): ViewNode {
  return actionForm(
    "search",
    {},
    el("label", { for: "search-text" }, "Search"),
    el("input", {
      id: "search-text",
      type: "search",
      name: "text",
      value: text,
      maxlength: "200",
    }),
    el("button", { type: "submit" }, "Search"),
  );
}

function renderSkipped(skipped: readonly SkippedSource[]): ViewNode {
  return el(
    "section",
    { "aria-label": "Skipped sources" },
    el("h3", {}, "Skipped sources"),
    el(
      "ul",
      {},
      ...skipped.map((entry, index) =>
        el(
          "li",
          { id: `skipped-${index}` },
          `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}${retryTimeLabel(entry)}`,
        ),
      ),
    ),
  );
}

function renderScore(score: SourceScore & { source: string }): string {
  const base = `${score.source}: ${score.label} ${score.value}`;
  return score.max === undefined ? base : `${base} / ${score.max}`;
}

function renderBeltNotice(
  notice: string,
  rows: readonly ResultRow[],
): ViewNode {
  return el(
    "p",
    { id: "belt-search-notice" },
    notice,
    rows.some((row) => row.kind !== "belt")
      ? " Choose from the available individual skills and tools below."
      : "",
  );
}

function renderRow(
  row: ResultRow,
  index: number,
  allRows: readonly ResultRow[],
  selectedSet: ReadonlySet<string>,
): ViewNode {
  const qualifier = rowLabelQualifier(row, allRows);
  const children: ViewNode[] = [
    el("h3", { id: `result-name-${index}` }, `${row.name}${qualifier}`),
  ];

  if (row.description !== undefined && row.description !== "") {
    children.push(
      el("p", { id: `result-description-${index}` }, row.description),
    );
  }

  children.push(
    el(
      "dl",
      {},
      el("dt", {}, "Kind"),
      el("dd", {}, row.kind),
      el("dt", {}, "Provider"),
      el("dd", {}, row.provider ?? "Provider not known"),
      el("dt", {}, "Sources"),
      el("dd", {}, row.sources.length > 0 ? row.sources.join(", ") : "None"),
      el("dt", {}, "Trust"),
      el("dd", {}, row.trust),
    ),
  );

  if (row.scores.length > 0) {
    children.push(
      el(
        "ul",
        { id: `result-scores-${index}`, "aria-label": "Scores" },
        ...row.scores.map((score) => el("li", {}, renderScore(score))),
      ),
    );
  }

  if (row.kind === "belt") {
    if (row.beltMatch !== undefined && !row.beltMatch.covers) {
      children.push(
        el(
          "p",
          { id: `result-missing-needs-${index}` },
          "Does not cover: ",
          row.beltMatch.missing.join(", "),
        ),
      );
    }
    children.push(
      actionForm(
        "view-belt",
        { belt: row.id },
        el(
          "button",
          { type: "submit", id: `view-belt-${index}` },
          "View belt: ",
          row.name,
        ),
      ),
    );
  } else {
    const checkboxId = `result-item-${index}`;
    children.push(
      el(
        "div",
        {},
        el("input", {
          id: checkboxId,
          type: "checkbox",
          name: "item",
          value: row.id,
          form: PICK_ITEMS_FORM_ID,
          ...(selectedSet.has(row.id) ? { checked: true } : {}),
        }),
        el("label", { for: checkboxId }, `Select ${row.name}${qualifier}`),
      ),
    );
  }

  return el("li", { id: `result-${index}` }, ...children);
}

function renderSelectionSummary(
  matchedRows: readonly ResultRow[],
  allRows: readonly ResultRow[],
  mode: SelectionReviewMode,
): ViewNode {
  const skills = matchedRows.filter((row) => row.kind === "skill").length;
  const tools = matchedRows.filter((row) => row.kind === "tool").length;
  const heading =
    mode === "selected" ? "Selected results review" : "Selected results";
  const children: ViewNode[] = [el("h2", {}, heading)];

  if (matchedRows.length === 0) {
    children.push(
      el("p", {}, "No individual results selected (0 skills, 0 tools)."),
    );
  } else {
    children.push(
      el(
        "p",
        {},
        `${countLabel(matchedRows.length, "selected result", "selected results")}: ${countLabel(skills, "skill", "skills")}, ${countLabel(tools, "tool", "tools")}.`,
      ),
      el(
        "ul",
        { id: "selected-results-list" },
        ...matchedRows.map((row) =>
          el(
            "li",
            { "data-selected-id": row.id },
            `${row.name}${rowLabelQualifier(row, allRows)}`,
            ` (${row.kind}, `,
            row.provider ?? "Provider not known",
            ")",
          ),
        ),
      ),
    );
  }

  return el("section", { id: "selection-summary" }, ...children);
}

function renderReviewControls(
  mode: SelectionReviewMode,
  matchedCount: number,
  totalRows: number,
  hasPickable: boolean,
): ViewNode | null {
  if (!hasPickable && mode === "all") {
    return null;
  }

  if (mode === "selected") {
    return el(
      "section",
      { id: "selection-review-controls", "aria-label": "Selection review" },
      el("h2", {}, "Selection review"),
      el(
        "p",
        {},
        `Showing ${countLabel(matchedCount, "checked result", "checked results")} out of ${countLabel(totalRows, "current result", "current results")}. Uncheck any row and return to all results to keep your edits.`,
      ),
      el(
        "button",
        {
          type: "submit",
          id: "show-all-results-submit",
          name: "action",
          value: SHOW_ALL_RESULTS_ACTION,
          form: PICK_ITEMS_FORM_ID,
          formnovalidate: true,
        },
        "Return to all results",
      ),
    );
  }

  return el(
    "section",
    { id: "selection-review-controls", "aria-label": "Selection review" },
    el("h2", {}, "Selection review"),
    el(
      "p",
      {},
      `${countLabel(matchedCount, "result", "results")} currently checked. Move straight to your checked rows without stepping through the full list.`,
    ),
    el(
      "button",
      {
        type: "submit",
        id: "review-selected-submit",
        name: "action",
        value: REVIEW_SELECTED_ACTION,
        form: PICK_ITEMS_FORM_ID,
        formnovalidate: true,
      },
      `Review selected results (${matchedCount})`,
    ),
  );
}

function renderSelectionWarnings(
  search: Extract<SearchState, { state: "results" | "offline" }>,
  missingSelectedIds: readonly string[],
): ViewNode[] {
  const nodes: ViewNode[] = [];
  const unresolved =
    search.state === "results" && search.unresolvedSelectionIds
      ? uniqueSelectedIds(search.unresolvedSelectionIds)
      : [];
  if (unresolved.length > 0) {
    nodes.push(
      el(
        "p",
        { class: "error", "aria-label": "Unresolved selections" },
        "Selected items no longer available: ",
        unresolved.join(", "),
      ),
    );
  }
  const missingNotInUnresolved = missingSelectedIds.filter(
    (id) => !unresolved.includes(id),
  );
  if (missingNotInUnresolved.length > 0) {
    const label =
      search.skipped.length > 0
        ? "Selections could not be checked"
        : "Missing selected results";
    const message =
      search.skipped.length > 0
        ? `${countLabel(missingNotInUnresolved.length, "selected item", "selected items")} could not be checked because these sources were skipped: ${search.skipped.map((entry) => entry.source).join(", ")}. (${missingNotInUnresolved.join(", ")})`
        : `${countLabel(missingNotInUnresolved.length, "selected item", "selected items")} not in the current results: ${missingNotInUnresolved.join(", ")}.`;
    nodes.push(el("p", { class: "error", "aria-label": label }, message));
  }
  return nodes;
}

function buildAnnouncement(
  state: SelectionReviewState,
  visibleCount: number,
  checkedCount: number,
  missingSelectedIds: readonly string[],
): string {
  const search = state.search;
  if (!isResultOrOffline(search)) {
    return searchView(search).announcement ?? "";
  }
  const parts: string[] = [];
  if (state.notice !== undefined && state.notice !== "") {
    parts.push(state.notice);
  }
  if (search.state === "offline") {
    parts.push("Offline.");
  } else if (search.allSourcesFailed === true && search.skipped.length > 0) {
    parts.push("All sources failed.");
  }
  if (state.mode === "selected") {
    parts.push(
      `Reviewing ${countLabel(visibleCount, "selected result", "selected results")}.`,
    );
  } else {
    parts.push(`Showing all ${countLabel(visibleCount, "result", "results")}.`);
  }
  parts.push(
    `${countLabel(checkedCount, "selected result", "selected results")} ${checkedCount === 1 ? "remains" : "remain"} checked.`,
  );
  parts.push(
    `${countLabel(search.skipped.length, "skipped source", "skipped sources")}.`,
  );
  if (
    search.state === "results" &&
    search.pendingSources &&
    search.pendingSources.length > 0
  ) {
    parts.push(
      `${countLabel(search.pendingSources.length, "source still searching", "sources still searching")}.`,
    );
  }
  const unresolved =
    search.state === "results" && search.unresolvedSelectionIds
      ? uniqueSelectedIds(search.unresolvedSelectionIds)
      : [];
  if (unresolved.length > 0) {
    parts.push(
      `${countLabel(unresolved.length, "selected item", "selected items")} no longer available.`,
    );
  }
  const missingNotInUnresolved = missingSelectedIds.filter(
    (id) => !unresolved.includes(id),
  );
  if (missingNotInUnresolved.length > 0) {
    if (search.skipped.length > 0) {
      parts.push(
        `${countLabel(missingNotInUnresolved.length, "selected item", "selected items")} could not be checked because sources were skipped: ${search.skipped.map((entry) => entry.source).join(", ")}.`,
      );
    } else {
      parts.push(
        `${countLabel(missingNotInUnresolved.length, "selected item", "selected items")} not in the current results.`,
      );
    }
  }
  return parts.join(" ");
}

/**
 * Create an initial keyboard selection-review state from a SearchState.
 * Preserves any selectedIds already attached to the search state.
 */
export function createSelectionReviewState(
  search: SearchState,
  mode: SelectionReviewMode = "all",
  selectedIds?: readonly string[],
): SelectionReviewState {
  const initialIds =
    selectedIds !== undefined
      ? selectedIds
      : isResultOrOffline(search) && search.selectedIds !== undefined
        ? search.selectedIds
        : [];
  return {
    search,
    mode,
    selectedIds: uniqueSelectedIds(initialIds),
  };
}

/**
 * Companion to `searchView` that lets keyboard users jump directly to a
 * view of their checked rows and return to all current rows with edits kept.
 * Uses native form controls sharing `pick-items-form` and distinct submit
 * button action values to separate review actions from loading selections.
 */
export function selectionOnlyKeyboardView(
  state: SelectionReviewState,
): PickerView {
  const search = state.search;
  if (!isResultOrOffline(search)) {
    return searchView(search);
  }

  const allRows = search.rows;
  const { matchedRows, missingIds: missingSelectedIds } = partitionSelectedIds(
    allRows,
    state.selectedIds,
  );
  const selectedSet = new Set(state.selectedIds);
  const visibleRows = state.mode === "selected" ? matchedRows : allRows;
  const hasPickable = pickableRows(allRows).length > 0;
  const showPickForm =
    state.mode === "selected"
      ? matchedRows.length > 0 || hasPickable
      : hasPickable;

  const body: ViewNode[] = [searchForm(search.text)];

  if (search.state === "offline") {
    body.push(
      el("h2", {}, "Offline"),
      el("p", { class: "error" }, "You are offline. Showing saved results."),
    );
    if (search.skipped.length > 0) {
      body.push(renderSkipped(search.skipped));
    }
  } else {
    const allFailed =
      search.allSourcesFailed === true && search.skipped.length > 0;
    if (search.pendingSources && search.pendingSources.length > 0) {
      body.push(
        el(
          "section",
          { "aria-label": "Sources still searching" },
          el("h2", {}, "Still searching"),
          el("p", {}, search.pendingSources.join(", ")),
        ),
      );
    }
    if (allFailed) {
      body.push(
        el("h2", {}, "All sources failed"),
        el(
          "p",
          { class: "error" },
          allRows.length > 0
            ? "Every attempted source failed. Showing available local results."
            : "Every attempted source failed. No sources responded.",
        ),
        renderSkipped(search.skipped),
      );
    } else if (search.skipped.length > 0) {
      body.push(el("h2", {}, "Partial results"), renderSkipped(search.skipped));
    }
  }

  if (search.beltNotice !== undefined) {
    body.push(renderBeltNotice(search.beltNotice, allRows));
  }

  if (state.notice !== undefined && state.notice !== "") {
    body.push(el("p", { id: "selection-review-notice" }, state.notice));
  }

  const reviewControls = renderReviewControls(
    state.mode,
    matchedRows.length,
    allRows.length,
    hasPickable,
  );
  if (reviewControls !== null) {
    body.push(reviewControls);
  }

  if (visibleRows.length === 0) {
    if (state.mode === "selected") {
      body.push(el("p", {}, "No selected results are currently checked."));
    } else if (search.state === "offline") {
      body.push(el("p", {}, "No saved results."));
    } else if (!(
      search.allSourcesFailed === true && search.skipped.length > 0
    )) {
      body.push(
        el(
          "p",
          {},
          search.skipped.length > 0
            ? "No results from the sources that responded."
            : "No results",
        ),
      );
    }
  } else {
    body.push(
      el(
        "ol",
        { id: "search-results" },
        ...visibleRows.map((row, index) =>
          renderRow(row, index, allRows, selectedSet),
        ),
      ),
    );
  }

  body.push(renderSelectionSummary(matchedRows, allRows, state.mode));

  if (showPickForm) {
    body.push(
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

  body.push(...renderSelectionWarnings(search, missingSelectedIds));

  return {
    title: TITLE,
    body,
    announcement: buildAnnouncement(
      state,
      visibleRows.length,
      matchedRows.length,
      missingSelectedIds,
    ),
  };
}

function readOptionalSelection(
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
 * Handle review (`review-selected`, `show-all-results`) and load (`pick-items`)
 * form submissions using the existing `readPicks` validation rules.
 * Refused requests return `{ ok: false, message }` without mutating state.
 */
export function applySelectionReviewAction(
  state: SelectionReviewState,
  values: ActionValues,
): SelectionReviewActionResult {
  const search = state.search;
  if (!isResultOrOffline(search)) {
    return {
      ok: false,
      message: "Selection review is only available when results are loaded.",
    };
  }

  const actions = Object.hasOwn(values, "action") ? values.action : undefined;
  if (!actions || actions.length !== 1) {
    return {
      ok: false,
      message: "Provide exactly one valid action.",
    };
  }

  const action = actions[0];
  if (action === PICK_ITEMS_ACTION) {
    const picks = readPicks(values, search.rows);
    if (!picks.ok) {
      return picks;
    }
    const nextState: SelectionReviewState = {
      search: { ...search, selectedIds: picks.ids },
      mode: state.mode,
      selectedIds: picks.ids,
    };
    const announcement = `Submitting ${countLabel(picks.ids.length, "selected result", "selected results")} to load.`;
    return {
      ok: true,
      kind: "pick",
      ids: picks.ids,
      state: nextState,
      announcement,
    };
  }

  if (action === REVIEW_SELECTED_ACTION) {
    const picks = readOptionalSelection(values, search.rows);
    if (!picks.ok) {
      return picks;
    }
    if (picks.ids.length === 0) {
      const nextState: SelectionReviewState = {
        search: { ...search, selectedIds: [] },
        mode: "all",
        selectedIds: [],
        notice: "No selected results remain checked. Showing all results.",
      };
      const { missingIds } = partitionSelectedIds(search.rows, []);
      return {
        ok: true,
        kind: "review",
        state: nextState,
        announcement: buildAnnouncement(
          { ...nextState, notice: undefined },
          search.rows.length,
          0,
          missingIds,
        ),
      };
    }
    const nextState: SelectionReviewState = {
      search: { ...search, selectedIds: picks.ids },
      mode: "selected",
      selectedIds: picks.ids,
    };
    const { matchedRows, missingIds } = partitionSelectedIds(
      search.rows,
      picks.ids,
    );
    return {
      ok: true,
      kind: "review",
      state: nextState,
      announcement: buildAnnouncement(
        nextState,
        matchedRows.length,
        matchedRows.length,
        missingIds,
      ),
    };
  }

  if (action === SHOW_ALL_RESULTS_ACTION) {
    const picks = readOptionalSelection(values, search.rows);
    if (!picks.ok) {
      return picks;
    }
    const notice =
      picks.ids.length === 0
        ? "Returned to all results. No selected results remain checked."
        : `Returned to all results. ${countLabel(picks.ids.length, "selected result", "selected results")} ${picks.ids.length === 1 ? "remains" : "remain"} checked.`;
    const nextState: SelectionReviewState = {
      search: { ...search, selectedIds: picks.ids },
      mode: "all",
      selectedIds: picks.ids,
      notice,
    };
    const { matchedRows, missingIds } = partitionSelectedIds(
      search.rows,
      picks.ids,
    );
    return {
      ok: true,
      kind: "review",
      state: nextState,
      announcement: buildAnnouncement(
        { ...nextState, notice: undefined },
        search.rows.length,
        matchedRows.length,
        missingIds,
      ),
    };
  }

  return {
    ok: false,
    message: `Unsupported action: ${action}.`,
  };
}
