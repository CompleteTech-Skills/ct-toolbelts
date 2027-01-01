import type { SourceScore } from "../../connectors/src/connector-contract.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export type AttributedScore = SourceScore & { source: string };

export type SkippedSourceEntry = {
  readonly source: string;
  readonly reason: SkippedSource["reason"];
};

export type StillUnavailableSourceEntry = {
  readonly source: string;
  readonly previousReason: SkippedSource["reason"];
  readonly currentReason: SkippedSource["reason"];
};

export type RecoveredSourceStatus =
  | "recovered-with-additions"
  | "recovered-without-additions"
  | "recovered-with-uncertain-results"
  | "recovered-empty";

export type RecoveredSourceSummary = {
  readonly source: string;
  readonly previousReason: SkippedSource["reason"];
  readonly status: RecoveredSourceStatus;
  readonly newResultCount: number;
  readonly updatedExistingCount: number;
  readonly addedScoreCount: number;
};

export type RecoveryNewResult = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly description?: string;
  readonly provider: string | null;
  readonly sources: readonly string[];
  readonly trust: string;
  readonly scores: readonly AttributedScore[];
  readonly addedByRecoveredSources: readonly string[];
};

export type RecoveryUnsureResult = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly provider: string | null;
  readonly sources: readonly string[];
  readonly selectedCandidate: boolean;
};

export type RecoveryExistingRowUpdate = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly provider: string | null;
  readonly selected: boolean;
  readonly previousSources: readonly string[];
  readonly currentSources: readonly string[];
  readonly addedSources: readonly string[];
  readonly gainedListing: boolean;
  readonly addedScores: readonly AttributedScore[];
};

export type CompareSourceRecoveryInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly selectedIds?: readonly string[];
};

export type SourceRecoveryComparison =
  | {
      readonly comparable: false;
      readonly reason: "query-changed" | "state-unavailable";
      readonly previousState: SearchState["state"];
      readonly currentState: SearchState["state"];
      readonly selectionChanged: false;
      readonly requestsInitiated: false;
    }
  | {
      readonly comparable: true;
      readonly reason: "ok";
      readonly query: string;
      readonly previousState: "results" | "offline";
      readonly currentState: "results" | "offline";
      readonly selectionChanged: false;
      readonly requestsInitiated: false;
      readonly selectedIds: readonly string[];
      readonly recoveredSources: readonly RecoveredSourceSummary[];
      readonly stillUnavailableSources: readonly StillUnavailableSourceEntry[];
      readonly newlySkippedSources: readonly SkippedSourceEntry[];
      readonly newResults: readonly RecoveryNewResult[];
      readonly unsureResults: readonly RecoveryUnsureResult[];
      readonly updatedExistingRows: readonly RecoveryExistingRowUpdate[];
      readonly selectedItemsWithNewScores: readonly RecoveryExistingRowUpdate[];
    };

export type SourceRecoverySelectionView = {
  readonly summary: SourceRecoveryComparison;
  readonly section: ViewNode | null;
  readonly announcement: string | null;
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

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function uniqueStrings(values: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function indexFirstById(rows: readonly ResultRow[]): Map<string, ResultRow> {
  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    if (!byId.has(row.id)) {
      byId.set(row.id, row);
    }
  }
  return byId;
}

function sameRecoveryCandidate(left: ResultRow, right: ResultRow): boolean {
  if (
    left.kind !== right.kind ||
    left.name !== right.name ||
    left.provider !== right.provider
  ) {
    return false;
  }
  const rightSources = new Set(right.sources);
  return left.sources.some((source) => rightSources.has(source));
}

function matchPreviousRows(
  previousRows: readonly ResultRow[],
  currentRows: readonly ResultRow[],
): { matched: Map<string, ResultRow>; unsureCurrentIds: Set<string> } {
  const previousById = indexFirstById(previousRows);
  const matched = new Map<string, ResultRow>();
  const claimedPreviousIds = new Set<string>();
  const unsureCurrentIds = new Set<string>();

  for (const row of currentRows) {
    const exact = previousById.get(row.id);
    if (exact !== undefined) {
      matched.set(row.id, exact);
      claimedPreviousIds.add(exact.id);
      continue;
    }
    const candidates = previousRows.filter(
      (candidate) =>
        !claimedPreviousIds.has(candidate.id) &&
        sameRecoveryCandidate(candidate, row),
    );
    const reverseCandidates = candidates.filter(
      (candidate) =>
        currentRows.filter((current) =>
          sameRecoveryCandidate(candidate, current),
        ).length === 1,
    );
    if (candidates.length === 1 && reverseCandidates.length === 1) {
      matched.set(row.id, candidates[0]!);
      claimedPreviousIds.add(candidates[0]!.id);
    } else if (candidates.length > 0) {
      unsureCurrentIds.add(row.id);
    }
  }
  return { matched, unsureCurrentIds };
}

function skippedBySourceMap(
  skipped: readonly SkippedSource[],
): Map<string, SkippedSource["reason"]> {
  const map = new Map<string, SkippedSource["reason"]>();
  for (const entry of skipped) {
    const source = entry.source.trim();
    if (source === "" || map.has(source)) continue;
    map.set(source, entry.reason);
  }
  return map;
}

function scoreExactKey(score: AttributedScore): string {
  return JSON.stringify([
    score.source,
    score.label,
    typeof score.value,
    score.value,
    score.max === undefined ? null : score.max,
  ]);
}

function findAdditionalScores(
  previousScores: readonly AttributedScore[],
  currentScores: readonly AttributedScore[],
): AttributedScore[] {
  const available = new Map<string, number>();
  for (const score of previousScores) {
    const key = scoreExactKey(score);
    available.set(key, (available.get(key) ?? 0) + 1);
  }

  const added: AttributedScore[] = [];
  for (const score of currentScores) {
    const key = scoreExactKey(score);
    const remaining = available.get(key) ?? 0;
    if (remaining > 0) {
      available.set(key, remaining - 1);
    } else {
      added.push(score);
    }
  }
  return added;
}

function formatScore(score: AttributedScore): string {
  const value =
    typeof score.value === "string" ? score.value : String(score.value);
  const base = `${score.source}: ${score.label} ${value}`;
  return score.max === undefined ? base : `${base} / ${score.max}`;
}

function formatStateLabel(
  state: "results" | "offline",
  hasSkipped: boolean,
): string {
  if (state === "offline") return "offline";
  return hasSkipped ? "partial results" : "results";
}

function hasRowState(
  state: SearchState,
): state is Extract<SearchState, { state: "results" | "offline" }> {
  return state.state === "results" || state.state === "offline";
}

/**
 * Compare two SearchState snapshots for the same query to show what a
 * previously skipped source added when a retry succeeded during review.
 * Never modifies selection, mutates inputs, or initiates requests.
 */
export function compareSourceRecoverySelection(
  input: CompareSourceRecoveryInput,
): SourceRecoveryComparison {
  const { previous, current } = input;

  if (!hasRowState(previous) || !hasRowState(current)) {
    return {
      comparable: false,
      reason: "state-unavailable",
      previousState: previous.state,
      currentState: current.state,
      selectionChanged: false,
      requestsInitiated: false,
    };
  }

  const previousQuery = previous.text.trim();
  const currentQuery = current.text.trim();
  if (previousQuery !== currentQuery) {
    return {
      comparable: false,
      reason: "query-changed",
      previousState: previous.state,
      currentState: current.state,
      selectionChanged: false,
      requestsInitiated: false,
    };
  }

  const selectedIds = uniqueStrings(
    input.selectedIds ?? previous.selectedIds ?? [],
  );
  const selectedSet = new Set(selectedIds);

  const previousSkipped = skippedBySourceMap(previous.skipped);
  const currentSkipped = skippedBySourceMap(current.skipped);

  const recoveredReasonBySource = new Map<string, SkippedSource["reason"]>();
  const stillUnavailableSources: StillUnavailableSourceEntry[] = [];
  for (const [source, previousReason] of previousSkipped.entries()) {
    const currentReason = currentSkipped.get(source);
    if (currentReason !== undefined) {
      stillUnavailableSources.push({ source, previousReason, currentReason });
    } else {
      recoveredReasonBySource.set(source, previousReason);
    }
  }

  const newlySkippedSources: SkippedSourceEntry[] = [];
  for (const [source, reason] of currentSkipped.entries()) {
    if (!previousSkipped.has(source)) {
      newlySkippedSources.push({ source, reason });
    }
  }

  const { matched: previousByCurrentId, unsureCurrentIds } = matchPreviousRows(
    previous.rows,
    current.rows,
  );
  const seenCurrentIds = new Set<string>();

  const newResults: RecoveryNewResult[] = [];
  const unsureResults: RecoveryUnsureResult[] = [];
  const updatedExistingRows: RecoveryExistingRowUpdate[] = [];
  const selectedItemsWithNewScores: RecoveryExistingRowUpdate[] = [];

  const recoveredCounts = new Map<
    string,
    {
      newResultCount: number;
      updatedExistingCount: number;
      addedScoreCount: number;
    }
  >();
  for (const source of recoveredReasonBySource.keys()) {
    recoveredCounts.set(source, {
      newResultCount: 0,
      updatedExistingCount: 0,
      addedScoreCount: 0,
    });
  }

  for (const row of current.rows) {
    if (seenCurrentIds.has(row.id)) continue;
    seenCurrentIds.add(row.id);

    const currentSources = uniqueStrings(row.sources);
    const prevRow = previousByCurrentId.get(row.id);

    if (prevRow === undefined) {
      if (unsureCurrentIds.has(row.id)) {
        const possiblePreviousRows = previous.rows.filter((candidate) =>
          sameRecoveryCandidate(candidate, row),
        );
        unsureResults.push({
          id: row.id,
          kind: row.kind,
          name: row.name,
          provider: row.provider,
          sources: currentSources,
          selectedCandidate:
            selectedSet.has(row.id) ||
            possiblePreviousRows.some((candidate) =>
              selectedSet.has(candidate.id),
            ),
        });
        continue;
      }
      const addedByRecoveredSources = currentSources.filter((source) =>
        recoveredReasonBySource.has(source),
      );
      for (const source of addedByRecoveredSources) {
        const counts = recoveredCounts.get(source);
        if (counts !== undefined) {
          counts.newResultCount += 1;
        }
      }
      for (const score of row.scores) {
        const counts = recoveredCounts.get(score.source.trim());
        if (counts !== undefined) {
          counts.addedScoreCount += 1;
        }
      }
      newResults.push({
        id: row.id,
        kind: row.kind,
        name: row.name,
        ...(row.description === undefined
          ? {}
          : { description: row.description }),
        provider: row.provider,
        sources: currentSources,
        trust: row.trust,
        scores: row.scores,
        addedByRecoveredSources,
      });
      continue;
    }

    const previousSources = uniqueStrings(prevRow.sources);
    const previousSourceSet = new Set(previousSources);
    const addedSources = currentSources.filter(
      (source) => !previousSourceSet.has(source),
    );
    const addedScores = findAdditionalScores(prevRow.scores, row.scores);

    if (addedSources.length === 0 && addedScores.length === 0) {
      continue;
    }

    const touchedRecovered = new Set<string>();
    for (const source of addedSources) {
      if (recoveredReasonBySource.has(source)) {
        touchedRecovered.add(source);
      }
    }
    for (const score of addedScores) {
      const source = score.source.trim();
      if (recoveredReasonBySource.has(source)) {
        touchedRecovered.add(source);
        const counts = recoveredCounts.get(source);
        if (counts !== undefined) {
          counts.addedScoreCount += 1;
        }
      }
    }
    for (const source of touchedRecovered) {
      const counts = recoveredCounts.get(source);
      if (counts !== undefined) {
        counts.updatedExistingCount += 1;
      }
    }

    const update: RecoveryExistingRowUpdate = {
      id: row.id,
      kind: row.kind,
      name: row.name,
      provider: row.provider,
      selected: selectedSet.has(row.id) || selectedSet.has(prevRow.id),
      previousSources,
      currentSources,
      addedSources,
      gainedListing: addedSources.length > 0,
      addedScores,
    };
    updatedExistingRows.push(update);
    if (update.selected && update.addedScores.length > 0) {
      selectedItemsWithNewScores.push(update);
    }
  }

  const recoveredSources: RecoveredSourceSummary[] = [];
  for (const [source, previousReason] of recoveredReasonBySource.entries()) {
    const counts = recoveredCounts.get(source) ?? {
      newResultCount: 0,
      updatedExistingCount: 0,
      addedScoreCount: 0,
    };
    const hasAdditions =
      counts.newResultCount > 0 ||
      counts.updatedExistingCount > 0 ||
      counts.addedScoreCount > 0;
    const uncertainResultCount = unsureResults.filter((row) =>
      row.sources.includes(source),
    ).length;
    const hasRecoveredListings = current.rows.some((row) =>
      row.sources.includes(source),
    );
    recoveredSources.push({
      source,
      previousReason,
      status: hasAdditions
        ? "recovered-with-additions"
        : uncertainResultCount > 0
          ? "recovered-with-uncertain-results"
          : hasRecoveredListings
            ? "recovered-without-additions"
            : "recovered-empty",
      newResultCount: counts.newResultCount,
      updatedExistingCount: counts.updatedExistingCount,
      addedScoreCount: counts.addedScoreCount,
    });
  }

  return {
    comparable: true,
    reason: "ok",
    query: currentQuery,
    previousState: previous.state,
    currentState: current.state,
    selectionChanged: false,
    requestsInitiated: false,
    selectedIds,
    recoveredSources,
    stillUnavailableSources,
    newlySkippedSources,
    newResults,
    unsureResults,
    updatedExistingRows,
    selectedItemsWithNewScores,
  };
}

function renderSourceStatusList(
  summary: Extract<SourceRecoveryComparison, { comparable: true }>,
): ViewNode[] {
  const items: ViewNode[] = [];

  for (const entry of summary.recoveredSources) {
    const prevLabel = SKIPPED_REASON_LABELS[entry.previousReason];
    if (entry.status === "recovered-empty") {
      items.push(
        el(
          "li",
          {},
          `${entry.source}: Recovered with empty response (was ${prevLabel}). No results added.`,
        ),
      );
    } else if (entry.status === "recovered-without-additions") {
      items.push(
        el(
          "li",
          {},
          `${entry.source}: Recovered; its existing listings added no new results or scores (was ${prevLabel}).`,
        ),
      );
    } else if (entry.status === "recovered-with-uncertain-results") {
      items.push(
        el(
          "li",
          {},
          `${entry.source}: Recovered; ${countLabel(
            summary.unsureResults.filter((row) =>
              row.sources.includes(entry.source),
            ).length,
            "result",
            "results",
          )} could not be matched to earlier rows (was ${prevLabel}).`,
        ),
      );
    } else {
      const parts: string[] = [];
      if (entry.newResultCount > 0) {
        parts.push(
          countLabel(entry.newResultCount, "new result", "new results"),
        );
      }
      if (entry.updatedExistingCount > 0) {
        parts.push(
          countLabel(
            entry.updatedExistingCount,
            "existing result updated",
            "existing results updated",
          ),
        );
      }
      if (entry.addedScoreCount > 0) {
        parts.push(
          countLabel(
            entry.addedScoreCount,
            "additional score",
            "additional scores",
          ),
        );
      }
      items.push(
        el(
          "li",
          {},
          `${entry.source}: Recovered (was ${prevLabel}) — ${parts.join(", ")}.`,
        ),
      );
    }
  }

  for (const entry of summary.stillUnavailableSources) {
    items.push(
      el(
        "li",
        {},
        `${entry.source}: Still unavailable (${SKIPPED_REASON_LABELS[entry.currentReason]}, previously ${SKIPPED_REASON_LABELS[entry.previousReason]}).`,
      ),
    );
  }

  for (const entry of summary.newlySkippedSources) {
    items.push(
      el(
        "li",
        {},
        `${entry.source}: Unavailable during recovery (${SKIPPED_REASON_LABELS[entry.reason]}).`,
      ),
    );
  }

  if (items.length === 0) {
    return [el("p", {}, "No skipped sources changed status.")];
  }
  return [el("ul", { "aria-label": "Source recovery status" }, ...items)];
}

function renderUnsureResults(
  rows: readonly RecoveryUnsureResult[],
): ViewNode[] {
  if (rows.length === 0) {
    return [el("p", {}, "No results need an uncertain match.")];
  }
  return [
    el(
      "ul",
      { "aria-label": "Results with uncertain matches" },
      ...rows.map((row) =>
        el(
          "li",
          {},
          el("h4", {}, row.name),
          el(
            "dl",
            {},
            el("dt", {}, "Result ID"),
            el("dd", {}, row.id),
            el("dt", {}, "Kind"),
            el("dd", {}, row.kind),
            el("dt", {}, "Provider"),
            el("dd", {}, row.provider ?? "Provider not known"),
            el("dt", {}, "Sources"),
            el(
              "dd",
              {},
              row.sources.length > 0 ? row.sources.join(", ") : "None",
            ),
            el("dt", {}, "Selection"),
            el(
              "dd",
              {},
              row.selectedCandidate
                ? "May match a selected item"
                : "No selected match known",
            ),
          ),
        ),
      ),
    ),
  ];
}

function renderNewResults(rows: readonly RecoveryNewResult[]): ViewNode[] {
  if (rows.length === 0) {
    return [el("p", {}, "No new results were added.")];
  }

  return [
    el(
      "ul",
      { "aria-label": "New results" },
      ...rows.map((row) => {
        const children: ViewNode[] = [
          el("h4", {}, row.name),
          el(
            "dl",
            {},
            el("dt", {}, "Result ID"),
            el("dd", {}, row.id),
            el("dt", {}, "Kind"),
            el("dd", {}, row.kind),
            el("dt", {}, "Provider"),
            el("dd", {}, row.provider ?? "Provider not known"),
            el("dt", {}, "Sources"),
            el(
              "dd",
              {},
              row.sources.length > 0 ? row.sources.join(", ") : "None",
            ),
            el("dt", {}, "Trust"),
            el("dd", {}, row.trust),
          ),
        ];
        if (row.description !== undefined && row.description !== "") {
          children.splice(1, 0, el("p", {}, row.description));
        }
        if (row.scores.length > 0) {
          children.push(
            el(
              "ul",
              { "aria-label": "Scores" },
              ...row.scores.map((score) => el("li", {}, formatScore(score))),
            ),
          );
        }
        return el("li", {}, ...children);
      }),
    ),
  ];
}

function renderExistingUpdates(
  updates: readonly RecoveryExistingRowUpdate[],
): ViewNode[] {
  const withNewListings = updates.filter((item) => item.gainedListing);
  if (withNewListings.length === 0) {
    return [el("p", {}, "No existing results gained another listing.")];
  }

  return [
    el(
      "ul",
      { "aria-label": "Existing results with new listings" },
      ...withNewListings.map((item) => {
        const children: ViewNode[] = [
          el("h4", {}, item.name),
          el(
            "dl",
            {},
            el("dt", {}, "Result ID"),
            el("dd", {}, item.id),
            el("dt", {}, "Selection"),
            el("dd", {}, item.selected ? "Selected" : "Not selected"),
            el("dt", {}, "Added sources"),
            el("dd", {}, item.addedSources.join(", ")),
            el("dt", {}, "All current sources"),
            el(
              "dd",
              {},
              item.currentSources.length > 0
                ? item.currentSources.join(", ")
                : "None",
            ),
          ),
        ];
        if (item.addedScores.length > 0) {
          children.push(
            el(
              "ul",
              { "aria-label": "Additional scores" },
              ...item.addedScores.map((score) =>
                el("li", {}, formatScore(score)),
              ),
            ),
          );
        }
        return el("li", {}, ...children);
      }),
    ),
  ];
}

function renderSelectedScoreAdditions(
  items: readonly RecoveryExistingRowUpdate[],
): ViewNode[] {
  if (items.length === 0) {
    return [el("p", {}, "No selected items received additional scores.")];
  }

  return [
    el(
      "ul",
      { "aria-label": "Selected items with additional scores" },
      ...items.map((item) =>
        el(
          "li",
          {},
          el("h4", {}, item.name),
          el(
            "dl",
            {},
            el("dt", {}, "Result ID"),
            el("dd", {}, item.id),
            el("dt", {}, "Added sources"),
            el(
              "dd",
              {},
              item.addedSources.length > 0
                ? item.addedSources.join(", ")
                : "None",
            ),
          ),
          el(
            "ul",
            { "aria-label": "Additional scores" },
            ...item.addedScores.map((score) =>
              el("li", {}, formatScore(score)),
            ),
          ),
        ),
      ),
    ),
  ];
}

/**
 * Render a plain-text, accessible section summarizing what recovered sources
 * added relative to the previous snapshot. Returns null when the two snapshots
 * are not for the same query or cannot be compared.
 */
export function sourceRecoverySelectionView(
  input: CompareSourceRecoveryInput,
): SourceRecoverySelectionView {
  const summary = compareSourceRecoverySelection(input);
  if (!summary.comparable) {
    return { summary, section: null, announcement: null };
  }

  const fromLabel = formatStateLabel(
    summary.previousState,
    summary.recoveredSources.length + summary.stillUnavailableSources.length >
      0,
  );
  const toLabel = formatStateLabel(
    summary.currentState,
    summary.stillUnavailableSources.length +
      summary.newlySkippedSources.length >
      0,
  );
  const existingListingsCount = summary.updatedExistingRows.filter(
    (row) => row.gainedListing,
  ).length;
  const announcementParts = [
    countLabel(summary.newResults.length, "new result", "new results"),
    countLabel(
      existingListingsCount,
      "existing result with a new listing",
      "existing results with new listings",
    ),
    countLabel(
      summary.selectedItemsWithNewScores.length,
      "selected item with additional scores",
      "selected items with additional scores",
    ),
    ...(summary.stillUnavailableSources.length > 0
      ? [
          countLabel(
            summary.stillUnavailableSources.length,
            "source still unavailable",
            "sources still unavailable",
          ),
        ]
      : []),
    ...(summary.newlySkippedSources.length > 0
      ? [
          countLabel(
            summary.newlySkippedSources.length,
            "source failed during recovery",
            "sources failed during recovery",
          ),
        ]
      : []),
  ];
  const announcement = `Recovery comparison for ${summary.query}: ${announcementParts.join(", ")}. Selection unchanged.`;

  const section = el(
    "section",
    { "aria-label": "Recovered source changes" },
    el("h2", {}, "Recovered source changes"),
    el(
      "p",
      {},
      `Transition: ${fromLabel} to ${toLabel} for query `,
      summary.query,
      ". Your selection is unchanged and no new requests were started.",
    ),
    el("h3", {}, "Source status"),
    ...renderSourceStatusList(summary),
    el("h3", {}, "New results"),
    ...renderNewResults(summary.newResults),
    el("h3", {}, "Results with uncertain matches"),
    ...renderUnsureResults(summary.unsureResults),
    el("h3", {}, "Existing results with new listings"),
    ...renderExistingUpdates(summary.updatedExistingRows),
    el("h3", {}, "Selected items with additional scores"),
    ...renderSelectedScoreAdditions(summary.selectedItemsWithNewScores),
  );

  return { summary, section, announcement };
}

/** Return only the plain-text ViewNode section, or null when not comparable. */
export function sourceRecoverySelectionSection(
  input: CompareSourceRecoveryInput,
): ViewNode | null {
  return sourceRecoverySelectionView(input).section;
}
