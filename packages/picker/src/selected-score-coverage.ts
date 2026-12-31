import { el, type ViewNode } from "./picker-view.ts";
import {
  pickerSelectionSourceCoverageView,
  type PreviousSelectedItem,
  type SelectionSourceCoverageInput,
  type SelectionSourceCoverageSummary,
} from "./picker-selection-source-coverage.ts";
import {
  sourceScoreCoverageSection,
  summarizeSourceScoreCoverage,
  type SourceScoreCoverageSummary,
} from "./picker-source-score-coverage.ts";
import type { SearchState } from "./search-view.ts";

export type SelectedScoreCoverageInput = SelectionSourceCoverageInput;

export type SelectedScoreCoverageSummary = {
  selection: SelectionSourceCoverageSummary;
  scores: SourceScoreCoverageSummary | null;
};

export type SelectedScoreCoverageView = {
  summary: SelectedScoreCoverageSummary;
  section: ViewNode;
  announcement: string;
};

function selectedState(
  state: SearchState,
  rows: readonly import("./search-view.ts").ResultRow[],
  selectedIds: readonly string[],
): SearchState {
  if (state.state !== "results" && state.state !== "offline") return state;
  return { ...state, rows, selectedIds };
}

/** Build read-only score coverage for selected result IDs and refreshed selection status. */
export function selectedScoreCoverageView(
  input: SelectedScoreCoverageInput,
): SelectedScoreCoverageView {
  const selectionView = pickerSelectionSourceCoverageView(input);
  const rowsById = new Map(
    selectionView.summary.preservedRows.map((row) => [row.id, row]),
  );
  const selectedRows = selectionView.summary.safeSelectedIds.flatMap((id) => {
    const row = rowsById.get(id);
    return row === undefined ? [] : [row];
  });
  const scoredState = selectedState(
    input.currentState,
    selectedRows,
    selectionView.summary.safeSelectedIds,
  );
  const scores = summarizeSourceScoreCoverage(scoredState);
  const scoreSection = sourceScoreCoverageSection(scoredState, {
    idPrefix: "selected-score-coverage",
  });
  const section = el(
    "section",
    { "aria-label": "Selected score coverage" },
    el("h2", {}, "Selected score coverage"),
    ...(scoreSection === null ? [] : [scoreSection]),
    selectionView.section,
  );
  return {
    summary: { selection: selectionView.summary, scores },
    section,
    announcement: [
      scores === null
        ? "Selected score coverage is unresolved until search results are available."
        : `${scores.displayedResults} selected displayed ${scores.displayedResults === 1 ? "row" : "rows"}: ${scores.scoredResults} with a published score and ${scores.unscoredResults} with no published score.`,
      selectionView.announcement,
    ].join(" "),
  };
}

export type { PreviousSelectedItem };
