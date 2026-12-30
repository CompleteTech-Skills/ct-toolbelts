import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type ViewNode } from "./picker-view.ts";
import type { ResultRow, SearchState } from "./search-view.ts";

export type PreviousSelectedItem = {
  id: string;
  name?: string;
  kind?: ResultRow["kind"];
  sources: readonly string[];
};

export type SkippedSourceReasonEntry = {
  source: string;
  reason: SkippedSource["reason"];
};

export type SelectionCoverageStatus =
  | "still-found"
  | "missing-source-skipped"
  | "missing-unresolved"
  | "missing-not-found"
  | "query-changed"
  | "unresolved-state";

export type SelectionCoverageAvailability =
  "present" | "unresolved" | "not-found";

export type SelectionItemSourceCoverage = {
  id: string;
  name?: string;
  kind?: ResultRow["kind"];
  previousSources: readonly string[];
  currentSources: readonly string[];
  skippedPreviousSources: readonly SkippedSourceReasonEntry[];
  foundElsewhere: boolean;
  status: SelectionCoverageStatus;
  availability: SelectionCoverageAvailability;
  selectedForLoading: boolean;
};

export type SelectionSourceCoverageInput = {
  previousText?: string;
  previousSelection: readonly PreviousSelectedItem[];
  currentState: SearchState;
};

export type SelectionSourceCoverageSummary = {
  queryChanged: boolean;
  state: SearchState["state"];
  preservedRows: readonly ResultRow[];
  safeSelectedIds: readonly string[];
  sanitizedState: SearchState;
  skipped: readonly SkippedSourceReasonEntry[];
  items: readonly SelectionItemSourceCoverage[];
};

export type SelectionSourceCoverageView = {
  summary: SelectionSourceCoverageSummary;
  section: ViewNode;
  announcement: string;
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

function deduplicatePreviousSelection(
  selection: readonly PreviousSelectedItem[],
): PreviousSelectedItem[] {
  const byId = new Map<string, PreviousSelectedItem>();
  for (const item of selection) {
    const existing = byId.get(item.id);
    const mergedSources = uniqueSources(
      existing === undefined
        ? item.sources
        : [...existing.sources, ...item.sources],
    );
    if (existing === undefined) {
      byId.set(item.id, {
        id: item.id,
        ...(item.name === undefined ? {} : { name: item.name }),
        ...(item.kind === undefined ? {} : { kind: item.kind }),
        sources: mergedSources,
      });
    } else {
      byId.set(item.id, {
        id: existing.id,
        ...(existing.name !== undefined
          ? { name: existing.name }
          : item.name !== undefined
            ? { name: item.name }
            : {}),
        ...(existing.kind !== undefined
          ? { kind: existing.kind }
          : item.kind !== undefined
            ? { kind: item.kind }
            : {}),
        sources: mergedSources,
      });
    }
  }
  return [...byId.values()];
}

function buildSkippedLookup(
  skipped: readonly SkippedSource[],
): Map<string, SkippedSource["reason"][]> {
  const bySource = new Map<string, SkippedSource["reason"][]>();
  for (const entry of skipped) {
    const existing = bySource.get(entry.source) ?? [];
    if (!existing.includes(entry.reason)) {
      existing.push(entry.reason);
      bySource.set(entry.source, existing);
    }
  }
  return bySource;
}

function skippedEntriesForSources(
  sources: readonly string[],
  skippedBySource: ReadonlyMap<string, readonly SkippedSource["reason"][]>,
): SkippedSourceReasonEntry[] {
  const entries: SkippedSourceReasonEntry[] = [];
  for (const source of sources) {
    const reasons = skippedBySource.get(source);
    if (reasons === undefined) continue;
    for (const reason of reasons) {
      entries.push({ source, reason });
    }
  }
  return entries;
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function itemDisplayName(item: SelectionItemSourceCoverage): string {
  if (item.name !== undefined && item.name !== "") {
    return item.kind === undefined ? item.name : `${item.kind}: ${item.name}`;
  }
  return item.kind === undefined ? item.id : `${item.kind}: ${item.id}`;
}

function formatSkippedReason(entry: SkippedSourceReasonEntry): string {
  return `${entry.source}: ${SKIPPED_REASON_LABELS[entry.reason]}`;
}

function statusHeading(item: SelectionItemSourceCoverage): string {
  switch (item.status) {
    case "still-found":
      return item.foundElsewhere
        ? "Still found elsewhere"
        : item.availability === "unresolved"
          ? "Availability unresolved (cached from skipped source)"
          : "Still found";
    case "missing-source-skipped":
      return "Availability unresolved (earlier source skipped)";
    case "missing-unresolved":
      return "Availability unresolved";
    case "missing-not-found":
      return "Not returned by responding sources";
    case "query-changed":
      return "Availability unresolved (search query changed)";
    case "unresolved-state":
      return "Availability unresolved";
  }
}

/**
 * Compare previously selected result IDs and their known sources against a
 * fresh SearchState without mutating inputs, issuing requests, or loading.
 * Missing rows are never presented as selected for loading.
 */
export function compareSelectionSourceCoverage(
  input: SelectionSourceCoverageInput,
): SelectionSourceCoverageSummary {
  const previousItems = deduplicatePreviousSelection(input.previousSelection);
  const { currentState } = input;
  const queryChanged =
    input.previousText !== undefined &&
    "text" in currentState &&
    input.previousText.trim() !== currentState.text.trim();

  if (currentState.state !== "results" && currentState.state !== "offline") {
    return {
      queryChanged,
      state: currentState.state,
      preservedRows: [],
      safeSelectedIds: [],
      sanitizedState: currentState,
      skipped: [],
      items: previousItems.map((item) => ({
        id: item.id,
        ...(item.name === undefined ? {} : { name: item.name }),
        ...(item.kind === undefined ? {} : { kind: item.kind }),
        previousSources: item.sources,
        currentSources: [],
        skippedPreviousSources: [],
        foundElsewhere: false,
        status: "unresolved-state",
        availability: "unresolved",
        selectedForLoading: false,
      })),
    };
  }

  const rowsById = new Map<string, ResultRow>();
  for (const row of currentState.rows) {
    rowsById.set(row.id, row);
  }

  const skippedBySource = buildSkippedLookup(currentState.skipped);
  const skipped: SkippedSourceReasonEntry[] = currentState.skipped.map(
    ({ source, reason }) => ({ source, reason }),
  );
  const safeSelectedIds: string[] = [];

  const items: SelectionItemSourceCoverage[] = previousItems.map((item) => {
    const currentRow = rowsById.get(item.id);
    const currentSources =
      currentRow === undefined ? [] : uniqueSources(currentRow.sources);
    const skippedPreviousSources = skippedEntriesForSources(
      item.sources,
      skippedBySource,
    );
    const resolvedName =
      currentRow?.name ?? (item.name === undefined ? undefined : item.name);
    const resolvedKind =
      currentRow?.kind ?? (item.kind === undefined ? undefined : item.kind);

    if (queryChanged) {
      return {
        id: item.id,
        ...(resolvedName === undefined ? {} : { name: resolvedName }),
        ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
        previousSources: item.sources,
        currentSources,
        skippedPreviousSources,
        foundElsewhere: false,
        status: "query-changed",
        availability: "unresolved",
        selectedForLoading: false,
      };
    }

    if (currentRow !== undefined) {
      const hasRespondingCurrentSource = currentSources.some(
        (source) => !skippedBySource.has(source),
      );
      const foundElsewhere =
        skippedPreviousSources.length > 0 && hasRespondingCurrentSource;
      const availability: SelectionCoverageAvailability =
        skippedPreviousSources.length > 0 && !hasRespondingCurrentSource
          ? "unresolved"
          : currentState.state === "offline" &&
              skippedBySource.size > 0 &&
              !hasRespondingCurrentSource
            ? "unresolved"
            : "present";
      safeSelectedIds.push(item.id);
      return {
        id: item.id,
        ...(resolvedName === undefined ? {} : { name: resolvedName }),
        ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
        previousSources: item.sources,
        currentSources,
        skippedPreviousSources,
        foundElsewhere,
        status: "still-found",
        availability,
        selectedForLoading: true,
      };
    }

    if (skippedPreviousSources.length > 0) {
      return {
        id: item.id,
        ...(resolvedName === undefined ? {} : { name: resolvedName }),
        ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
        previousSources: item.sources,
        currentSources: [],
        skippedPreviousSources,
        foundElsewhere: false,
        status: "missing-source-skipped",
        availability: "unresolved",
        selectedForLoading: false,
      };
    }

    if (
      currentState.state === "offline" ||
      (currentState.skipped.length > 0 && item.sources.length === 0)
    ) {
      return {
        id: item.id,
        ...(resolvedName === undefined ? {} : { name: resolvedName }),
        ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
        previousSources: item.sources,
        currentSources: [],
        skippedPreviousSources: [],
        foundElsewhere: false,
        status: "missing-unresolved",
        availability: "unresolved",
        selectedForLoading: false,
      };
    }

    return {
      id: item.id,
      ...(resolvedName === undefined ? {} : { name: resolvedName }),
      ...(resolvedKind === undefined ? {} : { kind: resolvedKind }),
      previousSources: item.sources,
      currentSources: [],
      skippedPreviousSources: [],
      foundElsewhere: false,
      status: "missing-not-found",
      availability: "not-found",
      selectedForLoading: false,
    };
  });

  const sanitizedSelectedIds = queryChanged
    ? []
    : (currentState.selectedIds ?? []).filter((id) => rowsById.has(id));
  const sanitizedState: SearchState = {
    ...currentState,
    rows: currentState.rows,
    selectedIds: sanitizedSelectedIds,
  };

  return {
    queryChanged,
    state: currentState.state,
    preservedRows: currentState.rows,
    safeSelectedIds,
    sanitizedState,
    skipped,
    items,
  };
}

function buildAnnouncement(summary: SelectionSourceCoverageSummary): string {
  if (summary.queryChanged) {
    return `Search query changed. ${countLabel(summary.items.length, "previous selection is", "previous selections are")} unresolved; ${countLabel(summary.skipped.length, "skipped source", "skipped sources")}.`;
  }
  const stillFound = summary.items.filter(
    (item) => item.status === "still-found",
  ).length;
  const unresolved = summary.items.filter(
    (item) => item.availability === "unresolved",
  ).length;
  const notFound = summary.items.filter(
    (item) => item.status === "missing-not-found",
  ).length;
  const parts = [
    `${stillFound} still found`,
    `${unresolved} unresolved`,
    ...(notFound > 0 ? [`${notFound} not returned`] : []),
    countLabel(summary.skipped.length, "skipped source", "skipped sources"),
  ];
  return `${parts.join(", ")}.`;
}

function renderItemDetails(item: SelectionItemSourceCoverage): ViewNode {
  const details: ViewNode[] = [
    el("p", {}, statusHeading(item)),
    el(
      "dl",
      {},
      el("dt", {}, "Result ID"),
      el("dd", {}, item.id),
      el("dt", {}, "Earlier sources"),
      el(
        "dd",
        {},
        item.previousSources.length > 0
          ? item.previousSources.join(", ")
          : "None recorded",
      ),
      el("dt", {}, "Current sources"),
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
  ];

  if (item.skippedPreviousSources.length > 0) {
    details.push(
      el(
        "ul",
        { "aria-label": "Skipped earlier sources" },
        ...item.skippedPreviousSources.map((entry) =>
          el("li", {}, formatSkippedReason(entry)),
        ),
      ),
    );
  }

  return el("li", {}, el("h3", {}, itemDisplayName(item)), ...details);
}

/**
 * Render a plain-text, accessible coverage section and live announcement
 * describing how a fresh SearchState affects the previous selection.
 */
export function pickerSelectionSourceCoverageView(
  input: SelectionSourceCoverageInput,
): SelectionSourceCoverageView {
  const summary = compareSelectionSourceCoverage(input);
  const announcement = buildAnnouncement(summary);

  const children: ViewNode[] = [
    el("h2", {}, "Selection source coverage"),
    el("p", {}, announcement),
  ];

  if (summary.queryChanged) {
    children.push(
      el(
        "p",
        {},
        "Search query changed. Previous selections are not treated as missing or selected for loading in these results.",
      ),
    );
  }

  if (summary.skipped.length > 0) {
    children.push(
      el(
        "div",
        {},
        el("h3", {}, "Skipped sources"),
        el(
          "ul",
          {},
          ...summary.skipped.map((entry) =>
            el("li", {}, formatSkippedReason(entry)),
          ),
        ),
      ),
    );
  } else if (summary.state === "results" || summary.state === "offline") {
    children.push(el("p", {}, "No source requests were skipped."));
  }

  if (summary.items.length === 0) {
    children.push(el("p", {}, "No previously selected items to compare."));
  } else {
    children.push(el("ul", {}, ...summary.items.map(renderItemDetails)));
  }

  const section = el(
    "section",
    { "aria-label": "Selection source coverage" },
    ...children,
  );

  return { summary, section, announcement };
}

/** Return only the plain-text ViewNode section for embedding in a picker view. */
export function selectionSourceCoverageSection(
  input: SelectionSourceCoverageInput,
): ViewNode {
  return pickerSelectionSourceCoverageView(input).section;
}
