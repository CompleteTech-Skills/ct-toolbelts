import type {
  ResultRow,
  SearchState,
} from "../../../picker/src/search-view.ts";
import { summarizeSearchSourceCoverage } from "../../../picker/src/search-source-coverage.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export type PiSourceCoverageIntent =
  { type: "return-to-result"; rowId: string } | { type: "close" };

export type PiSourceCoverageDetails = {
  render(width: number): string[];
  handleInput(data: string): void;
};

const SKIPPED_REASON_LABELS: Readonly<Record<string, string>> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

function sourceRowId(source: string): string {
  return `source:${source}`;
}

function resultRowId(id: string): string {
  return `result:${id}`;
}

function sourceSummaryView(state: SearchState): ScreenView {
  const summary = summarizeSearchSourceCoverage(state);
  if (summary === null) {
    throw new RangeError("Source coverage requires completed search results");
  }

  const rows: ScreenRow[] = summary.sources.map((source) => ({
    id: sourceRowId(source.source),
    text: source.source,
    detail: `${source.exclusiveResults} unique, ${source.sharedResults} shared`,
    selected: false,
  }));
  if (summary.unattributedResults > 0) {
    rows.push({
      id: "unattributed",
      text: "Local results without source attribution",
      detail: `${summary.unattributedResults} displayed ${summary.unattributedResults === 1 ? "row" : "rows"}`,
      selected: false,
    });
  }
  for (const [index, skipped] of summary.skipped.entries()) {
    rows.push({
      id: `skipped:${index}:${skipped.source}`,
      text: `Skipped: ${skipped.source}`,
      detail: SKIPPED_REASON_LABELS[skipped.reason] ?? skipped.reason,
      selected: false,
    });
  }

  const actions: ScreenAction[] = [
    {
      id: "open-source",
      label: "Show matching results",
      enabled: summary.sources.length > 0,
      confirm: false,
    },
  ];
  return {
    title: "Search result sources",
    query: "",
    notices: [
      `${summary.displayedResults} displayed rows; source counts describe attribution only and do not add up to a unique total.`,
      `${summary.unattributedResults} displayed ${summary.unattributedResults === 1 ? "row has" : "rows have"} no source attribution.`,
      ...(summary.skipped.length === 0
        ? ["No source requests were skipped."]
        : []),
    ],
    rows,
    actions,
  };
}

function sourceResultsView(
  source: string,
  rows: readonly ResultRow[],
): ScreenView {
  return {
    title: `Results from ${source}`,
    query: "",
    notices: ["Choose a displayed result to return to it by identity."],
    rows: rows.map((row) => ({
      id: resultRowId(row.id),
      text: `${row.kind}: ${row.name}`,
      detail: row.id,
      selected: false,
    })),
    actions: [
      {
        id: "return-to-result",
        label: "Return to displayed result",
        enabled: rows.length > 0,
        confirm: false,
      },
      {
        id: "back-to-sources",
        label: "Back to sources",
        enabled: true,
        confirm: false,
      },
    ],
  };
}

/** A read-only Pi detail view over the rows in the completed search snapshot. */
export function createPiSourceCoverageDetails(
  state: SearchState,
  emit: (intent: PiSourceCoverageIntent) => void,
): PiSourceCoverageDetails | null {
  if (state.state !== "results" && state.state !== "offline") return null;
  const snapshot = state;
  let activeSource: string | null = null;
  let activeScreen: ReturnType<typeof createScreen>;

  const summaryView = sourceSummaryView(snapshot);
  function buildSummaryScreen(): ReturnType<typeof createScreen> {
    return createScreen(summaryView, (event) => {
      if (event.type === "close") {
        emit({ type: "close" });
        return;
      }
      if (event.type !== "action" || event.actionId !== "open-source") return;
      const source = summaryView.rows.find((row) => row.id === event.rowId);
      if (source === undefined || !source.id.startsWith("source:")) return;
      activeSource = source.text;
      activeScreen = buildSourceScreen(activeSource);
    });
  }

  function buildSourceScreen(source: string): ReturnType<typeof createScreen> {
    const matchingRows = snapshot.rows.filter((row) =>
      row.sources.includes(source),
    );
    const view = sourceResultsView(source, matchingRows);
    return createScreen(view, (event) => {
      if (event.type === "close") {
        activeSource = null;
        activeScreen = buildSummaryScreen();
        return;
      }
      if (event.type !== "action") return;
      if (event.actionId === "back-to-sources") {
        activeSource = null;
        activeScreen = buildSummaryScreen();
        return;
      }
      if (event.actionId !== "return-to-result") return;
      const row = matchingRows.find(
        (candidate) => resultRowId(candidate.id) === event.rowId,
      );
      if (row !== undefined) emit({ type: "return-to-result", rowId: row.id });
    });
  }

  activeScreen = buildSummaryScreen();
  return {
    render: (width) => activeScreen.render(width),
    handleInput: (data) => activeScreen.handleInput(data),
  };
}

export function resolvePiSourceCoverageEvent(
  event: ScreenEvent,
  rowId: string | null,
): PiSourceCoverageIntent | null {
  if (event.type === "close") return { type: "close" };
  if (event.type !== "action" || event.actionId !== "return-to-result") {
    return null;
  }
  if (rowId === null || !rowId.startsWith("result:")) return null;
  return { type: "return-to-result", rowId: rowId.slice("result:".length) };
}
