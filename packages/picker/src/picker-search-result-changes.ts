import type { SourceScore } from "../../connectors/src/connector-contract.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type ResultScore = SourceScore & { source: string };

export type ComparableSearchState = Extract<
  SearchState,
  { state: "results" | "offline" }
>;

export type SearchSnapshot = {
  readonly state: SearchState;
  readonly page?: number;
  readonly queryKey?: string;
};

export type ResultFieldChange = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly providerChanged: boolean;
  readonly previousScores: readonly ResultScore[];
  readonly currentScores: readonly ResultScore[];
  readonly scoresChanged: boolean;
};

export type SearchResultComparison =
  | {
      readonly status: "omitted";
      readonly reason:
        | "no-previous"
        | "non-comparable-state"
        | "different-query"
        | "different-page"
        | "invalid-page"
        | "ambiguous-ids";
    }
  | {
      readonly status: "compared";
      readonly appeared: readonly ResultRow[];
      readonly absent: readonly ResultRow[];
      readonly changed: readonly ResultFieldChange[];
      readonly orderChanged: boolean;
      readonly returnedFromOffline: boolean;
      readonly nowOffline: boolean;
      readonly currentHasSkippedSources: boolean;
    };

export type SearchResultChangesView = {
  readonly comparison: SearchResultComparison;
  readonly view: PickerView;
};

function isComparableState(state: SearchState): state is ComparableSearchState {
  return state.state === "results" || state.state === "offline";
}

function normalizedPage(page: number | undefined): number | null {
  if (page === undefined) return 1;
  if (!Number.isInteger(page) || page < 1) return null;
  return page;
}

function queryMatches(
  previous: SearchSnapshot,
  previousState: ComparableSearchState,
  current: SearchSnapshot,
  currentState: ComparableSearchState,
): boolean {
  if (previous.queryKey !== undefined || current.queryKey !== undefined) {
    return (
      previous.queryKey !== undefined &&
      current.queryKey !== undefined &&
      previous.queryKey === current.queryKey
    );
  }
  return previousState.text.trim() === currentState.text.trim();
}

function indexRowsById(
  rows: readonly ResultRow[],
): Map<string, ResultRow> | null {
  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    if (byId.has(row.id)) return null;
    byId.set(row.id, row);
  }
  return byId;
}

function cloneScore(score: ResultScore): ResultScore {
  return {
    source: score.source,
    label: score.label,
    value:
      typeof score.value === "number" && score.value === 0 ? 0 : score.value,
    ...(score.max === undefined
      ? {}
      : { max: score.max === 0 ? 0 : score.max }),
  };
}

function scoreSignature(score: ResultScore): string {
  const value =
    typeof score.value === "number" && score.value === 0 ? 0 : score.value;
  const max = score.max === undefined ? null : score.max === 0 ? 0 : score.max;
  return JSON.stringify([score.source, score.label, typeof value, value, max]);
}

function scoresEqual(
  previous: readonly ResultScore[],
  current: readonly ResultScore[],
): boolean {
  if (previous.length !== current.length) return false;
  const left = previous.map(scoreSignature).sort();
  const right = current.map(scoreSignature).sort();
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function formatProvider(provider: string | null): string {
  return provider ?? "Provider not known";
}

function formatScore(score: ResultScore): string {
  const value =
    typeof score.value === "number" && score.value === 0 ? 0 : score.value;
  const base = `${score.source}: ${score.label} ${value}`;
  if (score.max === undefined) return base;
  const max = score.max === 0 ? 0 : score.max;
  return `${base} / ${max}`;
}

function formatScores(scores: readonly ResultScore[]): string {
  if (scores.length === 0) return "none";
  return scores.map(formatScore).join("; ");
}

function rowLabel(row: { name: string; id: string }): string {
  return `${row.name} (id: ${row.id})`;
}

function summarySentence(
  comparison: Extract<SearchResultComparison, { status: "compared" }>,
): string {
  const parts: string[] = [];
  if (comparison.appeared.length > 0) {
    parts.push(`${comparison.appeared.length} appeared`);
  }
  if (comparison.absent.length > 0) {
    parts.push(`${comparison.absent.length} absent from current results`);
  }
  if (comparison.changed.length > 0) {
    parts.push(`${comparison.changed.length} changed provider or scores`);
  }
  if (parts.length === 0) {
    return comparison.orderChanged
      ? "No entries appeared, became absent, or changed provider or scores. Display order changed."
      : "No changes in results since the previous view.";
  }
  return `${parts.join(", ")}.`;
}

function renderChangeSection(
  comparison: Extract<SearchResultComparison, { status: "compared" }>,
): ViewNode {
  const children: ViewNode[] = [el("h2", {}, "Changes since previous results")];

  if (comparison.returnedFromOffline) {
    children.push(
      el(
        "p",
        {},
        "Returned from offline. Comparing with the previously shown offline results.",
      ),
    );
  } else if (comparison.nowOffline) {
    children.push(
      el(
        "p",
        {},
        "Showing saved offline results compared with the previous view.",
      ),
    );
  }

  children.push(el("p", {}, summarySentence(comparison)));

  if (comparison.currentHasSkippedSources) {
    children.push(
      el(
        "p",
        {},
        "Some sources were skipped in this search, so entries absent from the current results may still exist at those sources.",
      ),
    );
  }

  if (comparison.appeared.length > 0) {
    children.push(el("h3", {}, "Appeared"));
    children.push(
      el(
        "ul",
        { id: "changes-appeared" },
        ...comparison.appeared.map((row) => el("li", {}, rowLabel(row))),
      ),
    );
  }

  if (comparison.absent.length > 0) {
    children.push(el("h3", {}, "Absent from current results"));
    children.push(
      el(
        "ul",
        { id: "changes-absent" },
        ...comparison.absent.map((row) => el("li", {}, rowLabel(row))),
      ),
    );
  }

  if (comparison.changed.length > 0) {
    children.push(el("h3", {}, "Changed provider or scores"));
    children.push(
      el(
        "ul",
        { id: "changes-changed" },
        ...comparison.changed.map((change) => {
          const details: string[] = [];
          if (change.providerChanged) {
            details.push(
              `provider: ${formatProvider(change.previousProvider)} to ${formatProvider(change.currentProvider)}`,
            );
          }
          if (change.scoresChanged) {
            details.push(
              `scores: ${formatScores(change.previousScores)} to ${formatScores(change.currentScores)}`,
            );
          }
          return el("li", {}, `${rowLabel(change)} - ${details.join("; ")}`);
        }),
      ),
    );
  }

  return el(
    "section",
    {
      id: "search-result-changes",
      "aria-label": "Changes since previous results",
    },
    ...children,
  );
}

/**
 * Compare two displayed search snapshots for the same query and page using
 * stable row IDs. Disappearances are reported only as absence from the
 * current results.
 */
export function compareSearchResults(
  previous: SearchSnapshot | null | undefined,
  current: SearchSnapshot,
): SearchResultComparison {
  if (previous === null || previous === undefined) {
    return { status: "omitted", reason: "no-previous" };
  }
  if (!isComparableState(previous.state) || !isComparableState(current.state)) {
    return { status: "omitted", reason: "non-comparable-state" };
  }
  if (!queryMatches(previous, previous.state, current, current.state)) {
    return { status: "omitted", reason: "different-query" };
  }

  const prevPage = normalizedPage(previous.page);
  const currPage = normalizedPage(current.page);
  if (prevPage === null || currPage === null) {
    return { status: "omitted", reason: "invalid-page" };
  }
  if (prevPage !== currPage) {
    return { status: "omitted", reason: "different-page" };
  }

  const previousById = indexRowsById(previous.state.rows);
  const currentById = indexRowsById(current.state.rows);
  if (previousById === null || currentById === null) {
    return { status: "omitted", reason: "ambiguous-ids" };
  }

  const appeared: ResultRow[] = [];
  const absent: ResultRow[] = [];
  const changed: ResultFieldChange[] = [];
  const commonPreviousOrder: string[] = [];
  const commonCurrentOrder: string[] = [];

  for (const row of previous.state.rows) {
    if (!currentById.has(row.id)) {
      absent.push(row);
    } else {
      commonPreviousOrder.push(row.id);
    }
  }

  for (const row of current.state.rows) {
    const prev = previousById.get(row.id);
    if (prev === undefined) {
      appeared.push(row);
      continue;
    }
    commonCurrentOrder.push(row.id);
    const providerChanged = prev.provider !== row.provider;
    const scoresChanged = !scoresEqual(prev.scores, row.scores);
    if (providerChanged || scoresChanged) {
      changed.push({
        id: row.id,
        name: row.name,
        kind: row.kind,
        previousProvider: prev.provider,
        currentProvider: row.provider,
        providerChanged,
        previousScores: prev.scores.map(cloneScore),
        currentScores: row.scores.map(cloneScore),
        scoresChanged,
      });
    }
  }

  let orderChanged = false;
  for (let i = 0; i < commonPreviousOrder.length; i += 1) {
    if (commonPreviousOrder[i] !== commonCurrentOrder[i]) {
      orderChanged = true;
      break;
    }
  }

  return {
    status: "compared",
    appeared,
    absent,
    changed,
    orderChanged,
    returnedFromOffline:
      previous.state.state === "offline" && current.state.state === "results",
    nowOffline:
      previous.state.state === "results" && current.state.state === "offline",
    currentHasSkippedSources: current.state.skipped.length > 0,
  };
}

/**
 * Compose the existing searchView with a concise plain-text change summary
 * when refreshing the same query and page. Preserves skipped source
 * explanations and selection fields.
 */
export function searchResultsWithChangesView(
  previous: SearchSnapshot | null | undefined,
  current: SearchSnapshot,
): SearchResultChangesView {
  const baseView = searchView(current.state);
  const comparison = compareSearchResults(previous, current);

  if (comparison.status === "omitted") {
    return { comparison, view: baseView };
  }

  const section = renderChangeSection(comparison);
  const body =
    baseView.body.length > 0
      ? [baseView.body[0]!, section, ...baseView.body.slice(1)]
      : [section];

  const announcementParts: string[] = [];
  if (baseView.announcement !== null) {
    announcementParts.push(baseView.announcement);
  }
  if (comparison.returnedFromOffline) {
    announcementParts.push("Returned from offline.");
  }
  announcementParts.push(summarySentence(comparison));

  return {
    comparison,
    view: {
      title: baseView.title,
      body,
      announcement: announcementParts.join(" "),
    },
  };
}
