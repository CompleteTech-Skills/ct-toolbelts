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

function selectionRows<T extends ResultRow>(
  rows: readonly T[],
  state: SelectionReviewState,
) {
  const selectedSet = new Set(state.selectedIds);
  const matchedRows = rows.filter(
    (row) => row.kind !== "belt" && selectedSet.has(row.id),
  );
  const matchedIdSet = new Set(matchedRows.map((row) => row.id));
  const missingIds = [...selectedSet].filter((id) => !matchedIdSet.has(id));
  const visibleRows = state.mode === "selected" ? matchedRows : rows;
  return { matchedRows, missingIds, visibleRows, selectedSet };
}

type LabeledRow = ResultRow & { label: string };

function duplicates(values: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated;
}

function labelResults(rows: readonly ResultRow[]): LabeledRow[] {
  const names = duplicates(rows.map((row) => row.name));
  const providers = rows.map((row) => row.provider ?? "Provider not known");
  const pairs = rows.map((row, index) =>
    JSON.stringify([row.name, providers[index]]),
  );
  const repeatedPairs = duplicates(pairs);
  const labels = rows.map((row, index) => {
    let label = row.name;
    if (names.has(row.name)) {
      const id = repeatedPairs.has(pairs[index]) ? `, ${row.id}` : "";
      label += ` (${providers[index]}${id})`;
    }
    return label.replace(/\s+/g, " ").trim();
  });

  // Compare canonical spellings without rewriting the displayed text or IDs.
  const keys = labels.map((label) => label.normalize("NFC"));
  const repeated = duplicates(keys);
  function numbered(label: string, index: number): string {
    return `${label} (result ${index + 1})`;
  }
  // Reserve every numbered form so a literal result name cannot match a fallback.
  const reserved = new Set(keys.map(numbered));
  return rows.map((row, index) => {
    const label = labels[index];
    const key = keys[index];
    return {
      ...row,
      label:
        repeated.has(key) || reserved.has(key) ? numbered(label, index) : label,
    };
  });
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
  row: LabeledRow,
  index: number,
  selectedSet: ReadonlySet<string>,
): ViewNode {
  const children: ViewNode[] = [
    el("h3", { id: `result-name-${index}` }, row.label),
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
          row.label,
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
        el("label", { for: checkboxId }, `Select ${row.label}`),
      ),
    );
  }

  return el("li", { id: `result-${index}` }, ...children);
}

function renderSelectionSummary(matchedRows: readonly LabeledRow[]): ViewNode {
  const skills = matchedRows.filter((row) => row.kind === "skill").length;
  const tools = matchedRows.filter((row) => row.kind === "tool").length;
  const children: ViewNode[] = [
    el("h2", {}, "Selection when this view opened"),
  ];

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
            row.label,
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
  visibleCount: number,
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
        `Showing ${visibleCount} of ${countLabel(totalRows, "result", "results")}. Uncheck any row and return to all results to keep your edits.`,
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
      "Move straight to your checked rows without stepping through the full list.",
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
      "Review selected results",
    ),
  );
}

function selectionIssues(
  search: Extract<SearchState, { state: "results" | "offline" }>,
  missingSelectedIds: readonly string[],
) {
  const unresolved = new Set(
    search.state === "results" ? search.unresolvedSelectionIds : [],
  );
  // A pending source may still return any of the missing selections.
  const pending =
    search.state === "results" && (search.pendingSources?.length ?? 0) > 0;
  const missing = pending
    ? []
    : missingSelectedIds.filter((id) => !unresolved.has(id));
  return { unresolved: [...unresolved], missing };
}

function renderSelectionWarnings(
  search: Extract<SearchState, { state: "results" | "offline" }>,
  missingSelectedIds: readonly string[],
): ViewNode[] {
  const nodes: ViewNode[] = [];
  const { unresolved, missing } = selectionIssues(search, missingSelectedIds);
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
  if (missing.length > 0) {
    const label =
      search.skipped.length > 0
        ? "Selections could not be checked"
        : "Missing selected results";
    const message =
      search.skipped.length > 0
        ? `${countLabel(missing.length, "selected item", "selected items")} could not be checked because these sources were skipped: ${search.skipped.map((entry) => entry.source).join(", ")}. (${missing.join(", ")})`
        : `${countLabel(missing.length, "selected item", "selected items")} not in the current results: ${missing.join(", ")}.`;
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
    parts.push(`Reviewing ${countLabel(visibleCount, "result", "results")}.`);
  } else {
    parts.push(`Showing all ${countLabel(visibleCount, "result", "results")}.`);
  }
  parts.push(
    `When this view opened, ${countLabel(checkedCount, "result", "results")} ${checkedCount === 1 ? "was" : "were"} checked.`,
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
  const { unresolved, missing } = selectionIssues(search, missingSelectedIds);
  if (unresolved.length > 0) {
    parts.push(
      `${countLabel(unresolved.length, "selected item", "selected items")} no longer available.`,
    );
  }
  if (missing.length > 0) {
    if (search.skipped.length > 0) {
      parts.push(
        `${countLabel(missing.length, "selected item", "selected items")} could not be checked because sources were skipped: ${search.skipped.map((entry) => entry.source).join(", ")}.`,
      );
    } else {
      parts.push(
        `${countLabel(missing.length, "selected item", "selected items")} not in the current results.`,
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

  const allRows = labelResults(search.rows);
  const {
    matchedRows,
    missingIds: missingSelectedIds,
    visibleRows,
    selectedSet,
  } = selectionRows(allRows, state);
  const hasPickable = visibleRows.some((row) => row.kind !== "belt");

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
    body.push(renderBeltNotice(search.beltNotice, visibleRows));
  }

  if (state.notice !== undefined && state.notice !== "") {
    body.push(el("p", { id: "selection-review-notice" }, state.notice));
  }

  const reviewControls = renderReviewControls(
    state.mode,
    visibleRows.length,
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
      el("h2", {}, "Search results"),
      el(
        "ol",
        { id: "search-results" },
        ...visibleRows.map((row, index) => renderRow(row, index, selectedSet)),
      ),
    );
  }

  body.push(renderSelectionSummary(matchedRows));

  if (reviewControls !== null) {
    const controls: ViewNode[] = [];
    if (hasPickable) {
      controls.push(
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
      );
    }
    body.push(el("form", { id: PICK_ITEMS_FORM_ID }, ...controls));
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

  const { visibleRows, missingIds } = selectionRows(search.rows, state);
  const action = actions[0];
  if (action === PICK_ITEMS_ACTION) {
    const picks = readPicks(values, search.rows);
    if (!picks.ok) {
      return picks;
    }
    // Validate against the full search first to retain belt and duplicate errors.
    if (state.mode === "selected") {
      const visibleIds = new Set(visibleRows.map((row) => row.id));
      for (const id of picks.ids) {
        if (!visibleIds.has(id)) {
          return { ok: false, message: `Unknown item: ${id}.` };
        }
      }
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

  if (action !== REVIEW_SELECTED_ACTION && action !== SHOW_ALL_RESULTS_ACTION) {
    return { ok: false, message: `Unsupported action: ${action}.` };
  }

  const picks = readOptionalSelection(values, visibleRows);
  if (!picks.ok) {
    return picks;
  }

  // A selection without a rendered checkbox cannot have been unchecked.
  const selectedIds = [...picks.ids, ...missingIds];
  const checkedCount = picks.ids.length;
  const review = action === REVIEW_SELECTED_ACTION && checkedCount > 0;
  const nextState: SelectionReviewState = {
    search: { ...search, selectedIds },
    mode: review ? "selected" : "all",
    selectedIds,
    notice: review
      ? undefined
      : action === SHOW_ALL_RESULTS_ACTION
        ? "Returned to all results."
        : "No checkboxes were selected on submission.",
  };
  return {
    ok: true,
    kind: "review",
    state: nextState,
    announcement: buildAnnouncement(
      nextState,
      review ? checkedCount : search.rows.length,
      checkedCount,
      missingIds,
    ),
  };
}
