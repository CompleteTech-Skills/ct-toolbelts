import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  compareSelectionProviderHandoff,
  type SelectionProviderHandoffItem,
  type SelectionProviderHandoffStatus,
  type SelectionProviderHandoffSummary,
} from "./picker-selection-provider-handoff.ts";
import {
  compareSelectionSourceCoverage,
  type PreviousSelectedItem,
  type SelectionCoverageAvailability,
  type SelectionCoverageStatus,
  type SelectionItemSourceCoverage,
  type SelectionSourceCoverageSummary,
  type SkippedSourceReasonEntry,
} from "./picker-selection-source-coverage.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type ReconciliationStatus =
  | "unchanged"
  | "provider-changed"
  | "sources-changed"
  | "provider-and-sources-changed"
  | "missing-source-skipped"
  | "missing-not-found"
  | "missing-unresolved"
  | "replaced-by-different-kind"
  | "query-changed"
  | "unavailable";

export type ReconciledSelectionItem = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly status: ReconciliationStatus;
  readonly providerStatus: SelectionProviderHandoffStatus;
  readonly sourceStatus: SelectionCoverageStatus;
  readonly availability: SelectionCoverageAvailability;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly providerChanged: boolean;
  readonly previousTrust: string;
  readonly currentTrust: string | null;
  readonly previousSources: readonly string[];
  readonly currentSources: readonly string[];
  readonly addedSources: readonly string[];
  readonly removedSources: readonly string[];
  readonly sourcesChanged: boolean;
  readonly skippedPreviousSources: readonly SkippedSourceReasonEntry[];
  readonly foundElsewhere: boolean;
  readonly replacedByDifferentKind: boolean;
  readonly selectedForLoading: boolean;
  /** Search snapshots cannot confirm deletion. */
  readonly deletionConfirmed: false;
  readonly explanation: string;
};

export type ReconcileSelectionProviderSourcesInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
};

export type SelectionProviderSourceReconciliationSummary = {
  readonly queryChanged: boolean;
  readonly currentState: SearchState["state"];
  readonly isOffline: boolean;
  readonly skipped: readonly SkippedSourceReasonEntry[];
  readonly items: readonly ReconciledSelectionItem[];
  readonly safeSelectedIds: readonly string[];
  readonly coverage: SelectionSourceCoverageSummary;
  readonly handoff: SelectionProviderHandoffSummary;
  readonly hasChanges: boolean;
  readonly selectionChanged: false;
  readonly loadInvoked: false;
};

export type SelectionProviderSourceReconciliationView = {
  readonly summary: SelectionProviderSourceReconciliationSummary;
  readonly section: ViewNode | null;
  readonly announcement: string | null;
  readonly view: PickerView;
};

const SKIPPED_REASON_LABELS: Record<SkippedSource["reason"], string> = {
  offline: "Offline",
  "limit-reached": "Rate limit reached",
  "sign-in-needed": "Sign-in needed",
  "bad-response": "Invalid response",
  "not-installed": "Not installed",
  timeout: "Timed out",
  error: "Search failed",
};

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

function cloneSkipped(entry: SkippedSource): SkippedSource {
  return {
    source: entry.source,
    reason: entry.reason,
    message: entry.message,
    ...(entry.retryAt === undefined ? {} : { retryAt: entry.retryAt }),
  };
}

function snapshotSearchState(state: SearchState): SearchState {
  if (state.state !== "results" && state.state !== "offline") {
    return { ...state };
  }
  return {
    state: state.state,
    text: state.text,
    rows: state.rows.map(cloneRow),
    skipped: state.skipped.map(cloneSkipped),
    ...(state.selectedIds === undefined
      ? {}
      : { selectedIds: [...state.selectedIds] }),
  };
}

function firstRowsById(rows: readonly ResultRow[]): Map<string, ResultRow> {
  const byId = new Map<string, ResultRow>();
  for (const row of rows) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  return byId;
}

function uniqueSources(sources: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (typeof source !== "string") continue;
    const trimmed = source.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function selectedPreviousRows(
  state: SearchState,
  overrideIds: readonly string[] | undefined,
): ResultRow[] {
  if (state.state !== "results" && state.state !== "offline") return [];
  const byId = firstRowsById(state.rows);
  const ids = overrideIds ?? state.selectedIds ?? [];
  const seen = new Set<string>();
  const rows: ResultRow[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const row = byId.get(id);
    if (row !== undefined) rows.push(row);
  }
  return rows;
}

function formatProvider(provider: string | null): string {
  return provider ?? "Provider not known";
}

function formatSources(sources: readonly string[]): string {
  return sources.length > 0 ? sources.join(", ") : "None recorded";
}

function formatSkippedList(
  entries: readonly SkippedSourceReasonEntry[],
): string {
  return entries
    .map((entry) => `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}`)
    .join(", ");
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function buildItemExplanation(
  status: ReconciliationStatus,
  handoffItem: SelectionProviderHandoffItem,
  currentProvider: string | null,
  previousSources: readonly string[],
  currentSources: readonly string[],
  skippedPreviousSources: readonly SkippedSourceReasonEntry[],
  availability: SelectionCoverageAvailability,
  foundElsewhere: boolean,
  replacementKind: ResultRow["kind"] | null,
): string {
  const prevProvider = formatProvider(handoffItem.previousProvider);
  const currProvider = formatProvider(currentProvider);
  const prevSrc = formatSources(previousSources);
  const currSrc = formatSources(currentSources);
  const skippedSuffix =
    skippedPreviousSources.length > 0
      ? `; skipped earlier sites: ${formatSkippedList(skippedPreviousSources)}`
      : "";
  const foundElsewhereSuffix = foundElsewhere
    ? "; still returned by another responding site"
    : "";

  switch (status) {
    case "provider-and-sources-changed":
      return `Provider changed from ${prevProvider} to ${currProvider}, and reporting sites changed (previous: ${prevSrc}; current: ${currSrc}${skippedSuffix}${foundElsewhereSuffix}).`;
    case "provider-changed":
      return `Provider changed from ${prevProvider} to ${currProvider}; reporting sites unchanged (${currSrc}${skippedSuffix})${availability === "unresolved" ? "; availability is unresolved." : "."}`;
    case "sources-changed":
      return `Provider unchanged (${currProvider}); reporting sites changed (previous: ${prevSrc}; current: ${currSrc}${skippedSuffix}${foundElsewhereSuffix}).`;
    case "unchanged":
      return `Provider unchanged (${currProvider}) and reporting sites unchanged (${currSrc}${skippedSuffix})${availability === "unresolved" ? "; availability is unresolved." : "."}`;
    case "replaced-by-different-kind":
      return `A different ${replacementKind ?? "result"} now uses ID ${handoffItem.id}. Previous ${handoffItem.kind} (${prevProvider}) from ${prevSrc} was not returned${skippedSuffix}; the replacement row's provider and sites are not attributed to it. Deletion is not confirmed.`;
    case "missing-source-skipped":
      return `Listing not returned because an earlier site was skipped (${formatSkippedList(skippedPreviousSources)}). Previous provider: ${prevProvider}; previous sites: ${prevSrc}. Deletion is not confirmed.`;
    case "missing-not-found":
      return `Listing not returned by responding sites. Previous provider: ${prevProvider}; previous sites: ${prevSrc}. Deletion is not confirmed.`;
    case "missing-unresolved":
      return `Listing availability could not be confirmed. Previous provider: ${prevProvider}; previous sites: ${prevSrc}. Deletion is not confirmed.`;
    case "query-changed":
      return `Search query changed. Previous selection (${prevProvider}, sites: ${prevSrc}) is unresolved in these results.`;
    case "unavailable":
      return `Current search results are unavailable to check ${handoffItem.name}. Previous provider: ${prevProvider}; previous sites: ${prevSrc}.`;
  }
}

function reconcileItem(
  handoffItem: SelectionProviderHandoffItem,
  coverageItem: SelectionItemSourceCoverage,
  currentRow: ResultRow | undefined,
  queryChanged: boolean,
): ReconciledSelectionItem {
  const previousSources = uniqueSources(coverageItem.previousSources);
  const skippedPreviousSources = coverageItem.skippedPreviousSources;
  const matchedSameKind =
    (handoffItem.status === "changed" || handoffItem.status === "unchanged") &&
    currentRow !== undefined &&
    currentRow.kind === handoffItem.kind;
  const replacedByDifferentKind =
    !queryChanged &&
    currentRow !== undefined &&
    currentRow.kind !== handoffItem.kind;

  let status: ReconciliationStatus;
  let availability: SelectionCoverageAvailability;
  let currentProvider: string | null = null;
  let currentTrust: string | null = null;
  let currentSources: readonly string[] = [];
  let addedSources: readonly string[] = [];
  let removedSources: readonly string[] = [];
  let providerChanged = false;
  let sourcesChanged = false;
  let foundElsewhere = false;
  let selectedForLoading = false;

  if (queryChanged) {
    status = "query-changed";
    availability = "unresolved";
    if (matchedSameKind) {
      currentProvider = handoffItem.currentProvider;
      currentTrust = handoffItem.currentTrust;
      currentSources = uniqueSources(handoffItem.currentSources);
    }
  } else if (replacedByDifferentKind) {
    status = "replaced-by-different-kind";
    availability = coverageItem.availability;
  } else if (matchedSameKind) {
    currentProvider = handoffItem.currentProvider;
    currentTrust = handoffItem.currentTrust;
    currentSources = uniqueSources(handoffItem.currentSources);
    const previousSet = new Set(previousSources);
    const currentSet = new Set(currentSources);
    addedSources = currentSources.filter((source) => !previousSet.has(source));
    removedSources = previousSources.filter(
      (source) => !currentSet.has(source),
    );
    providerChanged = handoffItem.status === "changed";
    sourcesChanged = addedSources.length > 0 || removedSources.length > 0;
    foundElsewhere = coverageItem.foundElsewhere;
    availability = coverageItem.availability;
    selectedForLoading = true;

    if (providerChanged && sourcesChanged) {
      status = "provider-and-sources-changed";
    } else if (providerChanged) {
      status = "provider-changed";
    } else if (sourcesChanged) {
      status = "sources-changed";
    } else {
      status = "unchanged";
    }
  } else if (handoffItem.status === "unavailable") {
    status = "unavailable";
    availability = "unresolved";
  } else if (
    handoffItem.status === "source-skipped" ||
    coverageItem.status === "missing-source-skipped"
  ) {
    status = "missing-source-skipped";
    availability = "unresolved";
  } else if (coverageItem.status === "missing-unresolved") {
    status = "missing-unresolved";
    availability = "unresolved";
  } else {
    status = "missing-not-found";
    availability = "not-found";
  }

  const explanation = buildItemExplanation(
    status,
    handoffItem,
    currentProvider,
    previousSources,
    currentSources,
    skippedPreviousSources,
    availability,
    foundElsewhere,
    replacedByDifferentKind && currentRow !== undefined
      ? currentRow.kind
      : null,
  );

  return {
    id: handoffItem.id,
    kind: handoffItem.kind,
    name: handoffItem.name,
    status,
    providerStatus: handoffItem.status,
    sourceStatus: coverageItem.status,
    availability,
    previousProvider: handoffItem.previousProvider,
    currentProvider,
    providerChanged,
    previousTrust: handoffItem.previousTrust,
    currentTrust,
    previousSources,
    currentSources,
    addedSources,
    removedSources,
    sourcesChanged,
    skippedPreviousSources,
    foundElsewhere,
    replacedByDifferentKind,
    selectedForLoading,
    deletionConfirmed: false,
    explanation,
  };
}

/**
 * Reconcile provider handoffs and reporting-site coverage for prior selections
 * using identical before and after SearchState snapshots. Never mutates inputs,
 * calls connectors, or loads selections.
 */
export function reconcileSelectionProviderSources(
  input: ReconcileSelectionProviderSourcesInput,
): SelectionProviderSourceReconciliationSummary {
  const previousSnapshot = snapshotSearchState(input.previous);
  const currentSnapshot = snapshotSearchState(input.current);
  const overrideIds =
    input.previousSelectedIds === undefined
      ? undefined
      : [...input.previousSelectedIds];

  const priorRows = selectedPreviousRows(previousSnapshot, overrideIds);
  const previousSelection: PreviousSelectedItem[] = priorRows.map((row) => ({
    id: row.id,
    name: row.name,
    kind: row.kind,
    sources: [...row.sources],
  }));
  const previousText =
    "text" in previousSnapshot ? previousSnapshot.text : undefined;

  const handoff = compareSelectionProviderHandoff({
    previous: previousSnapshot,
    current: currentSnapshot,
    ...(overrideIds === undefined ? {} : { previousSelectedIds: overrideIds }),
  });

  const previousKindsById = new Map(
    previousSelection.map((item) => [item.id, item.kind]),
  );
  const deduplicatedCurrentRows =
    currentSnapshot.state === "results" || currentSnapshot.state === "offline"
      ? [...firstRowsById(currentSnapshot.rows).values()]
      : [];
  const replacementIds = new Set(
    deduplicatedCurrentRows
      .filter((row) => {
        const previousKind = previousKindsById.get(row.id);
        return previousKind !== undefined && previousKind !== row.kind;
      })
      .map((row) => row.id),
  );
  const coverageCurrentState =
    currentSnapshot.state === "results" || currentSnapshot.state === "offline"
      ? {
          ...currentSnapshot,
          rows: deduplicatedCurrentRows.filter(
            (row) => !replacementIds.has(row.id),
          ),
        }
      : currentSnapshot;

  const coverage = compareSelectionSourceCoverage({
    ...(previousText === undefined ? {} : { previousText }),
    previousSelection,
    currentState: coverageCurrentState,
  });

  const coverageById = new Map<string, SelectionItemSourceCoverage>();
  for (const item of coverage.items) {
    coverageById.set(item.id, item);
  }
  const currentById =
    currentSnapshot.state === "results" || currentSnapshot.state === "offline"
      ? firstRowsById(currentSnapshot.rows)
      : new Map<string, ResultRow>();

  const items = handoff.items.map((handoffItem) => {
    const coverageItem = coverageById.get(handoffItem.id);
    if (coverageItem === undefined) {
      throw new Error(
        `Missing source coverage entry for selected ID ${handoffItem.id}`,
      );
    }
    return reconcileItem(
      handoffItem,
      coverageItem,
      currentById.get(handoffItem.id),
      coverage.queryChanged,
    );
  });

  const safeSelectedIds = items
    .filter((item) => item.selectedForLoading)
    .map((item) => item.id);
  const hasChanges = items.some((item) => item.status !== "unchanged");

  return {
    queryChanged: coverage.queryChanged,
    currentState: currentSnapshot.state,
    isOffline: currentSnapshot.state === "offline",
    skipped: coverage.skipped,
    items,
    safeSelectedIds,
    coverage,
    handoff,
    hasChanges,
    selectionChanged: false,
    loadInvoked: false,
  };
}

function buildAnnouncement(
  summary: SelectionProviderSourceReconciliationSummary,
): string | null {
  if (summary.items.length === 0) return null;
  if (summary.queryChanged) {
    return `Search query changed. ${countLabel(summary.items.length, "previous selection is", "previous selections are")} unresolved.`;
  }

  const count = (status: ReconciliationStatus): number =>
    summary.items.filter((item) => item.status === status).length;

  const bothChanged = count("provider-and-sources-changed");
  const providerOnly = count("provider-changed");
  const sourcesOnly = count("sources-changed");
  const replaced = count("replaced-by-different-kind");
  const skipped = count("missing-source-skipped");
  const notFound = count("missing-not-found");
  const unresolved = count("missing-unresolved");
  const unavailable = count("unavailable");
  const unchanged = count("unchanged");
  const unresolvedAtSkippedSites = summary.items.filter(
    (item) =>
      item.availability === "unresolved" &&
      item.skippedPreviousSources.length > 0 &&
      (item.status === "unchanged" || item.status === "provider-changed"),
  ).length;

  const parts: string[] = [];
  if (bothChanged > 0) {
    parts.push(`${bothChanged} changed provider and sites`);
  }
  if (providerOnly > 0) {
    parts.push(`${providerOnly} changed provider`);
  }
  if (sourcesOnly > 0) {
    parts.push(`${sourcesOnly} changed sites`);
  }
  if (replaced > 0) {
    parts.push(`${replaced} replaced by a different kind`);
  }
  if (skipped > 0) {
    parts.push(`${skipped} from skipped sources`);
  }
  if (notFound > 0) {
    parts.push(`${notFound} not returned`);
  }
  if (unresolved > 0) {
    parts.push(`${unresolved} unresolved`);
  }
  if (unavailable > 0) {
    parts.push(`${unavailable} unavailable`);
  }
  if (unchanged > 0 || parts.length === 0) {
    parts.push(`${unchanged} unchanged`);
  }
  if (unresolvedAtSkippedSites > 0) {
    parts.push(
      `${unresolvedAtSkippedSites} with availability unresolved at skipped sites`,
    );
  }

  const core = `Selection updates: ${parts.join(", ")}.`;
  return summary.isOffline
    ? `${core} Compared against saved offline results.`
    : core;
}

function renderItem(item: ReconciledSelectionItem): ViewNode {
  return el(
    "li",
    {},
    el("h3", {}, `${item.name} (${item.kind}, id: ${item.id})`),
    el("p", {}, item.explanation),
    el(
      "dl",
      {},
      el("dt", {}, "Previous provider"),
      el("dd", {}, formatProvider(item.previousProvider)),
      el("dt", {}, "Current provider"),
      el(
        "dd",
        {},
        item.selectedForLoading || item.status === "query-changed"
          ? formatProvider(item.currentProvider)
          : "Not returned",
      ),
      el("dt", {}, "Previous sites"),
      el("dd", {}, formatSources(item.previousSources)),
      el("dt", {}, "Current sites"),
      el(
        "dd",
        {},
        item.currentSources.length > 0
          ? item.currentSources.join(", ")
          : "None in current results",
      ),
      el("dt", {}, "Loading status"),
      el(
        "dd",
        {},
        item.selectedForLoading
          ? "Kept in current results"
          : "Not selected for loading",
      ),
    ),
  );
}

/**
 * Render the existing search view (keeping current skip reasons and selection
 * controls intact) alongside one combined explanation section and one live
 * announcement for selected result provider and reporting-site changes.
 */
export function pickerSelectionProviderSourceReconciliationView(
  input: ReconcileSelectionProviderSourcesInput,
): SelectionProviderSourceReconciliationView {
  const summary = reconcileSelectionProviderSources(input);
  const replacedIds = new Set(
    summary.items
      .filter((item) => item.replacedByDifferentKind)
      .map((item) => item.id),
  );
  const currentForView =
    input.current.state === "results" || input.current.state === "offline"
      ? {
          ...input.current,
          selectedIds: (input.current.selectedIds ?? []).filter(
            (id) => !replacedIds.has(id),
          ),
        }
      : input.current;
  const base = searchView(currentForView);
  const announcement = buildAnnouncement(summary);

  if (summary.items.length === 0 || announcement === null) {
    return {
      summary,
      section: null,
      announcement: null,
      view: base,
    };
  }

  const section = el(
    "section",
    { "aria-label": "Selection provider and source changes" },
    el("h2", {}, "Selection provider and source changes"),
    el("p", {}, announcement),
    el("ul", {}, ...summary.items.map(renderItem)),
  );

  const body: ViewNode[] =
    base.body.length > 0
      ? [base.body[0]!, section, ...base.body.slice(1)]
      : [section];

  return {
    summary,
    section,
    announcement,
    view: {
      title: base.title,
      body,
      announcement:
        base.announcement === null
          ? announcement
          : `${base.announcement} ${announcement}`,
    },
  };
}
