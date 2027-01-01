import type { SkippedSource } from "../../core/src/parallel-search.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type SelectionProviderHandoffStatus =
  "changed" | "unchanged" | "disappeared" | "source-skipped" | "unavailable";

export type SelectionProviderHandoffItem = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousTrust: string;
  readonly currentTrust: string | null;
  readonly previousSources: readonly string[];
  readonly currentSources: readonly string[];
  readonly status: SelectionProviderHandoffStatus;
  readonly skippedSources: readonly SkippedSource[];
  /** Search results cannot confirm deletion. */
  readonly deletionConfirmed: false;
};

export type CompareSelectionProviderHandoffInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
};

export type SelectionProviderHandoffSummary = {
  readonly currentState: SearchState["state"];
  readonly isOffline: boolean;
  readonly items: readonly SelectionProviderHandoffItem[];
  readonly changed: readonly SelectionProviderHandoffItem[];
  readonly unchanged: readonly SelectionProviderHandoffItem[];
  readonly disappeared: readonly SelectionProviderHandoffItem[];
  readonly sourceSkipped: readonly SelectionProviderHandoffItem[];
  readonly unavailable: readonly SelectionProviderHandoffItem[];
  readonly hasChanges: boolean;
  readonly selectionChanged: false;
  readonly loadInvoked: false;
};

export type SelectionProviderHandoffView = {
  readonly summary: SelectionProviderHandoffSummary;
  readonly section: ViewNode | null;
  readonly view: PickerView;
};

function formatProvider(provider: string | null): string {
  return provider ?? "Provider not known";
}

function firstRowsById(rows: readonly ResultRow[]): Map<string, ResultRow> {
  const result = new Map<string, ResultRow>();
  for (const row of rows) if (!result.has(row.id)) result.set(row.id, row);
  return result;
}

function selectedRows(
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

function copySkipped(source: SkippedSource): SkippedSource {
  return {
    source: source.source,
    reason: source.reason,
    message: source.message,
    ...(source.retryAt === undefined ? {} : { retryAt: source.retryAt }),
  };
}

/** Compare prior selections by stable result ID and report provider label handoffs. */
export function compareSelectionProviderHandoff(
  input: CompareSelectionProviderHandoffInput,
): SelectionProviderHandoffSummary {
  const { previous, current } = input;
  const prior = selectedRows(previous, input.previousSelectedIds);
  const hasRows = current.state === "results" || current.state === "offline";
  const currentById = hasRows
    ? firstRowsById(current.rows)
    : new Map<string, ResultRow>();
  const skippedBySource = new Map<string, SkippedSource>();
  if (hasRows) {
    for (const skipped of current.skipped) {
      if (!skippedBySource.has(skipped.source))
        skippedBySource.set(skipped.source, skipped);
    }
  }

  const items = prior.map((row): SelectionProviderHandoffItem => {
    const base = {
      id: row.id,
      kind: row.kind,
      name: row.name,
      previousProvider: row.provider,
      previousTrust: row.trust,
      previousSources: [...row.sources],
      deletionConfirmed: false as const,
    };
    if (!hasRows) {
      return {
        ...base,
        currentProvider: null,
        currentTrust: null,
        currentSources: [],
        status: "unavailable",
        skippedSources: [],
      };
    }
    const match = currentById.get(row.id);
    if (match !== undefined && match.kind === row.kind) {
      return {
        ...base,
        currentProvider: match.provider,
        currentTrust: match.trust,
        currentSources: [...match.sources],
        status: match.provider === row.provider ? "unchanged" : "changed",
        skippedSources: [],
      };
    }
    const skipped: SkippedSource[] = [];
    const seen = new Set<string>();
    for (const source of row.sources) {
      if (seen.has(source)) continue;
      seen.add(source);
      const entry = skippedBySource.get(source);
      if (entry !== undefined) skipped.push(copySkipped(entry));
    }
    return {
      ...base,
      currentProvider: null,
      currentTrust: null,
      currentSources: [],
      status: skipped.length > 0 ? "source-skipped" : "disappeared",
      skippedSources: skipped,
    };
  });
  const changed = items.filter((item) => item.status === "changed");
  const unchanged = items.filter((item) => item.status === "unchanged");
  const disappeared = items.filter((item) => item.status === "disappeared");
  const sourceSkipped = items.filter(
    (item) => item.status === "source-skipped",
  );
  const unavailable = items.filter((item) => item.status === "unavailable");
  return {
    currentState: current.state,
    isOffline: current.state === "offline",
    items,
    changed,
    unchanged,
    disappeared,
    sourceSkipped,
    unavailable,
    hasChanges:
      changed.length > 0 || disappeared.length > 0 || sourceSkipped.length > 0,
    selectionChanged: false,
    loadInvoked: false,
  };
}

function announcement(summary: SelectionProviderHandoffSummary): string | null {
  if (summary.items.length === 0) return null;
  if (summary.unavailable.length > 0) {
    return `${summary.unavailable.length} selected ${summary.unavailable.length === 1 ? "result" : "results"} could not be checked for provider changes.`;
  }
  const changed = `${summary.changed.length} selected ${summary.changed.length === 1 ? "result now names" : "results now name"} a different provider`;
  const status = `${changed}; ${summary.unchanged.length} unchanged, ${summary.disappeared.length} absent, ${summary.sourceSkipped.length} from skipped sources.`;
  return summary.isOffline
    ? `${status} Compared against saved offline results.`
    : status;
}

function sectionFor(summary: SelectionProviderHandoffSummary): ViewNode | null {
  if (summary.items.length === 0) return null;
  const note = announcement(summary)!;
  const entries = summary.items.map((item) => {
    let detail: string;
    if (item.status === "changed") {
      detail = `Previous provider: ${formatProvider(item.previousProvider)}; current provider: ${formatProvider(item.currentProvider)}.`;
    } else if (item.status === "unchanged") {
      detail = `Provider unchanged: ${formatProvider(item.previousProvider)}.`;
    } else if (item.status === "source-skipped") {
      detail = `Provider could not be checked because source was skipped: ${item.skippedSources.map((source) => `${source.source} (${source.reason})`).join(", ")}.`;
    } else if (item.status === "disappeared") {
      detail = `Not present in current results; previous provider: ${formatProvider(item.previousProvider)}. Deletion is not confirmed.`;
    } else {
      detail = `Provider could not be checked; previous provider: ${formatProvider(item.previousProvider)}.`;
    }
    return el(
      "li",
      {},
      `${item.name} (${item.kind}, id: ${item.id}) — ${detail}`,
    );
  });
  return el(
    "section",
    { "aria-label": "Selected result provider changes" },
    el("h2", {}, "Selected result provider changes"),
    el("p", {}, note),
    summary.isOffline
      ? el("p", {}, "Compared against saved offline results.")
      : "",
    el("ul", { id: "selection-provider-handoff-items" }, ...entries),
  );
}

/** Add provider handoff details to the existing search view without changing picks. */
export function pickerSelectionProviderHandoffView(
  input: CompareSelectionProviderHandoffInput,
): SelectionProviderHandoffView {
  const summary = compareSelectionProviderHandoff(input);
  const base = searchView(input.current);
  const section = sectionFor(summary);
  const note = announcement(summary);
  return {
    summary,
    section,
    view: {
      title: base.title,
      body: section === null ? base.body : [...base.body, section],
      announcement:
        note === null
          ? base.announcement
          : base.announcement === null
            ? note
            : `${base.announcement} ${note}`,
    },
  };
}
