import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type DescriptionRevision = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousDescription: string | null;
  readonly currentDescription: string | null;
  readonly change: "added" | "removed" | "revised";
};

export type TemporarilyAbsentSelection = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly provider: string | null;
  readonly description: string | null;
};

export type ComparePickerProgressDescriptionRevisionsInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
};

export type PickerProgressDescriptionRevisions =
  | {
      readonly status: "omitted";
      readonly reason: "different-query" | "no-previous-results";
    }
  | {
      readonly status: "compared";
      readonly added: readonly DescriptionRevision[];
      readonly removed: readonly DescriptionRevision[];
      readonly revised: readonly DescriptionRevision[];
      readonly absent: readonly TemporarilyAbsentSelection[];
      readonly temporarilyAbsent: readonly TemporarilyAbsentSelection[];
      readonly selectionChanged: false;
      readonly loadInvoked: false;
    };

export type PickerProgressDescriptionRevisionsView = {
  readonly comparison: PickerProgressDescriptionRevisions;
  readonly section: ViewNode | null;
  readonly view: PickerView;
};

function hasRows(
  state: SearchState,
): state is Extract<SearchState, { state: "results" | "offline" }> {
  return state.state === "results" || state.state === "offline";
}

function rowIndex(rows: readonly ResultRow[]): Map<string, ResultRow> {
  const index = new Map<string, ResultRow>();
  for (const row of rows) if (!index.has(row.id)) index.set(row.id, row);
  return index;
}

function description(row: ResultRow): string | null {
  return row.description === undefined || row.description === ""
    ? null
    : row.description;
}

function isPartial(
  state: Extract<SearchState, { state: "results" | "offline" }>,
): boolean {
  return (
    state.state === "offline" ||
    state.skipped.length > 0 ||
    (state.state === "results" && (state.pendingSources?.length ?? 0) > 0)
  );
}

function selectedPreviousRows(
  state: SearchState,
  ids: readonly string[] | undefined,
): ResultRow[] {
  if (!hasRows(state)) return [];
  const byId = rowIndex(state.rows);
  const selected = ids ?? state.selectedIds ?? [];
  const seen = new Set<string>();
  const result: ResultRow[] = [];
  for (const id of selected) {
    if (seen.has(id)) continue;
    seen.add(id);
    const row = byId.get(id);
    if (row !== undefined) result.push(row);
  }
  return result;
}

/** Compare description text for prior selections across states of the same query. */
export function comparePickerProgressDescriptionRevisions(
  input: ComparePickerProgressDescriptionRevisionsInput,
): PickerProgressDescriptionRevisions {
  const { previous, current } = input;
  if (!hasRows(previous))
    return { status: "omitted", reason: "no-previous-results" };
  if ("text" in current && previous.text.trim() !== current.text.trim()) {
    return { status: "omitted", reason: "different-query" };
  }
  if (!hasRows(current)) {
    const temporarilyAbsent = selectedPreviousRows(
      previous,
      input.previousSelectedIds,
    ).map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      provider: row.provider,
      description: description(row),
    }));
    return {
      status: "compared",
      added: [],
      removed: [],
      revised: [],
      absent: [],
      temporarilyAbsent,
      selectionChanged: false,
      loadInvoked: false,
    };
  }
  const currentById = rowIndex(current.rows);
  const added: DescriptionRevision[] = [];
  const removed: DescriptionRevision[] = [];
  const revised: DescriptionRevision[] = [];
  const absent: TemporarilyAbsentSelection[] = [];
  const temporarilyAbsent: TemporarilyAbsentSelection[] = [];
  for (const before of selectedPreviousRows(
    previous,
    input.previousSelectedIds,
  )) {
    const after = currentById.get(before.id);
    if (after === undefined) {
      const item = {
        id: before.id,
        name: before.name,
        kind: before.kind,
        provider: before.provider,
        description: description(before),
      };
      (isPartial(current) ? temporarilyAbsent : absent).push(item);
      continue;
    }
    const beforeText = description(before);
    const afterText = description(after);
    if (beforeText === afterText) continue;
    const change =
      beforeText === null
        ? "added"
        : afterText === null
          ? "removed"
          : "revised";
    const item: DescriptionRevision = {
      id: before.id,
      name: after.name,
      kind: after.kind,
      previousProvider: before.provider,
      currentProvider: after.provider,
      previousDescription: beforeText,
      currentDescription: afterText,
      change,
    };
    if (change === "added") added.push(item);
    else if (change === "removed") removed.push(item);
    else revised.push(item);
  }
  return {
    status: "compared",
    added,
    removed,
    revised,
    absent,
    temporarilyAbsent,
    selectionChanged: false,
    loadInvoked: false,
  };
}

function providerText(provider: string | null): string {
  return provider ?? "Provider not known";
}

function revisionNode(item: DescriptionRevision): ViewNode {
  return el(
    "li",
    {},
    `${item.name} (id: ${item.id}; ${item.kind}; provider: ${providerText(item.previousProvider)} to ${providerText(item.currentProvider)}) — earlier: ${item.previousDescription ?? "No description"}; current: ${item.currentDescription ?? "No description"}`,
  );
}

function renderSection(
  comparison: Extract<
    PickerProgressDescriptionRevisions,
    { status: "compared" }
  >,
): ViewNode | null {
  const groups: readonly [string, readonly DescriptionRevision[]][] = [
    ["Descriptions added", comparison.added],
    ["Descriptions removed", comparison.removed],
    ["Descriptions revised", comparison.revised],
  ];
  const children: ViewNode[] = [
    el("h2", {}, "Selected result description updates"),
  ];
  for (const [label, items] of groups) {
    if (items.length > 0)
      children.push(
        el("h3", {}, label),
        el("ul", {}, ...items.map(revisionNode)),
      );
  }
  if (comparison.temporarilyAbsent.length > 0) {
    children.push(
      el("h3", {}, "Selected results temporarily absent"),
      el(
        "ul",
        {},
        ...comparison.temporarilyAbsent.map((item) =>
          el(
            "li",
            {},
            `${item.name} (id: ${item.id}; ${item.kind}; provider: ${providerText(item.provider)}) is not in this partial or unavailable result set.`,
          ),
        ),
      ),
    );
  }
  if (comparison.absent.length > 0) {
    children.push(
      el("h3", {}, "Selected results absent from current results"),
      el(
        "ul",
        {},
        ...comparison.absent.map((item) =>
          el(
            "li",
            {},
            `${item.name} (id: ${item.id}; ${item.kind}; provider: ${providerText(item.provider)})`,
          ),
        ),
      ),
    );
  }
  if (children.length === 1) return null;
  return el(
    "section",
    {
      id: "picker-progress-description-revisions",
      "aria-label": "Selected result description updates",
    },
    ...children,
  );
}

/** Add a read-only plain-text update section while preserving existing search actions. */
export function pickerProgressDescriptionRevisionsView(
  input: ComparePickerProgressDescriptionRevisionsInput,
): PickerProgressDescriptionRevisionsView {
  const comparison = comparePickerProgressDescriptionRevisions(input);
  const base = searchView(input.current);
  const section =
    comparison.status === "compared" ? renderSection(comparison) : null;
  if (section === null) return { comparison, section, view: base };
  return {
    comparison,
    section,
    view: {
      title: base.title,
      body:
        base.body.length > 0
          ? [base.body[0]!, section, ...base.body.slice(1)]
          : [section],
      announcement: base.announcement,
    },
  };
}
