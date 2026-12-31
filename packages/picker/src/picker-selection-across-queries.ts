import type { SkippedSource } from "../../core/src/parallel-search.ts";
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

export type EarlierPickStatus =
  "still-visible" | "absent" | "source-skipped" | "pending" | "unavailable";

export type EarlierPickComparison = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly provider: string | null;
  readonly sources: readonly string[];
  readonly status: EarlierPickStatus;
  /** Always false: absence from a search page never confirms deletion. */
  readonly deletionConfirmed: false;
  readonly skippedSources: readonly SkippedSource[];
  readonly visibleRow: ResultRow | null;
};

export type CompareSelectionsAcrossQueriesOptions = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
};

export type QuerySelectionComparison = {
  readonly previousQuery: string | null;
  readonly currentQuery: string | null;
  readonly returnToQuery: string | null;
  readonly queryChanged: boolean;
  readonly currentState: SearchState["state"];
  readonly current: SearchState;
  readonly picks: readonly EarlierPickComparison[];
  readonly stillVisible: readonly EarlierPickComparison[];
  readonly absent: readonly EarlierPickComparison[];
  readonly sourceSkipped: readonly EarlierPickComparison[];
  readonly pending: readonly EarlierPickComparison[];
  readonly unavailable: readonly EarlierPickComparison[];
  /** Search comparisons cannot confirm deletions. */
  readonly confirmedDeletions: readonly [];
  readonly view: PickerView;
};

const SKIPPED_REASON_LABELS: Readonly<Record<SkippedSource["reason"], string>> =
  {
    offline: "Offline",
    "limit-reached": "Rate limit reached",
    "sign-in-needed": "Sign-in needed",
    "bad-response": "Invalid response",
    "not-installed": "Not installed",
    timeout: "Timed out",
    error: "Search failed",
  };

function queryOf(state: SearchState): string | null {
  return state.state === "empty" ? null : state.text;
}

function cloneSkipped(entry: SkippedSource): SkippedSource {
  return {
    source: entry.source,
    reason: entry.reason,
    message: entry.message,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  };
}

function cloneRow(row: ResultRow): ResultRow {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    ...(row.description === undefined ? {} : { description: row.description }),
    provider: row.provider,
    sources: [...row.sources],
    trust: row.trust,
    scores: row.scores.map((score) => ({ ...score })),
  };
}

function resolvePreviousRows(
  previous: SearchState,
  overrideIds: readonly string[] | undefined,
): ResultRow[] {
  if (previous.state !== "results" && previous.state !== "offline") {
    if (overrideIds !== undefined && overrideIds.length > 0) {
      throw new RangeError(
        "Earlier picks cannot be validated without previous search results.",
      );
    }
    return [];
  }

  const rawIds =
    overrideIds !== undefined ? overrideIds : (previous.selectedIds ?? []);
  if (rawIds.length === 0) return [];

  const validated = readPicks({ item: [...rawIds] }, previous.rows);
  if (!validated.ok) {
    throw new RangeError(validated.message);
  }

  const byId = new Map<string, ResultRow>();
  for (const row of previous.rows) {
    byId.set(row.id, row);
  }

  return validated.ids.map((id) => byId.get(id)!);
}

function classifyPick(
  row: ResultRow,
  current: SearchState,
  currentById: ReadonlyMap<string, ResultRow>,
  skippedBySource: ReadonlyMap<string, SkippedSource>,
): EarlierPickComparison {
  const base = {
    id: row.id,
    kind: row.kind,
    name: row.name,
    provider: row.provider,
    sources: [...row.sources],
    deletionConfirmed: false as const,
  };

  if (current.state === "loading") {
    return {
      ...base,
      status: "pending",
      skippedSources: [],
      visibleRow: null,
    };
  }

  if (current.state === "error" || current.state === "empty") {
    return {
      ...base,
      status: "unavailable",
      skippedSources: [],
      visibleRow: null,
    };
  }

  const match = currentById.get(row.id);
  if (match !== undefined && match.kind === row.kind) {
    return {
      ...base,
      status: "still-visible",
      skippedSources: [],
      visibleRow: cloneRow(match),
    };
  }

  const matchingSkipped: SkippedSource[] = [];
  const seenSources = new Set<string>();
  for (const source of row.sources) {
    if (seenSources.has(source)) continue;
    seenSources.add(source);
    const entry = skippedBySource.get(source);
    if (entry !== undefined) {
      matchingSkipped.push(cloneSkipped(entry));
    }
  }

  if (matchingSkipped.length > 0) {
    return {
      ...base,
      status: "source-skipped",
      skippedSources: matchingSkipped,
      visibleRow: null,
    };
  }

  return {
    ...base,
    status: "absent",
    skippedSources: [],
    visibleRow: null,
  };
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatPickIdentity(pick: EarlierPickComparison): string {
  const provider = pick.provider ?? "Provider not known";
  return `${pick.name} (${pick.kind}, id: ${pick.id}, provider: ${provider})`;
}

function renderPickList(
  id: string,
  heading: string,
  picks: readonly EarlierPickComparison[],
  detail: (pick: EarlierPickComparison) => string,
): ViewNode {
  return el(
    "div",
    {},
    el("h3", {}, heading),
    el(
      "ul",
      { id },
      ...picks.map((pick) =>
        el("li", {}, `${formatPickIdentity(pick)} — ${detail(pick)}`),
      ),
    ),
  );
}

function buildComparisonSection(
  comparison: Omit<QuerySelectionComparison, "view">,
): ViewNode | null {
  if (comparison.picks.length === 0) {
    return null;
  }

  const content: ViewNode[] = [
    el(
      "h2",
      {},
      "Earlier picks from ",
      comparison.previousQuery ?? "previous query",
    ),
  ];

  if (comparison.currentState === "loading") {
    content.push(
      el(
        "p",
        {},
        `Waiting for results for "${comparison.currentQuery ?? ""}". Earlier picks are not confirmed absent or deleted.`,
      ),
    );
  } else if (comparison.currentState === "error") {
    content.push(
      el(
        "p",
        {},
        `Replacement query "${comparison.currentQuery ?? ""}" failed. Earlier picks could not be checked and are not confirmed deleted.`,
      ),
    );
  } else if (comparison.currentState === "empty") {
    content.push(
      el(
        "p",
        {},
        "No replacement query is active. Earlier picks are not confirmed deleted.",
      ),
    );
  } else {
    const scopeNote =
      comparison.currentState === "offline"
        ? " Compared against saved offline results."
        : "";
    content.push(
      el(
        "p",
        {},
        `${countLabel(comparison.stillVisible.length, "still visible", "still visible")}, ${countLabel(comparison.absent.length, "absent from this page", "absent from this page")}, ${countLabel(comparison.sourceSkipped.length, "from a skipped source", "from skipped sources")}.${scopeNote} Absent from this page does not mean deleted.`,
      ),
    );
  }

  if (comparison.stillVisible.length > 0) {
    content.push(
      renderPickList(
        "earlier-picks-still-visible",
        "Still visible",
        comparison.stillVisible,
        () => "present in this result set",
      ),
    );
  }

  if (comparison.absent.length > 0) {
    content.push(
      renderPickList(
        "earlier-picks-absent",
        "Absent from this page",
        comparison.absent,
        () => "not shown on this page; deletion is not confirmed",
      ),
    );
  }

  if (comparison.sourceSkipped.length > 0) {
    content.push(
      renderPickList(
        "earlier-picks-source-skipped",
        "Source skipped",
        comparison.sourceSkipped,
        (pick) =>
          `source skipped (${pick.skippedSources
            .map(
              (entry) =>
                `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}`,
            )
            .join(", ")}); deletion is not confirmed`,
      ),
    );
  }

  if (comparison.pending.length > 0) {
    content.push(
      renderPickList(
        "earlier-picks-pending",
        "Waiting for results",
        comparison.pending,
        () => "replacement query is still loading",
      ),
    );
  }

  if (comparison.unavailable.length > 0) {
    content.push(
      renderPickList(
        "earlier-picks-unavailable",
        "Could not check",
        comparison.unavailable,
        () => "replacement query did not return results; not confirmed deleted",
      ),
    );
  }

  content.push(
    el(
      "p",
      {},
      "Earlier picks are shown for reference only and are not added to the current submission.",
    ),
  );

  if (comparison.returnToQuery !== null && comparison.queryChanged) {
    content.push(
      actionForm(
        "search",
        { text: comparison.returnToQuery },
        el(
          "button",
          { type: "submit", id: "return-to-original-query" },
          "Return to query ",
          comparison.returnToQuery,
        ),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Earlier picks comparison" },
    ...content,
  );
}

function buildAnnouncementNote(
  comparison: Omit<QuerySelectionComparison, "view">,
): string | null {
  if (comparison.picks.length === 0) return null;
  if (comparison.currentState === "loading") {
    return `${countLabel(comparison.pending.length, "earlier pick", "earlier picks")} waiting for replacement results.`;
  }
  if (comparison.currentState === "error") {
    return `${countLabel(comparison.unavailable.length, "earlier pick", "earlier picks")} could not be checked after the search error.`;
  }
  if (comparison.currentState === "empty") {
    return `${countLabel(comparison.unavailable.length, "earlier pick", "earlier picks")} not checked because no query is active.`;
  }
  return `Earlier picks: ${comparison.stillVisible.length} still visible, ${comparison.absent.length} absent from this page, ${comparison.sourceSkipped.length} from skipped sources. Absence does not mean deleted.`;
}

/**
 * Compare earlier picks from a previous `SearchState` against a successive
 * `SearchState` without changing source requests, ranking, or current picks.
 */
export function compareSelectionsAcrossQueries(
  options: CompareSelectionsAcrossQueriesOptions,
): QuerySelectionComparison {
  const { previous, current } = options;
  const previousQuery = queryOf(previous);
  const currentQuery = queryOf(current);
  const queryChanged = previousQuery !== currentQuery;
  const previousRows = resolvePreviousRows(
    previous,
    options.previousSelectedIds,
  );

  const currentById = new Map<string, ResultRow>();
  const skippedBySource = new Map<string, SkippedSource>();
  if (current.state === "results" || current.state === "offline") {
    for (const row of current.rows) {
      currentById.set(row.id, row);
    }
    for (const entry of current.skipped) {
      if (!skippedBySource.has(entry.source)) {
        skippedBySource.set(entry.source, entry);
      }
    }
  }

  const picks = previousRows.map((row) =>
    classifyPick(row, current, currentById, skippedBySource),
  );
  const stillVisible = picks.filter((pick) => pick.status === "still-visible");
  const absent = picks.filter((pick) => pick.status === "absent");
  const sourceSkipped = picks.filter(
    (pick) => pick.status === "source-skipped",
  );
  const pending = picks.filter((pick) => pick.status === "pending");
  const unavailable = picks.filter((pick) => pick.status === "unavailable");

  const baseComparison: Omit<QuerySelectionComparison, "view"> = {
    previousQuery,
    currentQuery,
    returnToQuery: previousQuery,
    queryChanged,
    currentState: current.state,
    current,
    picks,
    stillVisible,
    absent,
    sourceSkipped,
    pending,
    unavailable,
    confirmedDeletions: [],
  };

  const baseView = searchView(current);
  const section = buildComparisonSection(baseComparison);
  const note = buildAnnouncementNote(baseComparison);

  const view: PickerView = {
    title: baseView.title,
    body: section === null ? baseView.body : [...baseView.body, section],
    announcement:
      note === null
        ? baseView.announcement
        : baseView.announcement === null
          ? note
          : `${baseView.announcement} ${note}`,
  };

  return {
    ...baseComparison,
    view,
  };
}

/**
 * Validate a submission against only the current `SearchState` rows.
 * Previous picks absent from the current result set are never silently added.
 */
export function readCurrentQueryPicks(
  values: ActionValues,
  current: SearchState,
): { ok: true; ids: string[] } | { ok: false; message: string } {
  if (current.state !== "results" && current.state !== "offline") {
    return {
      ok: false,
      message: "No search results are available to pick from.",
    };
  }
  return readPicks(values, current.rows);
}
