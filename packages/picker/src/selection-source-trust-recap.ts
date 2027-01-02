import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  compareSelectionSourceCoverage,
  type SelectionCoverageStatus,
  type SelectionItemSourceCoverage,
} from "./picker-selection-source-coverage.ts";
import {
  compareSelectionTrustChanges,
  type SelectionTrustChangeStatus,
} from "./picker-selection-trust-changes.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type SelectionSourceTrustRecapInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
};

export type SelectionSourceTrustRelationship =
  "coincided" | "trust-only" | "source-only" | "unchanged" | "not-comparable";

export type SelectionSourceTrustRecapItem = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousSources: readonly string[];
  readonly currentSources: readonly string[];
  readonly previousTrust: string;
  readonly currentTrust: string | null;
  readonly trustStatus: SelectionTrustChangeStatus;
  readonly coverageStatus: SelectionCoverageStatus;
  readonly relationship: SelectionSourceTrustRelationship;
  readonly selectedForLoading: boolean;
};

export type SelectionSourceTrustRecapSummary = {
  readonly currentState: SearchState["state"];
  readonly isOffline: boolean;
  readonly items: readonly SelectionSourceTrustRecapItem[];
  readonly coincided: readonly SelectionSourceTrustRecapItem[];
  readonly independent: readonly SelectionSourceTrustRecapItem[];
  readonly unchanged: readonly SelectionSourceTrustRecapItem[];
  readonly notComparable: readonly SelectionSourceTrustRecapItem[];
  readonly trustInferred: false;
  readonly selectionChanged: false;
  readonly loadInvoked: false;
};

export type SelectionSourceTrustRecapView = {
  readonly summary: SelectionSourceTrustRecapSummary;
  readonly section: ViewNode | null;
  readonly view: PickerView;
};

function sameSources(a: readonly string[], b: readonly string[]): boolean {
  return (
    a.length === b.length && a.every((source, index) => source === b[index])
  );
}

function priorSelection(previous: SearchState) {
  if (previous.state !== "results" && previous.state !== "offline") return [];
  const selected = new Set(previous.selectedIds ?? []);
  const seen = new Set<string>();
  return previous.rows.flatMap((row) => {
    if (!selected.has(row.id) || seen.has(row.id)) return [];
    seen.add(row.id);
    return [
      { id: row.id, name: row.name, kind: row.kind, sources: row.sources },
    ];
  });
}

function classify(
  trustStatus: SelectionTrustChangeStatus,
  coverage: SelectionItemSourceCoverage,
): SelectionSourceTrustRelationship {
  if (
    trustStatus === "unavailable" ||
    trustStatus === "disappeared" ||
    coverage.availability === "unresolved" ||
    coverage.status === "query-changed" ||
    coverage.status === "unresolved-state"
  )
    return "not-comparable";
  const trustChanged = trustStatus === "changed";
  const sourcesChanged = !sameSources(
    coverage.previousSources,
    coverage.currentSources,
  );
  if (trustChanged && sourcesChanged) return "coincided";
  if (trustChanged) return "trust-only";
  if (sourcesChanged) return "source-only";
  return "unchanged";
}

function sourceLabel(sources: readonly string[]): string {
  return sources.length > 0 ? sources.join(", ") : "None recorded";
}

function renderItem(item: SelectionSourceTrustRecapItem): ViewNode {
  const changeLabel = {
    coincided: "Trust label and source coverage changed together",
    "trust-only": "Trust label changed; source coverage did not",
    "source-only": "Source coverage changed; trust label did not",
    unchanged: "Trust label and source coverage unchanged",
    "not-comparable": "Cannot currently compare both changes",
  }[item.relationship];
  return el(
    "li",
    {},
    el("h3", {}, `${item.kind}: ${item.name}`),
    el("p", {}, changeLabel),
    el(
      "dl",
      {},
      el("dt", {}, "Result ID"),
      el("dd", {}, item.id),
      el("dt", {}, "Provider before"),
      el("dd", {}, item.previousProvider ?? "Provider not known"),
      el("dt", {}, "Provider now"),
      el("dd", {}, item.currentProvider ?? "Provider not known"),
      el("dt", {}, "Discovery sites before"),
      el("dd", {}, sourceLabel(item.previousSources)),
      el("dt", {}, "Discovery sites now"),
      el("dd", {}, sourceLabel(item.currentSources)),
      el("dt", {}, "Trust label before"),
      el("dd", {}, item.previousTrust || "(no trust label)"),
      el("dt", {}, "Trust label now"),
      el("dd", {}, item.currentTrust ?? "Unavailable"),
      el("dt", {}, "Coverage status"),
      el("dd", {}, item.coverageStatus),
      el("dt", {}, "Selection"),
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

/** Compare only supplied search states; this does not search, select, infer trust, or load. */
export function selectionSourceTrustRecapView(
  input: SelectionSourceTrustRecapInput,
): SelectionSourceTrustRecapView {
  const trust = compareSelectionTrustChanges({
    previous: input.previous,
    current: input.current,
  });
  const coverage = compareSelectionSourceCoverage({
    previousText: "text" in input.previous ? input.previous.text : undefined,
    previousSelection: priorSelection(input.previous),
    currentState: input.current,
  });
  const coverageById = new Map(coverage.items.map((item) => [item.id, item]));
  const items = trust.items.flatMap((item) => {
    const source = coverageById.get(item.id);
    if (source === undefined) return [];
    return [
      {
        id: item.id,
        kind: item.kind,
        name: item.name,
        previousProvider: item.previousProvider,
        currentProvider: item.currentProvider,
        previousSources: source.previousSources,
        currentSources: source.currentSources,
        previousTrust: item.previousTrust,
        currentTrust: item.currentTrust,
        trustStatus: item.status,
        coverageStatus: source.status,
        relationship: classify(item.status, source),
        selectedForLoading: source.selectedForLoading,
      } satisfies SelectionSourceTrustRecapItem,
    ];
  });
  const coincided = items.filter((item) => item.relationship === "coincided");
  const independent = items.filter(
    (item) =>
      item.relationship === "trust-only" || item.relationship === "source-only",
  );
  const unchanged = items.filter((item) => item.relationship === "unchanged");
  const notComparable = items.filter(
    (item) => item.relationship === "not-comparable",
  );
  const summary: SelectionSourceTrustRecapSummary = {
    currentState: input.current.state,
    isOffline: input.current.state === "offline",
    items,
    coincided,
    independent,
    unchanged,
    notComparable,
    trustInferred: false,
    selectionChanged: false,
    loadInvoked: false,
  };
  const base = searchView(input.current);
  const section =
    items.length === 0
      ? null
      : el(
          "section",
          { "aria-label": "Selected item trust and source changes" },
          el("h2", {}, "Selected item trust and source changes"),
          el(
            "p",
            {},
            input.current.state === "offline"
              ? "Compared against saved offline results."
              : "Provider identity, discovery sites, and trust labels are reported separately.",
          ),
          ...(coincided.length
            ? [
                el("h3", {}, "Changes that coincided"),
                el("ul", {}, ...coincided.map(renderItem)),
              ]
            : []),
          ...(independent.length
            ? [
                el("h3", {}, "Changes that occurred independently"),
                el("ul", {}, ...independent.map(renderItem)),
              ]
            : []),
          ...(unchanged.length
            ? [
                el("h3", {}, "No change"),
                el("ul", {}, ...unchanged.map(renderItem)),
              ]
            : []),
          ...(notComparable.length
            ? [
                el("h3", {}, "Cannot currently compare"),
                el("ul", {}, ...notComparable.map(renderItem)),
              ]
            : []),
        );
  const view: PickerView = {
    title: base.title,
    body: section === null ? base.body : [...base.body, section],
    announcement: base.announcement,
  };
  return { summary, section, view };
}
