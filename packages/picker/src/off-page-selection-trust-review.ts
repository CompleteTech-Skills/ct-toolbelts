import {
  summarizePagedSelection,
  type PagedSelectionSnapshot,
  type SelectionItemDetail,
} from "./picker-selection-range-announcements.ts";
import {
  compareSelectionTrustChanges,
  type SelectionTrustChangesSummary,
  type SelectionTrustChangeStatus,
} from "./picker-selection-trust-changes.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";
import type { SourceScore } from "../../connectors/src/connector-contract.ts";

export type OffPageTrustLocation =
  "on-page" | "off-page" | "missing" | "unavailable";

export type OffPageSelectionTrustReviewInput = {
  readonly previous: SearchState;
  readonly current: SearchState;
  /** Overrides `previous.selectedIds` when provided. */
  readonly previousSelectedIds?: readonly string[];
  /** Current visible 1-based page. Defaults to 1. */
  readonly page?: number;
  /** Rows per page. Defaults to the paged selection summary default. */
  readonly pageSize?: number;
  /** Optional 1-based page being viewed in `previous` for movement reporting. */
  readonly previousPage?: number;
};

export type OffPageSelectionTrustReviewItem = {
  readonly id: string;
  readonly kind: ResultRow["kind"];
  readonly name: string;
  readonly location: OffPageTrustLocation;
  readonly onCurrentPage: boolean;
  readonly page: number | null;
  readonly rowNumber: number | null;
  readonly previousPage: number | null;
  readonly previousRowNumber: number | null;
  readonly movedPage: boolean;
  readonly visibilityChanged: boolean;
  readonly duplicateName: boolean;
  readonly displayLabel: string;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousSources: readonly string[];
  readonly currentSources: readonly string[];
  readonly previousTrust: string;
  readonly currentTrust: string | null;
  readonly trustStatus: SelectionTrustChangeStatus;
  readonly trustChanged: boolean;
  readonly scores: readonly (SourceScore & { source: string })[];
  /** Always false: absence from refreshed results never confirms deletion. */
  readonly deletionConfirmed: false;
};

export type OffPageSelectionTrustReviewSummary = {
  readonly currentState: SearchState["state"];
  readonly isOffline: boolean;
  readonly isPartialRecovery: boolean;
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly skippedSources: readonly string[];
  readonly pendingSources: readonly string[];
  readonly allSourcesFailed: boolean;
  readonly preservedSelectedIds: readonly string[];
  readonly trustSummary: SelectionTrustChangesSummary;
  readonly pagedSummary: PagedSelectionSnapshot | null;
  readonly items: readonly OffPageSelectionTrustReviewItem[];
  readonly onPageChanged: readonly OffPageSelectionTrustReviewItem[];
  readonly offPageChanged: readonly OffPageSelectionTrustReviewItem[];
  readonly offPageUnchanged: readonly OffPageSelectionTrustReviewItem[];
  readonly missing: readonly OffPageSelectionTrustReviewItem[];
  readonly unavailable: readonly OffPageSelectionTrustReviewItem[];
  readonly movedWithoutTrustChange: readonly OffPageSelectionTrustReviewItem[];
  readonly hasOffPageTrustChanges: boolean;
  readonly hasAnyTrustChanges: boolean;
  readonly hasUnverifiedResults: boolean;
  readonly trustInferred: false;
  readonly selectionChanged: false;
  readonly scoresChanged: false;
  readonly loadInvoked: false;
  readonly announcement: string | null;
};

export type OffPageSelectionTrustReviewView = {
  readonly summary: OffPageSelectionTrustReviewSummary;
  readonly section: ViewNode | null;
  readonly view: PickerView;
};

type SnapshotWithRows = Extract<SearchState, { state: "results" | "offline" }>;

function hasRows(state: SearchState): state is SnapshotWithRows {
  return state.state === "results" || state.state === "offline";
}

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

function cloneScores(
  scores: readonly (SourceScore & { source: string })[] | undefined,
): (SourceScore & { source: string })[] {
  if (!scores) return [];
  return scores.map((entry) => ({ ...entry }));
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

function indexDetailsById(
  snapshot: PagedSelectionSnapshot | null,
): Map<string, SelectionItemDetail> {
  const byId = new Map<string, SelectionItemDetail>();
  if (snapshot === null) return byId;
  for (const item of snapshot.onPageSelected) {
    byId.set(item.id, item);
  }
  for (const item of snapshot.offPageSelected) {
    byId.set(item.id, item);
  }
  return byId;
}

function buildAnnouncement(
  summary: Omit<OffPageSelectionTrustReviewSummary, "announcement">,
): string | null {
  if (summary.items.length === 0) return null;

  if (
    summary.currentState === "loading" ||
    summary.currentState === "error" ||
    summary.currentState === "empty"
  ) {
    return `${countLabel(summary.unavailable.length, "selected item", "selected items")} could not be checked for off-page trust label changes.`;
  }

  const parts: string[] = [];
  if (summary.offPageChanged.length > 0) {
    parts.push(
      `${countLabel(summary.offPageChanged.length, "off-page trust label change", "off-page trust label changes")}`,
    );
  } else {
    parts.push("No off-page trust label changes");
  }

  if (summary.missing.length > 0) {
    parts.push(`${summary.missing.length} missing`);
  }
  if (summary.unavailable.length > 0) {
    parts.push(`${summary.unavailable.length} unavailable to verify`);
  }

  let message = `${parts.join(", ")}.`;
  if (summary.isOffline) {
    message += " Compared against saved offline results.";
  } else if (summary.isPartialRecovery) {
    message += " Partial recovery: some sources were not finished.";
  }
  return message;
}

/**
 * Compare complete before and after search snapshots using
 * `compareSelectionTrustChanges` and locate every selected result using
 * `summarizePagedSelection` so changed trust labels outside the visible page
 * are clearly separated from on-page matches, missing results, and results
 * that remain unverified during partial recovery.
 *
 * Never infers trust, modifies selection or scores, or invokes any load.
 */
export function reviewOffPageSelectionTrust(
  input: OffPageSelectionTrustReviewInput,
): OffPageSelectionTrustReviewSummary {
  const { previous, current } = input;
  const trustSummary = compareSelectionTrustChanges({
    previous,
    current,
    previousSelectedIds: input.previousSelectedIds,
  });

  const comparedIds = trustSummary.items.map((item) => item.id);
  const preservedSelectedIds = hasRows(current)
    ? [...(current.selectedIds ?? comparedIds)]
    : [...comparedIds];

  const previousRowById = hasRows(previous)
    ? indexFirstById(previous.rows)
    : new Map<string, ResultRow>();
  const currentRowById = hasRows(current)
    ? indexFirstById(current.rows)
    : new Map<string, ResultRow>();

  const previousPaged = hasRows(previous)
    ? summarizePagedSelection({
        text: previous.text,
        rows: previous.rows,
        skipped: previous.skipped,
        stateKind: previous.state,
        selectedIds: comparedIds,
        page: input.previousPage ?? input.page,
        pageSize: input.pageSize,
        beltNotice: previous.beltNotice,
      })
    : null;
  const previousDetailById = indexDetailsById(previousPaged);

  const skippedSources = hasRows(current)
    ? current.skipped.map((entry) => entry.source)
    : [];
  const pendingSources =
    current.state === "results" && current.pendingSources
      ? [...current.pendingSources]
      : [];
  const allSourcesFailed =
    current.state === "results" ? Boolean(current.allSourcesFailed) : false;
  const isPartialRecovery =
    skippedSources.length > 0 || pendingSources.length > 0 || allSourcesFailed;

  const pagedSummary = hasRows(current)
    ? summarizePagedSelection({
        text: current.text,
        rows: current.rows,
        skipped: current.skipped,
        stateKind: current.state,
        selectedIds: comparedIds,
        page: input.page,
        pageSize: input.pageSize,
        pendingSources:
          current.state === "results" ? current.pendingSources : undefined,
        unresolvedSelectionIds:
          current.state === "results"
            ? current.unresolvedSelectionIds
            : undefined,
        allSourcesFailed:
          current.state === "results" ? current.allSourcesFailed : undefined,
        beltNotice: current.beltNotice,
      })
    : null;

  const currentDetailById = indexDetailsById(pagedSummary);
  const missingIds = new Set(pagedSummary?.missingSelectedIds ?? []);

  const items: OffPageSelectionTrustReviewItem[] = trustSummary.items.map(
    (trustItem) => {
      const currentDetail = currentDetailById.get(trustItem.id);
      const previousDetail = previousDetailById.get(trustItem.id);
      const currentRow = currentRowById.get(trustItem.id);
      const previousRow = previousRowById.get(trustItem.id);

      let location: OffPageTrustLocation;
      if (currentDetail !== undefined) {
        location = currentDetail.onCurrentPage ? "on-page" : "off-page";
      } else if (!hasRows(current)) {
        location = "unavailable";
      } else if (missingIds.has(trustItem.id)) {
        location = "missing";
      } else if (isPartialRecovery) {
        location = "unavailable";
      } else {
        location = "missing";
      }

      const page = currentDetail?.page ?? null;
      const rowNumber = currentDetail?.rowNumber ?? null;
      const previousPage = previousDetail?.page ?? null;
      const previousRowNumber = previousDetail?.rowNumber ?? null;
      const movedPage =
        page !== null && previousPage !== null && page !== previousPage;
      const visibilityChanged =
        currentDetail !== undefined &&
        previousDetail !== undefined &&
        currentDetail.onCurrentPage !== previousDetail.onCurrentPage;

      return {
        id: trustItem.id,
        kind: trustItem.kind,
        name: trustItem.name,
        location,
        onCurrentPage: currentDetail?.onCurrentPage ?? false,
        page,
        rowNumber,
        previousPage,
        previousRowNumber,
        movedPage,
        visibilityChanged,
        duplicateName:
          currentDetail?.duplicateName ??
          previousDetail?.duplicateName ??
          false,
        displayLabel:
          currentDetail?.displayLabel ??
          previousDetail?.displayLabel ??
          `${trustItem.name} (${trustItem.kind}, ${formatProvider(trustItem.previousProvider)})`,
        previousProvider: trustItem.previousProvider,
        currentProvider: trustItem.currentProvider,
        previousSources: [...trustItem.previousSources],
        currentSources: [...trustItem.currentSources],
        previousTrust: trustItem.previousTrust,
        currentTrust: trustItem.currentTrust,
        trustStatus: trustItem.status,
        trustChanged: trustItem.status === "changed",
        scores: cloneScores(currentRow?.scores ?? previousRow?.scores),
        deletionConfirmed: false,
      };
    },
  );

  const onPageChanged = items.filter(
    (item) => item.location === "on-page" && item.trustChanged,
  );
  const offPageChanged = items.filter(
    (item) => item.location === "off-page" && item.trustChanged,
  );
  const offPageUnchanged = items.filter(
    (item) => item.location === "off-page" && !item.trustChanged,
  );
  const missing = items.filter((item) => item.location === "missing");
  const unavailable = items.filter((item) => item.location === "unavailable");
  const movedWithoutTrustChange = items.filter(
    (item) => (item.movedPage || item.visibilityChanged) && !item.trustChanged,
  );

  const partialSummary = {
    currentState: current.state,
    isOffline: current.state === "offline",
    isPartialRecovery,
    page: pagedSummary?.page ?? input.page ?? 1,
    pageSize: pagedSummary?.pageSize ?? input.pageSize ?? 5,
    totalPages: pagedSummary?.totalPages ?? 1,
    skippedSources,
    pendingSources,
    allSourcesFailed,
    preservedSelectedIds,
    trustSummary,
    pagedSummary,
    items,
    onPageChanged,
    offPageChanged,
    offPageUnchanged,
    missing,
    unavailable,
    movedWithoutTrustChange,
    hasOffPageTrustChanges: offPageChanged.length > 0,
    hasAnyTrustChanges: onPageChanged.length > 0 || offPageChanged.length > 0,
    hasUnverifiedResults: missing.length > 0 || unavailable.length > 0,
    trustInferred: false as const,
    selectionChanged: false as const,
    scoresChanged: false as const,
    loadInvoked: false as const,
  };

  return {
    ...partialSummary,
    announcement: buildAnnouncement(partialSummary),
  };
}

function renderItemContext(item: OffPageSelectionTrustReviewItem): ViewNode[] {
  const nodes: ViewNode[] = [
    el("dt", {}, "Result ID"),
    el("dd", {}, item.id),
    el("dt", {}, "Kind"),
    el("dd", {}, item.kind),
  ];

  if (item.page !== null && item.rowNumber !== null) {
    nodes.push(
      el("dt", {}, "Location"),
      el("dd", {}, `Page ${item.page}, row ${item.rowNumber}`),
    );
  } else if (item.location === "missing") {
    nodes.push(
      el("dt", {}, "Location"),
      el("dd", {}, "Not present in current results"),
    );
  } else {
    nodes.push(
      el("dt", {}, "Location"),
      el("dd", {}, "Unavailable during partial recovery"),
    );
  }

  if (
    item.location === "missing" ||
    item.location === "unavailable" ||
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
    item.location === "missing" ||
    item.location === "unavailable" ||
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
  items: readonly OffPageSelectionTrustReviewItem[],
  currentLabelText: (item: OffPageSelectionTrustReviewItem) => string,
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
          el("h4", {}, item.duplicateName ? item.displayLabel : item.name),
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

/**
 * Render the plain-text off-page selected trust review section for embedding
 * in a picker view. Returns `null` when there are no prior selections.
 */
export function offPageSelectionTrustReviewSection(
  summary: OffPageSelectionTrustReviewSummary,
): ViewNode | null {
  if (summary.items.length === 0) return null;

  const children: ViewNode[] = [
    el("h2", {}, "Off-page selected trust label changes"),
  ];

  const scopeNote = summary.isOffline
    ? " Compared against saved offline results."
    : summary.isPartialRecovery
      ? " Some sources are still pending or skipped."
      : "";

  if (
    summary.currentState === "loading" ||
    summary.currentState === "error" ||
    summary.currentState === "empty"
  ) {
    children.push(
      el(
        "p",
        {},
        "Refreshed search results are not available, so off-page trust labels could not be checked. Items are not confirmed deleted.",
      ),
      renderGroup(
        "off-page-trust-unavailable",
        "Unavailable to verify",
        summary.unavailable,
        () => "Unavailable (no refreshed results)",
      ),
    );
  } else {
    if (
      !summary.hasOffPageTrustChanges &&
      summary.missing.length === 0 &&
      summary.unavailable.length === 0
    ) {
      children.push(
        el(
          "p",
          {},
          `No off-page trust label changes on page ${summary.page} of ${summary.totalPages}.${scopeNote} Moving between pages or reordering does not count as a trust change.`,
        ),
      );
    } else {
      children.push(
        el(
          "p",
          {},
          `Viewing page ${summary.page} of ${summary.totalPages}: ${countLabel(summary.offPageChanged.length, "off-page trust label change", "off-page trust label changes")}, ${summary.missing.length} missing, ${summary.unavailable.length} unavailable to verify.${scopeNote} Labels are shown exactly as reported by sources.`,
        ),
      );
    }

    if (summary.offPageChanged.length > 0) {
      children.push(
        renderGroup(
          "off-page-trust-changed",
          "Changed trust labels on other pages",
          summary.offPageChanged,
          (item) => formatTrustLabel(item.currentTrust ?? ""),
        ),
      );
    }

    if (summary.missing.length > 0) {
      children.push(
        renderGroup(
          "off-page-trust-missing",
          "Missing from current results",
          summary.missing,
          () =>
            "Unavailable (not in current results; deletion is not confirmed)",
        ),
      );
    }

    if (summary.unavailable.length > 0) {
      children.push(
        renderGroup(
          "off-page-trust-unavailable",
          "Unavailable during partial recovery",
          summary.unavailable,
          () =>
            "Unavailable (source skipped or still pending; not confirmed missing)",
        ),
      );
    }
  }

  return el(
    "section",
    { "aria-label": "Off-page selected trust label changes" },
    ...children,
  );
}

/**
 * Compose `searchView(current)` with the off-page selected trust label review
 * section without changing selection, altering scores, inferring trust, or
 * loading any item.
 */
export function offPageSelectionTrustReviewView(
  input: OffPageSelectionTrustReviewInput,
): OffPageSelectionTrustReviewView {
  const summary = reviewOffPageSelectionTrust(input);
  const baseView = searchView(input.current);
  const section = offPageSelectionTrustReviewSection(summary);

  const view: PickerView = {
    title: baseView.title,
    body: section === null ? baseView.body : [...baseView.body, section],
    announcement:
      summary.announcement === null
        ? baseView.announcement
        : baseView.announcement === null
          ? summary.announcement
          : `${baseView.announcement} ${summary.announcement}`,
  };

  return { summary, section, view };
}
