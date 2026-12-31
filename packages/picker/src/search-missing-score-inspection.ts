import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { resultMissingMetadataSection } from "./result-missing-metadata.ts";
import { resultScoreComparisonView } from "./result-score-comparability.ts";
import { sourceScoreCoverageSection } from "./picker-source-score-coverage.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

const INSPECT_ACTION = "inspect-missing-score-result";
const RETURN_ACTION = "return-to-score-comparison";

export type MissingScoreInspectionResult =
  | { ok: true; state: SearchState; view: PickerView }
  | { ok: false; message: string };

function completed(
  state: SearchState,
): state is Extract<SearchState, { state: "results" | "offline" }> {
  return state.state === "results" || state.state === "offline";
}

function readOne(values: ActionValues, key: string): string | undefined {
  const entries = values[key];
  return Array.isArray(entries) && entries.length === 1
    ? entries[0]
    : undefined;
}

function selectedRows(
  state: Extract<SearchState, { state: "results" | "offline" }>,
): ResultRow[] {
  const ids = state.selectedIds ?? [];
  if (ids.length !== 2 || new Set(ids).size !== 2) {
    throw new RangeError("Select exactly two different results to compare.");
  }
  const byId = new Map(state.rows.map((row) => [row.id, row]));
  const rows = ids.map((id) => byId.get(id));
  if (rows.some((row) => row === undefined)) {
    throw new RangeError("A selected result is no longer available.");
  }
  return rows as ResultRow[];
}

function recoveryForms(text: string, ids: readonly string[]): ViewNode[] {
  return ids.map((id) =>
    actionForm(
      INSPECT_ACTION,
      { text, result: id },
      ...ids.map((selected) =>
        el("input", { type: "hidden", name: "selected", value: selected }),
      ),
      el("button", { type: "submit" }, `Inspect source details for ${id}`),
    ),
  );
}

/** Build selected-result metadata, per-source score coverage, and comparison. */
export function searchMissingScoreInspectionView(
  state: SearchState,
): PickerView {
  if (!completed(state)) {
    throw new RangeError("Score inspection needs completed search results.");
  }
  const rows = selectedRows(state);
  const selectedState: SearchState = {
    ...state,
    rows,
    selectedIds: [...state.selectedIds!],
  };
  const comparison = resultScoreComparisonView(rows, state.selectedIds ?? []);
  const descriptions = rows.flatMap((row) =>
    row.description === undefined
      ? []
      : [el("h3", {}, `${row.name} description`), el("p", {}, row.description)],
  );
  const body: ViewNode[] = [
    el("h2", {}, "Selected result score inspection"),
    el("p", {}, `Search: ${state.text}`),
    ...(sourceScoreCoverageSection(selectedState, {
      idPrefix: "inspection",
    }) === null
      ? []
      : [
          sourceScoreCoverageSection(selectedState, {
            idPrefix: "inspection",
          })!,
        ]),
    ...descriptions,
    resultMissingMetadataSection(rows, state.skipped),
    ...comparison.body,
    el(
      "section",
      { "aria-label": "Inspect results behind comparison gaps" },
      el("h3", {}, "Inspect a comparison gap"),
      el(
        "p",
        {},
        "Open a result's source explanation to see whether a source skipped the query or listed the result without a score.",
      ),
      ...recoveryForms(state.text, state.selectedIds ?? []),
    ),
  ];
  return {
    title: "Selected result score inspection",
    body,
    announcement: null,
  };
}

/** Validate a comparison-gap return and preserve the active query and checks. */
export function inspectMissingScoreResult(
  state: SearchState,
  values: ActionValues,
): MissingScoreInspectionResult {
  if (!completed(state)) {
    return { ok: false, message: "Search results changed. Search again." };
  }
  const action = readOne(values, "action");
  if (action !== INSPECT_ACTION && action !== RETURN_ACTION) {
    return { ok: false, message: "Unsupported score inspection action." };
  }
  const ids = state.selectedIds ?? [];
  const submittedIds = values.selected;
  if (
    readOne(values, "text") !== state.text ||
    !Array.isArray(submittedIds) ||
    submittedIds.length !== ids.length ||
    submittedIds.some((id, index) => id !== ids[index])
  ) {
    return {
      ok: false,
      message: "Query or checked results changed. Compare again.",
    };
  }
  try {
    selectedRows(state);
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : "Selected results are no longer available.",
    };
  }
  if (action === RETURN_ACTION) {
    return {
      ok: true,
      state: { ...state, selectedIds: [...ids] },
      view: searchMissingScoreInspectionView(state),
    };
  }
  const id = readOne(values, "result");
  if (id === undefined || !ids.includes(id)) {
    return { ok: false, message: "Unknown selected result." };
  }
  const row = state.rows.find((candidate) => candidate.id === id);
  if (row === undefined) {
    return { ok: false, message: "Selected result is no longer available." };
  }

  const returnedState: SearchState = { ...state, selectedIds: [...ids] };
  const body: ViewNode[] = [
    el("h2", {}, "Result source explanation"),
    el("p", {}, `Search: ${state.text}`),
    ...(row.description === undefined ? [] : [el("p", {}, row.description)]),
    resultMissingMetadataSection([row], state.skipped),
    actionForm(
      RETURN_ACTION,
      { text: state.text },
      ...ids.map((selected) =>
        el("input", { type: "hidden", name: "selected", value: selected }),
      ),
      el("button", { type: "submit" }, "Return to score comparison"),
    ),
  ];
  return {
    ok: true,
    state: returnedState,
    view: { title: "Result source explanation", body, announcement: null },
  };
}
