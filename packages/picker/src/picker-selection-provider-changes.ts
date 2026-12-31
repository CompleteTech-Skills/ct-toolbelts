import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type SelectionProviderChangeStatus =
  "changed" | "disappeared" | "unchanged" | "unavailable";

export type SelectionProviderTransition =
  | "changed-known"
  | "became-unknown"
  | "became-known"
  | "unchanged"
  | "unavailable";

export type SelectionProviderChangeItem = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly previousName: string;
  readonly currentName: string | null;
  readonly nameChanged: boolean;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly providerTransition: SelectionProviderTransition;
  readonly previousSources: readonly string[];
  readonly currentSources: readonly string[];
  readonly status: SelectionProviderChangeStatus;
  /** Null means refreshed rows were unavailable, so selection cannot be determined. */
  readonly selectedInCurrent: boolean | null;
  readonly missingFromCurrent: boolean;
  /** Always false: absence from partial or offline results never confirms deletion. */
  readonly deletionConfirmed: false;
  /** Always false: source labels provide context only and are never identity evidence. */
  readonly sourcesUsedAsIdentity: false;
};

export type CompareSelectionProviderChangesInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
};

export type SelectionProviderChangesSummary = {
  readonly previousState: SearchState["state"];
  readonly currentState: SearchState["state"];
  readonly isOffline: boolean;
  readonly returnedFromOffline: boolean;
  readonly currentIsPartial: boolean;
  readonly items: readonly SelectionProviderChangeItem[];
  readonly changed: readonly SelectionProviderChangeItem[];
  readonly disappeared: readonly SelectionProviderChangeItem[];
  readonly unchanged: readonly SelectionProviderChangeItem[];
  readonly unavailable: readonly SelectionProviderChangeItem[];
  readonly hasChanges: boolean;
  readonly trustInferred: false;
  readonly selectionChanged: false;
  readonly loadInvoked: false;
  readonly sourcesUsedAsIdentity: false;
};

export type SelectionProviderChangesView = {
  readonly summary: SelectionProviderChangesSummary;
  readonly section: ViewNode | null;
  readonly view: PickerView;
};

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function isUnknownProvider(provider: string | null): boolean {
  return provider === null || provider.trim() === "";
}

function formatProvider(provider: string | null): string {
  return isUnknownProvider(provider)
    ? "Provider not known"
    : (provider as string);
}

function formatSources(sources: readonly string[]): string {
  return sources.length > 0 ? sources.join(", ") : "No source attribution";
}

function sameSources(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function indexFirstByExactId(
  rows: readonly ResultRow[],
): Map<string, ResultRow> {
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

  const byId = indexFirstByExactId(previous.rows);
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

function classifyProviderTransition(
  previousProvider: string | null,
  currentProvider: string | null,
): SelectionProviderTransition {
  if (previousProvider === currentProvider) return "unchanged";
  const prevUnknown = isUnknownProvider(previousProvider);
  const currUnknown = isUnknownProvider(currentProvider);
  if (prevUnknown && currUnknown) return "unchanged";
  if (!prevUnknown && currUnknown) return "became-unknown";
  if (prevUnknown && !currUnknown) return "became-known";
  return "changed-known";
}

/**
 * Compare previously selected rows against refreshed search results by exact
 * ID to report provider text changes (including transitions to and from
 * unknown) and missing items without assigning trust, treating source labels
 * as identity evidence, mutating inputs, changing selection, or loading.
 */
export function compareSelectionProviderChanges(
  input: CompareSelectionProviderChangesInput,
): SelectionProviderChangesSummary {
  const { previous, current } = input;
  const previousRows = resolvePreviousSelectedRows(
    previous,
    input.previousSelectedIds,
  );
  const hasCurrentRows =
    current.state === "results" || current.state === "offline";
  const currentById = hasCurrentRows
    ? indexFirstByExactId(current.rows)
    : new Map<string, ResultRow>();
  const currentSelectedSet = hasCurrentRows
    ? new Set<string>(current.selectedIds ?? [])
    : new Set<string>();

  const items: SelectionProviderChangeItem[] = previousRows.map((row) => {
    const base = {
      id: row.id,
      kind: row.kind,
      name: row.name,
      previousName: row.name,
      previousProvider: row.provider,
      previousSources: [...row.sources],
      selectedInCurrent: hasCurrentRows ? currentSelectedSet.has(row.id) : null,
      deletionConfirmed: false as const,
      sourcesUsedAsIdentity: false as const,
    };

    if (!hasCurrentRows) {
      return {
        ...base,
        currentName: null,
        nameChanged: false,
        currentProvider: null,
        providerTransition: "unavailable",
        currentSources: [],
        status: "unavailable",
        missingFromCurrent: false,
      };
    }

    const match = currentById.get(row.id);
    if (match === undefined) {
      return {
        ...base,
        currentName: null,
        nameChanged: false,
        currentProvider: null,
        providerTransition: "unavailable",
        currentSources: [],
        status: "disappeared",
        missingFromCurrent: true,
      };
    }

    const providerTransition = classifyProviderTransition(
      row.provider,
      match.provider,
    );
    return {
      ...base,
      currentName: match.name,
      nameChanged: match.name !== row.name,
      currentProvider: match.provider,
      providerTransition,
      currentSources: [...match.sources],
      status: providerTransition === "unchanged" ? "unchanged" : "changed",
      missingFromCurrent: false,
    };
  });

  const changed = items.filter((item) => item.status === "changed");
  const disappeared = items.filter((item) => item.status === "disappeared");
  const unchanged = items.filter((item) => item.status === "unchanged");
  const unavailable = items.filter((item) => item.status === "unavailable");

  return {
    previousState: previous.state,
    currentState: current.state,
    isOffline: current.state === "offline",
    returnedFromOffline:
      previous.state === "offline" && current.state === "results",
    currentIsPartial: hasCurrentRows && current.skipped.length > 0,
    items,
    changed,
    disappeared,
    unchanged,
    unavailable,
    hasChanges: changed.length > 0 || disappeared.length > 0,
    trustInferred: false,
    selectionChanged: false,
    loadInvoked: false,
    sourcesUsedAsIdentity: false,
  };
}

function renderItemContext(item: SelectionProviderChangeItem): ViewNode[] {
  const nodes: ViewNode[] = [
    el("dt", {}, "Result ID"),
    el("dd", {}, item.id),
    el("dt", {}, "Kind"),
    el("dd", {}, item.kind),
  ];

  if (item.nameChanged && item.currentName !== null) {
    nodes.push(
      el("dt", {}, "Previous name"),
      el("dd", {}, item.previousName),
      el("dt", {}, "Current name"),
      el("dd", {}, item.currentName),
    );
  }

  nodes.push(
    el("dt", {}, "Selection status"),
    el(
      "dd",
      {},
      item.selectedInCurrent === null
        ? "Selection status unknown (no refreshed results)"
        : item.selectedInCurrent
          ? "Still selected in current results"
          : "No longer selected in current results",
    ),
  );

  if (
    item.status === "disappeared" ||
    item.status === "unavailable" ||
    sameSources(item.previousSources, item.currentSources)
  ) {
    nodes.push(
      el("dt", {}, "Sources (context only)"),
      el("dd", {}, formatSources(item.previousSources)),
    );
  } else {
    nodes.push(
      el("dt", {}, "Previous sources (context only)"),
      el("dd", {}, formatSources(item.previousSources)),
      el("dt", {}, "Current sources (context only)"),
      el("dd", {}, formatSources(item.currentSources)),
    );
  }

  return nodes;
}

function renderGroup(
  id: string,
  heading: string,
  items: readonly SelectionProviderChangeItem[],
  currentProviderText: (item: SelectionProviderChangeItem) => string,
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
            el("dt", {}, "Previous provider"),
            el("dd", {}, formatProvider(item.previousProvider)),
            el("dt", {}, "Current provider"),
            el("dd", {}, currentProviderText(item)),
          ),
        ),
      ),
    ),
  );
}

function buildScopeNote(summary: SelectionProviderChangesSummary): string {
  const parts: string[] = [];
  if (summary.isOffline) {
    parts.push("Compared against saved offline results.");
  } else if (summary.returnedFromOffline) {
    parts.push("Compared against the previous offline snapshot.");
  }
  if (summary.currentIsPartial) {
    parts.push(
      "Current response contains partial results from skipped sources.",
    );
  }
  return parts.length > 0 ? ` ${parts.join(" ")}` : "";
}

function buildAnnouncement(
  summary: SelectionProviderChangesSummary,
): string | null {
  if (summary.items.length === 0) return null;
  if (
    summary.currentState === "loading" ||
    summary.currentState === "error" ||
    summary.currentState === "empty"
  ) {
    return `${countLabel(summary.unavailable.length, "selected item", "selected items")} could not be compared for provider label changes.`;
  }
  const base = `${countLabel(summary.changed.length, "provider changed", "providers changed")}, ${summary.disappeared.length} missing from current results, ${summary.unchanged.length} unchanged.`;
  return `${base}${buildScopeNote(summary)}`;
}

/**
 * Render the read-only plain-text provider label change comparison section for
 * embedding in an existing picker view. Returns `null` when there were no prior
 * selections.
 */
export function pickerSelectionProviderChangesSection(
  summary: SelectionProviderChangesSummary,
): ViewNode | null {
  if (summary.items.length === 0) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Selected result provider label changes"),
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
        "Refreshed search results are not available, so provider labels could not be compared. Items are not confirmed as changed or deleted.",
      ),
      renderGroup(
        "provider-changes-unavailable",
        "Could not compare",
        summary.unavailable,
        () => "Unavailable (no refreshed results)",
      ),
    );
  } else {
    const scopeNote = buildScopeNote(summary);
    if (!summary.hasChanges) {
      children.push(
        el(
          "p",
          {},
          `No provider label changes across ${countLabel(summary.unchanged.length, "selected item", "selected items")}.${scopeNote} Reordering does not count as a change. Source labels are shown for context only and are not treated as identity evidence.`,
        ),
      );
    } else {
      children.push(
        el(
          "p",
          {},
          `${countLabel(summary.changed.length, "provider changed", "providers changed")}, ${summary.disappeared.length} missing from current results, ${summary.unchanged.length} unchanged.${scopeNote} Source labels are shown for context only and are not treated as identity evidence.`,
        ),
      );
    }

    if (summary.changed.length > 0) {
      children.push(
        renderGroup(
          "provider-changes-changed",
          "Provider label changed",
          summary.changed,
          (item) => formatProvider(item.currentProvider),
        ),
      );
    }

    if (summary.disappeared.length > 0) {
      children.push(
        renderGroup(
          "provider-changes-disappeared",
          "Missing from current results",
          summary.disappeared,
          () =>
            "Unavailable (not in current results; not confirmed as a provider change or deletion)",
        ),
      );
    }
  }

  return el(
    "section",
    { "aria-label": "Selected result provider label changes" },
    ...children,
  );
}

/**
 * Compose `searchView(current)` with the selected-result provider label change
 * comparison section without assigning trust, changing selection, or loading.
 */
export function pickerSelectionProviderChangesView(
  input: CompareSelectionProviderChangesInput,
): SelectionProviderChangesView {
  const summary = compareSelectionProviderChanges(input);
  const baseView = searchView(input.current);
  const section = pickerSelectionProviderChangesSection(summary);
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
