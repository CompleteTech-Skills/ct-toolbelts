import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";
import {
  summarizeSourceScoreCoverage,
  sourceScoreCoverageSection,
  type SourceScoreCoverageEntry,
} from "./picker-source-score-coverage.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export type PickerScoreCoverageAfterSourceSplitInput = {
  previousState: SearchState;
  currentState: SearchState;
  source: string;
};

export type PickerScoreCoverageAfterSourceSplitSummary = {
  source: string;
  previous: SourceScoreCoverageEntry | null;
  current: SourceScoreCoverageEntry;
  currentRows: readonly ResultRow[];
  scoredRows: readonly ResultRow[];
  unscoredRows: readonly ResultRow[];
  skippedReasons: readonly SkippedSource["reason"][];
  status: "available" | "unavailable";
};

export type PickerScoreCoverageAfterSourceSplitView = {
  summary: PickerScoreCoverageAfterSourceSplitSummary | null;
  section: ViewNode;
  announcement: string;
};

function completed(
  state: SearchState,
): state is Extract<SearchState, { state: "results" | "offline" }> {
  return state.state === "results" || state.state === "offline";
}

function sourceEntry(
  state: SearchState,
  source: string,
): SourceScoreCoverageEntry | null {
  const summary = summarizeSourceScoreCoverage(state);
  return summary?.sources.find((entry) => entry.source === source) ?? null;
}

function emptyEntry(source: string): SourceScoreCoverageEntry {
  return {
    source,
    listedRows: 0,
    scoredRows: 0,
    unscoredRows: 0,
    unlistedScoredRows: 0,
    listedRowIds: [],
    scoredRowIds: [],
    unscoredRowIds: [],
    unlistedScoredRowIds: [],
    skippedReasons: [],
  };
}

function rowsForIds(state: SearchState, ids: readonly string[]): ResultRow[] {
  if (!completed(state)) return [];
  const byId = new Map(state.rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => {
    const row = byId.get(id);
    return row === undefined ? [] : [row];
  });
}

function scoreText(row: ResultRow, source: string): string {
  const measures = row.scores
    .filter((score) => score.source === source)
    .map((score) =>
      score.max === undefined
        ? `${score.label} ${score.value}`
        : `${score.label} ${score.value} / ${score.max}`,
    );
  return `${row.name} (${row.provider ?? "Provider not known"}): ${measures.join(", ")}`;
}

/** Summarize the selected source from current results; old rows never donate scores. */
export function pickerScoreCoverageAfterSourceSplit(
  input: PickerScoreCoverageAfterSourceSplitInput,
): PickerScoreCoverageAfterSourceSplitView {
  const source = input.source.trim();
  if (!completed(input.currentState) || source === "") {
    return {
      summary: null,
      section: el(
        "section",
        { "aria-label": "Source score coverage after source split" },
        el("h2", {}, "Source score coverage after source split"),
        el(
          "p",
          {},
          "Coverage is unresolved until search results are available.",
        ),
      ),
      announcement:
        "Source score coverage is unresolved until search results are available.",
    };
  }

  const previous = sourceEntry(input.previousState, source);
  const current = sourceEntry(input.currentState, source) ?? emptyEntry(source);
  const currentRows = rowsForIds(input.currentState, current.listedRowIds);
  const scoredRows = rowsForIds(input.currentState, current.scoredRowIds);
  const unscoredRows = rowsForIds(input.currentState, current.unscoredRowIds);
  const skippedReasons = input.currentState.skipped
    .filter((entry) => entry.source === source)
    .map((entry) => entry.reason);
  const status =
    currentRows.length > 0
      ? "available"
      : input.currentState.skipped.some((entry) => entry.source === source)
        ? "unavailable"
        : "available";
  const summary: PickerScoreCoverageAfterSourceSplitSummary = {
    source,
    previous,
    current,
    currentRows,
    scoredRows,
    unscoredRows,
    skippedReasons,
    status,
  };
  const displayed = current;
  const section = el(
    "section",
    { "aria-label": "Source score coverage after source split" },
    el("h2", {}, `Score coverage for ${source}`),
    el(
      "p",
      {},
      `${source}: ${displayed.listedRows} listed, ${displayed.scoredRows} scored, ${displayed.unscoredRows} listed with no published score. These counts are recomputed from current results.`,
    ),
    el(
      "p",
      {},
      scoredRows.length === 0
        ? `No current result shows a published score from ${source}. A previous shared row does not assign its score to a current namesake.`
        : `Scores from ${source} are shown on these current result rows:`,
    ),
    ...(scoredRows.length === 0
      ? []
      : [
          el(
            "ul",
            {},
            ...scoredRows.map((row) => el("li", {}, scoreText(row, source))),
          ),
        ]),
    ...(currentRows.length === 0
      ? []
      : [
          el(
            "p",
            {},
            "Current rows listed by this source: ",
            currentRows
              .map(
                (row) =>
                  `${row.name} (${row.provider ?? "Provider not known"})`,
              )
              .join("; "),
          ),
        ]),
    ...(status === "unavailable"
      ? [el("p", {}, `${source} is unavailable in the current search.`)]
      : []),
    sourceScoreCoverageSection(input.currentState, {
      idPrefix: "split-source-score-coverage",
    }) ?? el("p", {}, "Score coverage is unavailable."),
  );
  return {
    summary,
    section,
    announcement: `${source}: ${displayed.listedRows} listed, ${displayed.scoredRows} scored, ${displayed.unscoredRows} unscored in current results.${status === "unavailable" ? ` Source unavailable (${skippedReasons.join(", ")}).` : ""}`,
  };
}
