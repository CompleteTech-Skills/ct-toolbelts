import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type SelectionTrustChangeStatus =
  "changed" | "disappeared" | "unchanged" | "unavailable";

export type SelectionTrustChangeItem = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousSources: readonly string[];
  readonly currentSources: readonly string[];
  readonly previousTrust: string;
  readonly currentTrust: string | null;
  readonly status: SelectionTrustChangeStatus;
  /** Always false: absence from refreshed results never confirms deletion. */
  readonly deletionConfirmed: false;
};

export type CompareSelectionTrustChangesInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
};

export type SelectionTrustChangesSummary = {
  readonly currentState: SearchState["state"];
  readonly isOffline: boolean;
  readonly items: readonly SelectionTrustChangeItem[];
  readonly changed: readonly SelectionTrustChangeItem[];
  readonly disappeared: readonly SelectionTrustChangeItem[];
  readonly unchanged: readonly SelectionTrustChangeItem[];
  readonly unavailable: readonly SelectionTrustChangeItem[];
  readonly hasChanges: boolean;
  readonly trustInferred: false;
  readonly selectionChanged: false;
  readonly loadInvoked: false;
};

export type SelectionTrustChangesView = {
  readonly summary: SelectionTrustChangesSummary;
  readonly section: ViewNode | null;
  readonly view: PickerView;
};

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatProvider(provider: string | null): string {
  return provider ?? "Provider not known";
}

function formatSources(sources: readonly string[]): string {
  return sources.length > 0 ? sources.join(", ") : "No source attribution";
}

function formatTrustLabel(label: string): string {
  return label === "" ? "(no trust label)" : label;
}

function sameSources(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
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

function resolvePreviousSelectedRows(
  previous: SearchState,
  overrideIds: readonly string[] | undefined,
): ResultRow[] {
  if (previous.state !== "results" && previous.state !== "offline") {
    return [];
  }
  const rawIds =
    overrideIds !== undefined ? overrideIds : (previous.selectedIds ?? []);
  if (rawIds.length === 0) return [];

  const byId = indexFirstById(previous.rows);
  const seen = new Set<string>();
  const resolved: ResultRow[] = [];
  for (const id of rawIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const row = byId.get(id);
    if (row !== undefined) {
      resolved.push(row);
    }
  }
  return resolved;
}

/**
 * Compare previously selected rows against refreshed search results by stable
 * ID to report trust label changes and disappearances without inferring trust,
 * mutating inputs, changing selection, or invoking load actions.
 */
export function compareSelectionTrustChanges(
  input: CompareSelectionTrustChangesInput,
): SelectionTrustChangesSummary {
  const { previous, current } = input;
  const previousRows = resolvePreviousSelectedRows(
    previous,
    input.previousSelectedIds,
  );
  const hasCurrentRows =
    current.state === "results" || current.state === "offline";
  const currentById = hasCurrentRows
    ? indexFirstById(current.rows)
    : new Map<string, ResultRow>();

  const items: SelectionTrustChangeItem[] = previousRows.map((row) => {
    const base = {
      id: row.id,
      kind: row.kind,
      name: row.name,
      previousProvider: row.provider,
      previousSources: [...row.sources],
      previousTrust: row.trust,
      deletionConfirmed: false as const,
    };

    if (!hasCurrentRows) {
      return {
        ...base,
        currentProvider: null,
        currentSources: [],
        currentTrust: null,
        status: "unavailable",
      };
    }

    const match = currentById.get(row.id);
    if (match === undefined) {
      return {
        ...base,
        currentProvider: null,
        currentSources: [],
        currentTrust: null,
        status: "disappeared",
      };
    }

    return {
      ...base,
      currentProvider: match.provider,
      currentSources: [...match.sources],
      currentTrust: match.trust,
      status: match.trust !== row.trust ? "changed" : "unchanged",
    };
  });

  const changed = items.filter((item) => item.status === "changed");
  const disappeared = items.filter((item) => item.status === "disappeared");
  const unchanged = items.filter((item) => item.status === "unchanged");
  const unavailable = items.filter((item) => item.status === "unavailable");

  return {
    currentState: current.state,
    isOffline: current.state === "offline",
    items,
    changed,
    disappeared,
    unchanged,
    unavailable,
    hasChanges: changed.length > 0 || disappeared.length > 0,
    trustInferred: false,
    selectionChanged: false,
    loadInvoked: false,
  };
}

function renderItemContext(item: SelectionTrustChangeItem): ViewNode[] {
  const nodes: ViewNode[] = [
    el("dt", {}, "Result ID"),
    el("dd", {}, item.id),
    el("dt", {}, "Kind"),
    el("dd", {}, item.kind),
  ];

  if (
    item.status === "disappeared" ||
    item.status === "unavailable" ||
    item.previousProvider === item.currentProvider
  ) {
    nodes.push(
      el("dt", {}, "Provider"),
      el("dd", {}, formatProvider(item.previousProvider)),
    );
  } else {
    nodes.push(
      el("dt", {}, "Previous provider"),
      el("dd", {}, formatProvider(item.previousProvider)),
      el("dt", {}, "Current provider"),
      el("dd", {}, formatProvider(item.currentProvider)),
    );
  }

  if (
    item.status === "disappeared" ||
    item.status === "unavailable" ||
    sameSources(item.previousSources, item.currentSources)
  ) {
    nodes.push(
      el("dt", {}, "Sources"),
      el("dd", {}, formatSources(item.previousSources)),
    );
  } else {
    nodes.push(
      el("dt", {}, "Previous sources"),
      el("dd", {}, formatSources(item.previousSources)),
      el("dt", {}, "Current sources"),
      el("dd", {}, formatSources(item.currentSources)),
    );
  }

  return nodes;
}

function renderGroup(
  id: string,
  heading: string,
  items: readonly SelectionTrustChangeItem[],
  currentLabelText: (item: SelectionTrustChangeItem) => string,
): ViewNode {
  return el(
    "div",
    {},
    el("h3", {}, heading),
    el(
      "ul",
      { id },
      ...items.map((item) =>
        el(
          "li",
          {},
          el("h4", {}, item.name),
          el(
            "dl",
            {},
            ...renderItemContext(item),
            el("dt", {}, "Previous trust label"),
            el("dd", {}, formatTrustLabel(item.previousTrust)),
            el("dt", {}, "Current trust label"),
            el("dd", {}, currentLabelText(item)),
          ),
        ),
      ),
    ),
  );
}

function buildAnnouncement(
  summary: SelectionTrustChangesSummary,
): string | null {
  if (summary.items.length === 0) return null;
  if (
    summary.currentState === "loading" ||
    summary.currentState === "error" ||
    summary.currentState === "empty"
  ) {
    return `${countLabel(summary.unavailable.length, "selected item", "selected items")} could not be compared for trust label changes.`;
  }
  const base = `${countLabel(summary.changed.length, "trust label changed", "trust labels changed")}, ${summary.disappeared.length} disappeared, ${summary.unchanged.length} unchanged.`;
  return summary.isOffline
    ? `${base} Compared against saved offline results.`
    : base;
}

/**
 * Render the plain-text trust label change comparison section for embedding in
 * an existing picker view. Returns `null` when there were no prior selections.
 */
export function pickerSelectionTrustChangesSection(
  summary: SelectionTrustChangesSummary,
): ViewNode | null {
  if (summary.items.length === 0) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Selected result trust label changes"),
  ];

  if (
    summary.currentState === "loading" ||
    summary.currentState === "error" ||
    summary.currentState === "empty"
  ) {
    children.push(
      el(
        "p",
        {},
        "Refreshed search results are not available, so trust labels could not be compared. Items are not confirmed deleted.",
      ),
      renderGroup(
        "trust-changes-unavailable",
        "Could not compare",
        summary.unavailable,
        () => "Unavailable (no refreshed results)",
      ),
    );
  } else {
    const scopeNote = summary.isOffline
      ? " Compared against saved offline results."
      : "";
    if (!summary.hasChanges) {
      children.push(
        el(
          "p",
          {},
          `No trust label changes across ${countLabel(summary.unchanged.length, "selected item", "selected items")}.${scopeNote} Reordering does not count as a change.`,
        ),
      );
    } else {
      children.push(
        el(
          "p",
          {},
          `${countLabel(summary.changed.length, "trust label changed", "trust labels changed")}, ${summary.disappeared.length} disappeared, ${summary.unchanged.length} unchanged.${scopeNote} Labels are shown exactly as reported by sources.`,
        ),
      );
    }

    if (summary.changed.length > 0) {
      children.push(
        renderGroup(
          "trust-changes-changed",
          "Trust label changed",
          summary.changed,
          (item) => formatTrustLabel(item.currentTrust ?? ""),
        ),
      );
    }

    if (summary.disappeared.length > 0) {
      children.push(
        renderGroup(
          "trust-changes-disappeared",
          "Disappeared from current results",
          summary.disappeared,
          () =>
            "Unavailable (not in current results; deletion is not confirmed)",
        ),
      );
    }
  }

  return el(
    "section",
    { "aria-label": "Selected result trust label changes" },
    ...children,
  );
}

/**
 * Compose `searchView(current)` with the selected-result trust label change
 * comparison section without changing selection, inferring trust, or loading.
 */
export function pickerSelectionTrustChangesView(
  input: CompareSelectionTrustChangesInput,
): SelectionTrustChangesView {
  const summary = compareSelectionTrustChanges(input);
  const baseView = searchView(input.current);
  const section = pickerSelectionTrustChangesSection(summary);
  const note = buildAnnouncement(summary);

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

  return { summary, section, view };
}
