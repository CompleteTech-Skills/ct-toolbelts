import {
  summarizeSelectionRowRanges,
  type SelectionRowRangeSummary,
} from "./picker-selection-row-ranges.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  returnToSearchResults,
  type SearchPreviewReturnState,
} from "./search-preview-return.ts";
import type { SearchSelectionSnapshot } from "./search-result-selection.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";
import type { SkippedSource } from "../../core/src/parallel-search.ts";

export const OFF_PAGE_REVIEW_ACTION = "review-off-page-selection";
export const RETURN_FROM_OFF_PAGE_ACTION = "return-to-results";
export const SELECTION_PAGE_PREV_ACTION = "selection-page-prev";
export const SELECTION_PAGE_NEXT_ACTION = "selection-page-next";
export const SELECTION_SUMMARY_REGION_ID = "paged-selection-summary";
export const SELECTION_SUMMARY_COUNTS_ID = "paged-selection-counts";
export const OFF_PAGE_LIST_ID = "off-page-selected-list";
export const HEADING_FOCUS_TARGET_ID = "heading";

const DEFAULT_PAGE_SIZE = 5;

export type SelectionItemDetail = {
  readonly id: string;
  readonly name: string;
  readonly kind: ResultRow["kind"];
  readonly provider: string | null;
  readonly sources: readonly string[];
  readonly page: number;
  readonly rowNumber: number;
  readonly onCurrentPage: boolean;
  readonly duplicateName: boolean;
  readonly displayLabel: string;
};

export type SelectionIdentityDiff = {
  readonly added: readonly SelectionItemDetail[];
  readonly removed: readonly SelectionItemDetail[];
  readonly removedMissingIds: readonly string[];
  readonly countChanged: boolean;
  readonly identitiesChanged: boolean;
  readonly sameCountDifferentIdentities: boolean;
};

export type PagedSelectionSnapshot = {
  readonly page: number;
  readonly pageSize: number;
  readonly totalPages: number;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly pageRows: readonly ResultRow[];
  readonly totalSelectedCount: number;
  readonly onPageSelectedCount: number;
  readonly offPageSelectedCount: number;
  readonly onPageSelected: readonly SelectionItemDetail[];
  readonly offPageSelected: readonly SelectionItemDetail[];
  readonly missingSelectedIds: readonly string[];
  readonly verificationNotice: string | null;
  readonly removedDuringRefresh: readonly SelectionItemDetail[];
  readonly hasPartialPageSelection: boolean;
  readonly summaryText: string;
  readonly pageRangeSummary: SelectionRowRangeSummary;
  readonly diff: SelectionIdentityDiff;
  readonly announcement: string | null;
};

export type PagedSelectionFocusTarget = {
  readonly id: string;
  readonly kind: "control" | "heading";
  readonly reason: string;
};

export type PagedSelectionState = {
  readonly mode: "results" | "off-page-review";
  readonly text: string;
  readonly page: number;
  readonly pageSize: number;
  readonly view: PickerView;
  readonly update: PickerUpdate;
  readonly pageHtml: string;
  readonly summary: PagedSelectionSnapshot;
  readonly focusTarget: PagedSelectionFocusTarget;
  readonly version: string;
};

export type PagedSelectionActionResult = {
  readonly handled: boolean;
  readonly state: PagedSelectionState;
  readonly reason?: string;
};

export type PagedSelectionOptions = {
  readonly text: string;
  readonly rows: readonly ResultRow[];
  readonly skipped?: readonly SkippedSource[];
  readonly stateKind?: "results" | "offline";
  readonly selectedIds?: readonly string[];
  readonly page?: number;
  readonly pageSize?: number;
  readonly previousSelectedIds?: readonly string[];
  readonly previousRows?: readonly ResultRow[];
  readonly beltNotice?: string;
  readonly unresolvedSelectionIds?: readonly string[];
  readonly pendingSources?: readonly string[];
  readonly allSourcesFailed?: boolean;
};

type IndexedRow = {
  readonly row: ResultRow;
  readonly index: number;
  readonly rowNumber: number;
  readonly page: number;
};

function countWord(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function normalizePageSize(pageSize: number | undefined): number {
  if (pageSize === undefined || !Number.isFinite(pageSize) || pageSize < 1) {
    return DEFAULT_PAGE_SIZE;
  }
  return Math.floor(pageSize);
}

function clampPage(page: number | undefined, totalPages: number): number {
  if (page === undefined || !Number.isFinite(page) || page < 1) {
    return 1;
  }
  return Math.min(Math.floor(page), Math.max(1, totalPages));
}

function uniqueIds(ids: readonly string[] | undefined): string[] {
  if (ids === undefined) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

// Keep these fields in sync with resultIdentity in search-preview-return.
function sameIdentity(
  a: SelectionItemDetail,
  b: SelectionItemDetail | ResultRow,
): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.name === b.name &&
    a.provider === b.provider &&
    a.sources.length === b.sources.length &&
    a.sources.every((source, i) => source === b.sources[i])
  );
}

function resolvedItems(summary: PagedSelectionSnapshot): SelectionItemDetail[] {
  return [...summary.onPageSelected, ...summary.offPageSelected];
}

function buildNameCounts(rows: readonly ResultRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (row.kind === "belt") continue;
    counts.set(row.name, (counts.get(row.name) ?? 0) + 1);
  }
  return counts;
}

function indexSelectableRows(
  rows: readonly ResultRow[],
  pageSize: number,
): Map<string, IndexedRow> {
  const indexed = new Map<string, IndexedRow>();
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    if (row.kind === "belt") continue;
    if (!indexed.has(row.id)) {
      indexed.set(row.id, {
        row,
        index,
        rowNumber: (index % pageSize) + 1,
        page: Math.floor(index / pageSize) + 1,
      });
    }
  }
  return indexed;
}

function formatDisplayLabel(entry: IndexedRow, duplicateName: boolean): string {
  const provider = entry.row.provider ?? "Provider not known";
  if (!duplicateName) {
    return `${entry.row.name} (${entry.row.kind}, ${provider})`;
  }
  return `${entry.row.name} (${entry.row.kind}, ${provider}, page ${entry.page}, row ${entry.rowNumber}, id ${entry.row.id})`;
}

function toDetail(
  entry: IndexedRow,
  currentPage: number,
  nameCounts: ReadonlyMap<string, number>,
): SelectionItemDetail {
  const duplicateName = (nameCounts.get(entry.row.name) ?? 0) > 1;
  return {
    id: entry.row.id,
    name: entry.row.name,
    kind: entry.row.kind,
    provider: entry.row.provider,
    sources: [...entry.row.sources],
    page: entry.page,
    rowNumber: entry.rowNumber,
    onCurrentPage: entry.page === currentPage,
    duplicateName,
    displayLabel: formatDisplayLabel(entry, duplicateName),
  };
}

function verificationNotice(
  options: PagedSelectionOptions,
  ids: readonly string[],
): string | null {
  if (ids.length === 0) return null;
  const parts = [`Selected items could not be checked: ${ids.join(", ")}.`];
  if (options.pendingSources?.length) {
    parts.push(`Still searching: ${options.pendingSources.join(", ")}.`);
  }
  if (options.skipped?.length) {
    parts.push(
      `Skipped sources: ${options.skipped.map((entry) => entry.source).join(", ")}.`,
    );
  }
  return parts.join(" ");
}

function buildPageState(
  options: PagedSelectionOptions,
  rows: readonly ResultRow[],
  selectedIds: readonly string[],
  missingSelectedIds: readonly string[],
): Extract<SearchState, { state: "results" | "offline" }> {
  const common = {
    text: options.text,
    rows,
    selectedIds,
    skipped: options.skipped ?? [],
    beltNotice: options.beltNotice,
  };
  if (options.stateKind === "offline") return { state: "offline", ...common };
  return {
    state: "results",
    ...common,
    allSourcesFailed: options.allSourcesFailed,
    pendingSources: options.pendingSources,
    unresolvedSelectionIds: missingSelectedIds,
  };
}

function pageRanges(
  state: ReturnType<typeof buildPageState>,
): SelectionRowRangeSummary {
  if (
    state.state !== "results" ||
    !state.allSourcesFailed ||
    !state.skipped.length
  ) {
    return summarizeSelectionRowRanges(state);
  }
  // The shared range helper treats any skipped source as a partial result.
  const range = summarizeSelectionRowRanges({ ...state, skipped: [] });
  const status = "All sources failed.";
  const visual = range.visual;
  return {
    ...range,
    skippedCount: state.skipped.length,
    spoken: `${status} ${range.spoken}`,
    visual:
      typeof visual === "string"
        ? `${status} ${visual}`
        : {
            ...visual,
            children: [
              ...visual.children.slice(0, 1),
              el("p", {}, status),
              ...visual.children.slice(1),
            ],
          },
  };
}

function previousSelections(
  options: PagedSelectionOptions,
  pageSize: number,
): SelectionItemDetail[] {
  const rows = options.previousRows ?? options.rows;
  const page = clampPage(options.page, Math.ceil(rows.length / pageSize));
  const indexed = indexSelectableRows(rows, pageSize);
  const counts = buildNameCounts(rows);
  return uniqueIds(options.previousSelectedIds).flatMap((id) => {
    const entry = indexed.get(id);
    return entry ? [toDetail(entry, page, counts)] : [];
  });
}

function changedItems(
  items: readonly SelectionItemDetail[],
  other: readonly SelectionItemDetail[],
): SelectionItemDetail[] {
  const byId = new Map(other.map((item) => [item.id, item]));
  const labels = new Set(other.map((item) => item.displayLabel));
  return items.flatMap((item) => {
    const match = byId.get(item.id);
    if (match && sameIdentity(item, match)) return [];
    if (!labels.has(item.displayLabel)) return [item];
    // Distinct rows can each have a unique name in their own snapshot.
    const detail =
      match?.displayLabel === item.displayLabel
        ? `id ${item.id}, sources: ${item.sources.join(", ") || "none"}`
        : `id ${item.id}`;
    return [{ ...item, displayLabel: `${item.displayLabel} (${detail})` }];
  });
}

function selectionDiff(
  before: readonly SelectionItemDetail[] | undefined,
  selected: readonly SelectionItemDetail[],
): SelectionIdentityDiff {
  const added = before ? changedItems(selected, before) : [];
  const removed = before ? changedItems(before, selected) : [];
  const countChanged =
    before !== undefined && before.length !== selected.length;
  const identitiesChanged = added.length > 0 || removed.length > 0;
  return {
    added,
    removed,
    // Both sides contain resolved rows only. Absent requests have their own notice.
    removedMissingIds: [],
    countChanged,
    identitiesChanged,
    sameCountDifferentIdentities: !countChanged && identitiesChanged,
  };
}

function pageMovements(
  before: readonly SelectionItemDetail[],
  selected: readonly SelectionItemDetail[],
): string[] {
  const previous = new Map(before.map((item) => [item.id, item]));
  const ontoPage: SelectionItemDetail[] = [];
  const offPage: SelectionItemDetail[] = [];
  for (const item of selected) {
    const old = previous.get(item.id);
    if (
      !old ||
      old.onCurrentPage === item.onCurrentPage ||
      !sameIdentity(old, item)
    ) {
      continue;
    }
    (item.onCurrentPage ? ontoPage : offPage).push(item);
  }
  const messages: string[] = [];
  if (ontoPage.length) {
    messages.push(`Moved onto this page: ${joinLabels(ontoPage)}.`);
  }
  if (offPage.length) {
    messages.push(`Moved off this page: ${joinLabels(offPage)}.`);
  }
  return messages;
}

function joinLabels(details: readonly SelectionItemDetail[]): string {
  return details.map((item) => item.displayLabel).join(", ");
}

/**
 * Summarize paged search selection state, distinguishing on-page checks from
 * total selections across all pages and detecting identity changes even when
 * the selection count stays constant.
 */
export function summarizePagedSelection(
  options: PagedSelectionOptions,
): PagedSelectionSnapshot {
  return summarize(options);
}

function summarize(
  options: PagedSelectionOptions,
  previous?: PagedSelectionSnapshot,
  submittedIds: readonly string[] = [],
): PagedSelectionSnapshot {
  const pageSize = normalizePageSize(options.pageSize);
  const totalPages = Math.max(1, Math.ceil(options.rows.length / pageSize));
  const page = clampPage(options.page, totalPages);
  const startIndex = (page - 1) * pageSize;
  const endIndex = Math.min(options.rows.length, startIndex + pageSize);
  const pageRows = options.rows.slice(startIndex, endIndex);

  const selectedIds = uniqueIds(options.selectedIds);
  const indexed = indexSelectableRows(options.rows, pageSize);
  const nameCounts = buildNameCounts(options.rows);

  const onPageSelected: SelectionItemDetail[] = [];
  const offPageSelected: SelectionItemDetail[] = [];
  const absentIds = selectedIds.filter((id) => !indexed.has(id));
  // An explicit list (including []) accounts for sources with more pages.
  const canInferMissing =
    options.unresolvedSelectionIds === undefined &&
    !options.pendingSources?.length &&
    !options.skipped?.length &&
    !options.allSourcesFailed;
  const missingSelectedIds = canInferMissing
    ? absentIds
    : uniqueIds(options.unresolvedSelectionIds).filter(
        (id) => !indexed.has(id),
      );
  const missing = new Set(missingSelectedIds);
  // Failed preview checks can explain a change, but must never become requests.
  const unchecked = new Set<string>();
  if (!canInferMissing) {
    for (const id of [...absentIds, ...submittedIds]) {
      if (!indexed.has(id) && !missing.has(id)) unchecked.add(id);
    }
  }
  const notice = verificationNotice(options, [...unchecked]);

  for (const id of selectedIds) {
    const entry = indexed.get(id);
    if (!entry) continue;
    const detail = toDetail(entry, page, nameCounts);
    (detail.onCurrentPage ? onPageSelected : offPageSelected).push(detail);
  }

  const selected = [...onPageSelected, ...offPageSelected];
  const pageRangeSummary = pageRanges(
    buildPageState(
      options,
      pageRows,
      selected.map((item) => item.id),
      missingSelectedIds,
    ),
  );
  const totalSelectedCount = selected.length;
  const onPageSelectedCount = onPageSelected.length;
  const offPageSelectedCount = offPageSelected.length;
  const hasPartialPageSelection = offPageSelectedCount > 0;

  const before = previous
    ? resolvedItems(previous)
    : options.previousSelectedIds !== undefined
      ? previousSelections(options, pageSize)
      : undefined;
  const diff = selectionDiff(before, selected);
  const { added, removed, identitiesChanged, sameCountDifferentIdentities } =
    diff;
  const removedDuringRefresh = removed.filter((item) => {
    const row = indexed.get(item.id)?.row;
    return row
      ? !sameIdentity(item, row)
      : missing.has(item.id) || canInferMissing;
  });

  const counts =
    `${onPageSelectedCount} selected on this page; ${totalSelectedCount} selected across all pages` +
    (offPageSelectedCount ? ` (${offPageSelectedCount} off this page).` : ".");
  const status: string[] = [];
  if (
    options.stateKind !== "offline" &&
    options.allSourcesFailed &&
    options.skipped?.length
  ) {
    status.push("All sources failed.");
  }
  if (missingSelectedIds.length) {
    status.push(
      `${countWord(missingSelectedIds.length, "selected item is", "selected items are")} no longer in the results.`,
    );
  }
  if (notice) status.push(notice);
  const summaryText = [counts, ...status].join(" ");

  let announcement: string | null = null;
  if (!before) {
    announcement = `Page ${page} of ${totalPages}. ${summaryText}`;
    if (offPageSelectedCount) {
      announcement +=
        " Use Review off-page selection to inspect off-page names.";
    }
  } else if (identitiesChanged) {
    const parts = sameCountDifferentIdentities
      ? [
          `Selection updated: count unchanged (${totalSelectedCount} selected across all pages; ${onPageSelectedCount} on this page, ${offPageSelectedCount} off this page).`,
          ...status,
        ]
      : [`Selection updated. ${summaryText}`];
    if (added.length) parts.push(`Added ${joinLabels(added)}.`);
    const unavailable = new Set(
      sameCountDifferentIdentities ? [] : removedDuringRefresh,
    );
    if (unavailable.size) {
      parts.push(`No longer in results: ${joinLabels(removedDuringRefresh)}.`);
    }
    const deselected = removed.filter(
      (item) => !unavailable.has(item) && !unchecked.has(item.id),
    );
    if (deselected.length) parts.push(`Removed ${joinLabels(deselected)}.`);
    announcement = parts.join(" ");
  } else if (
    notice !== (previous?.verificationNotice ?? null) ||
    missingSelectedIds.some(
      (id) => !previous?.missingSelectedIds.includes(id),
    ) ||
    (options.allSourcesFailed && summaryText !== previous?.summaryText)
  ) {
    announcement = summaryText;
  }

  if (before) {
    const moves = pageMovements(before, selected);
    if (moves.length) {
      announcement = [announcement ?? summaryText, ...moves].join(" ");
    }
  }

  return {
    page,
    pageSize,
    totalPages,
    startIndex,
    endIndex,
    pageRows,
    totalSelectedCount,
    onPageSelectedCount,
    offPageSelectedCount,
    onPageSelected,
    offPageSelected,
    missingSelectedIds,
    verificationNotice: notice,
    removedDuringRefresh,
    hasPartialPageSelection,
    summaryText,
    pageRangeSummary,
    diff,
    announcement,
  };
}

function singleFormValue(
  values: ActionValues,
  key: string,
): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const raw = values[key];
  if (!Array.isArray(raw) || raw.length !== 1) return undefined;
  return typeof raw[0] === "string" ? raw[0] : undefined;
}

function buildSummarySection(
  summary: PagedSelectionSnapshot,
  version: string,
): ViewNode {
  const children: ViewNode[] = [
    el("h2", {}, "Selection across pages"),
    el("p", { id: SELECTION_SUMMARY_COUNTS_ID }, summary.summaryText),
  ];

  if (summary.offPageSelectedCount > 0) {
    children.push(
      actionForm(
        OFF_PAGE_REVIEW_ACTION,
        { version },
        el(
          "button",
          {
            type: "submit",
            id: OFF_PAGE_REVIEW_ACTION,
            "aria-describedby": SELECTION_SUMMARY_COUNTS_ID,
          },
          `Review off-page selection (${summary.offPageSelectedCount})`,
        ),
      ),
    );
  }

  if (summary.totalPages > 1) {
    children.push(
      el(
        "p",
        { id: "selection-page-status" },
        `Page ${summary.page} of ${summary.totalPages}.`,
      ),
    );
    if (summary.page > 1) {
      children.push(
        actionForm(
          SELECTION_PAGE_PREV_ACTION,
          { version },
          el(
            "button",
            { type: "submit", id: SELECTION_PAGE_PREV_ACTION },
            "Previous page",
          ),
        ),
      );
    }
    if (summary.page < summary.totalPages) {
      children.push(
        actionForm(
          SELECTION_PAGE_NEXT_ACTION,
          { version },
          el(
            "button",
            { type: "submit", id: SELECTION_PAGE_NEXT_ACTION },
            "Next page",
          ),
        ),
      );
    }
  }

  if (summary.removedDuringRefresh.length > 0) {
    children.push(
      el(
        "p",
        { class: "error", id: "selection-removed-notice" },
        `No longer in results: ${joinLabels(summary.removedDuringRefresh)}.`,
      ),
    );
  }

  return el(
    "section",
    {
      id: SELECTION_SUMMARY_REGION_ID,
      "aria-label": "Selection across pages",
    },
    ...children,
  );
}

function buildOffPageReviewView(
  summary: PagedSelectionSnapshot,
  version: string,
): PickerView {
  const description = `Showing ${countWord(summary.offPageSelectedCount, "off-page selected item", "off-page selected items")}. ${summary.onPageSelectedCount} selected on page ${summary.page}; ${summary.totalSelectedCount} selected across all pages.`;
  const items = summary.offPageSelected.map((item) =>
    el(
      "li",
      { "data-off-page-id": item.id },
      el("strong", {}, item.name),
      ` — ${item.kind}, ${item.provider ?? "Provider not known"}, page ${item.page}, row ${item.rowNumber}`,
      item.duplicateName ? ` (id: ${item.id})` : "",
    ),
  );

  const body: ViewNode[] = [
    el("h2", {}, "Off-page selected results"),
    el("p", { id: "off-page-review-summary" }, description),
    el(
      "ol",
      { id: OFF_PAGE_LIST_ID, "aria-label": "Off-page selected results" },
      ...items,
    ),
  ];

  if (summary.verificationNotice) {
    body.push(el("p", {}, summary.verificationNotice));
  }
  if (summary.missingSelectedIds.length > 0) {
    body.push(
      el(
        "p",
        { class: "error", id: "off-page-missing-notice" },
        `Selected items no longer in results: ${summary.missingSelectedIds.join(", ")}.`,
      ),
    );
  }

  body.push(
    actionForm(
      RETURN_FROM_OFF_PAGE_ACTION,
      { version },
      el(
        "button",
        { type: "submit", id: RETURN_FROM_OFF_PAGE_ACTION },
        `Return to page ${summary.page} results`,
      ),
    ),
  );

  return {
    title: "Off-page selected results",
    body,
    announcement: [description, summary.verificationNotice]
      .filter(Boolean)
      .join(" "),
  };
}

function buildResultsView(
  options: PagedSelectionOptions,
  summary: PagedSelectionSnapshot,
  version: string,
): PickerView {
  const onPageIds = summary.onPageSelected.map((item) => item.id);
  const pageState = buildPageState(
    options,
    summary.pageRows,
    onPageIds,
    summary.missingSelectedIds,
  );
  const baseView = searchView(pageState);
  // Keep editable checks in the shared search view. Only selections outside
  // this page need hidden fields, so unchecking a visible item still works.
  const hidden = summary.offPageSelected.map(({ id }) =>
    el("input", { type: "hidden", name: "item", value: id }),
  );
  const body = baseView.body.map((node) => {
    if (typeof node === "string") return node;
    if (node.attrs.id === "selection-summary") {
      return el(
        "section",
        node.attrs,
        el("h2", {}, "Selected results on this page"),
        ...(onPageIds.length
          ? node.children.slice(1)
          : [
              el(
                "p",
                {},
                "No individual results selected on this page (0 skills, 0 tools).",
              ),
            ]),
      );
    }
    if (node.attrs.id === "pick-items-form") {
      return { ...node, children: [...node.children, ...hidden] };
    }
    return node;
  });
  // The shared search form is absent on a page containing only belts.
  if (hidden.length && !summary.pageRows.some((row) => row.kind !== "belt")) {
    const form = actionForm(
      "pick-items",
      {},
      ...hidden,
      el(
        "button",
        { type: "submit", id: "pick-items-submit" },
        "Choose selected",
      ),
    );
    body.push({ ...form, attrs: { id: "pick-items-form" } });
  }

  return {
    title: baseView.title,
    body: [
      buildSummarySection(summary, version),
      summary.pageRangeSummary.visual,
      ...body,
    ],
    announcement: summary.announcement,
  };
}

function hasControl(nodes: readonly ViewNode[], id: string): boolean {
  return nodes.some(
    (node) =>
      typeof node !== "string" &&
      !node.attrs.hidden &&
      !node.attrs.disabled &&
      (node.attrs.id === id || hasControl(node.children, id)),
  );
}

// Callers can reuse mutable search rows and source lists between updates.
function snapshotOptions(input: PagedSelectionOptions): PagedSelectionOptions {
  return {
    ...input,
    rows: structuredClone(input.rows),
    skipped: structuredClone(input.skipped ?? []),
    pendingSources: input.pendingSources?.slice(),
    unresolvedSelectionIds: input.unresolvedSelectionIds?.slice(),
  };
}

/**
 * Manage paged search selection feedback, off-page name review, return
 * navigation without losing checked rows, and score-preview reconciliation.
 */
export function createPagedSelectionController(initial: PagedSelectionOptions) {
  let options = snapshotOptions(initial);
  let lastResults: PagedSelectionSnapshot | undefined;
  // Retain identity evidence while a requested row is temporarily absent.
  const requested = new Map<string, SelectionItemDetail>();
  let revision = 0;

  function render(
    nextOptions: PagedSelectionOptions,
    nextMode: "results" | "off-page-review",
    focusTarget: PagedSelectionFocusTarget,
    announcementOverride?: string | null,
    summary = summarizePagedSelection(nextOptions),
  ): PagedSelectionState {
    const version = String(revision + 1);
    const effectiveMode =
      nextMode === "off-page-review" && summary.offPageSelectedCount === 0
        ? "results"
        : nextMode;
    if (effectiveMode !== nextMode) {
      announcementOverride = `Returned to page ${summary.page} of ${summary.totalPages} in the results. No off-page selections remain. ${summary.announcement ?? summary.summaryText}`;
    }
    const rawView =
      effectiveMode === "off-page-review"
        ? buildOffPageReviewView(summary, version)
        : buildResultsView(nextOptions, summary, version);
    const view: PickerView =
      announcementOverride === undefined
        ? rawView
        : { ...rawView, announcement: announcementOverride };

    options = {
      ...nextOptions,
      page: summary.page,
      pageSize: summary.pageSize,
      selectedIds: uniqueIds(nextOptions.selectedIds),
    };
    const selected = new Set(options.selectedIds);
    for (const id of requested.keys()) {
      if (!selected.has(id)) requested.delete(id);
    }
    for (const item of resolvedItems(summary)) requested.set(item.id, item);
    lastResults = summary;
    return present(effectiveMode, view, summary, focusTarget);
  }

  function present(
    mode: PagedSelectionState["mode"],
    view: PickerView,
    summary: PagedSelectionSnapshot,
    focusTarget: PagedSelectionFocusTarget,
  ): PagedSelectionState {
    if (
      focusTarget.kind === "control" &&
      !hasControl(view.body, focusTarget.id)
    ) {
      focusTarget = {
        id: HEADING_FOCUS_TARGET_ID,
        kind: "heading",
        reason: "The previous control is no longer available.",
      };
    }

    return {
      mode,
      text: options.text,
      page: summary.page,
      pageSize: summary.pageSize,
      view,
      update: renderUpdate(view),
      pageHtml: renderPage(view),
      // Keep page rows and identity evidence private across navigation.
      summary: structuredClone(summary),
      focusTarget,
      version: String(++revision),
    };
  }

  let current = render(options, "results", {
    id: HEADING_FOCUS_TARGET_ID,
    kind: "heading",
    reason: "Initial paged search results view.",
  });

  function update(next: PagedSelectionOptions): PagedSelectionState {
    const summary = summarize(next, lastResults);
    current = render(
      next,
      current.mode,
      current.focusTarget,
      summary.announcement,
      summary,
    );
    return current;
  }

  return {
    get state(): PagedSelectionState {
      return current;
    },

    handle(values: ActionValues): PagedSelectionActionResult {
      if (
        Object.keys(values).length !== 2 ||
        !Object.hasOwn(values, "action") ||
        !Object.hasOwn(values, "version")
      ) {
        return {
          handled: false,
          state: current,
          reason: "Invalid action form fields.",
        };
      }
      const action = singleFormValue(values, "action");
      const version = singleFormValue(values, "version");
      if (action === undefined || version !== current.version) {
        return {
          handled: false,
          state: current,
          reason: "Stale or invalid view version.",
        };
      }

      if (action === OFF_PAGE_REVIEW_ACTION) {
        if (current.mode !== "results") {
          return {
            handled: false,
            state: current,
            reason: "Already reviewing off-page selection.",
          };
        }
        if (current.summary.offPageSelectedCount === 0) {
          return {
            handled: false,
            state: current,
            reason: "No off-page selected items to review.",
          };
        }
        current = render(
          {
            ...options,
            previousSelectedIds: undefined,
            previousRows: undefined,
          },
          "off-page-review",
          {
            id: RETURN_FROM_OFF_PAGE_ACTION,
            kind: "control",
            reason:
              "Moved to off-page selected results review; return control is available for keyboard navigation.",
          },
        );
        return { handled: true, state: current };
      }

      if (action === RETURN_FROM_OFF_PAGE_ACTION) {
        if (current.mode !== "off-page-review") {
          return {
            handled: false,
            state: current,
            reason: "Not currently reviewing off-page selection.",
          };
        }
        const canFocusReviewButton = current.summary.offPageSelectedCount > 0;
        current = render(
          {
            ...options,
            previousSelectedIds: undefined,
            previousRows: undefined,
          },
          "results",
          canFocusReviewButton
            ? {
                id: OFF_PAGE_REVIEW_ACTION,
                kind: "control",
                reason: "Returned to search results with checked rows kept.",
              }
            : {
                id: HEADING_FOCUS_TARGET_ID,
                kind: "heading",
                reason: "Returned to search results.",
              },
          `Returned to page ${current.page} of ${current.summary.totalPages}. ${current.summary.summaryText}`,
        );
        return { handled: true, state: current };
      }

      if (
        action === SELECTION_PAGE_PREV_ACTION ||
        action === SELECTION_PAGE_NEXT_ACTION
      ) {
        if (current.mode !== "results") {
          return {
            handled: false,
            state: current,
            reason: "Cannot change pages during off-page review.",
          };
        }
        const targetPage =
          action === SELECTION_PAGE_PREV_ACTION
            ? current.page - 1
            : current.page + 1;
        if (targetPage < 1 || targetPage > current.summary.totalPages) {
          return {
            handled: false,
            state: current,
            reason: "Requested page is out of bounds.",
          };
        }
        current = render(
          {
            ...options,
            page: targetPage,
            previousSelectedIds: undefined,
            previousRows: undefined,
          },
          "results",
          {
            id: HEADING_FOCUS_TARGET_ID,
            kind: "heading",
            reason: "Moved to another results page with checked rows kept.",
          },
        );
        return { handled: true, state: current };
      }

      return {
        handled: false,
        state: current,
        reason: `Unknown action: ${action}.`,
      };
    },

    updateSelection(nextSelectedIds: readonly string[]): PagedSelectionState {
      if (!lastResults) return current;
      const selected = new Set(nextSelectedIds);
      return update({
        ...options,
        selectedIds: [...selected],
        unresolvedSelectionIds: options.unresolvedSelectionIds?.filter((id) =>
          selected.has(id),
        ),
      });
    },

    refresh(next: PagedSelectionOptions): PagedSelectionState {
      const rows = new Map(next.rows.map((row) => [row.id, row]));
      const selectedIds =
        next.selectedIds ??
        options.selectedIds?.filter((id) => {
          const old = requested.get(id);
          const row = rows.get(id);
          return !old || !row || sameIdentity(old, row);
        });
      return update({
        ...snapshotOptions(next),
        page: next.page ?? options.page,
        pageSize: next.pageSize ?? options.pageSize,
        selectedIds,
      });
    },

    returnFromScorePreview(
      snapshot: SearchSelectionSnapshot,
      previewReturn: SearchPreviewReturnState,
    ): PagedSelectionState {
      const results = returnToSearchResults(snapshot, previewReturn);
      if (results.state !== "results" && results.state !== "offline") {
        // There are no pages or editable checks until a result set arrives.
        options = { text: snapshot.text, rows: [], pageSize: options.pageSize };
        requested.clear();
        lastResults = undefined;
        const view = searchView(results);
        const pageRangeSummary = summarizeSelectionRowRanges(results);
        current = present(
          "results",
          view,
          {
            ...summarizePagedSelection(options),
            pageRangeSummary,
            summaryText: view.announcement ?? pageRangeSummary.spoken,
            announcement: view.announcement,
          },
          {
            id: HEADING_FOCUS_TARGET_ID,
            kind: "heading",
            reason: "Returned from score preview to search.",
          },
        );
        return current;
      }
      const nextOptions = snapshotOptions({
        ...results,
        stateKind: results.state,
        page: options.page,
        pageSize: options.pageSize,
      });
      const nextSummary = summarize(
        nextOptions,
        lastResults,
        previewReturn.text === snapshot.text
          ? previewReturn.picks.map((pick) => pick.id)
          : [],
      );
      let announcement =
        nextSummary.announcement === null
          ? `Returned from score preview to page ${nextSummary.page} of ${nextSummary.totalPages}. ${nextSummary.summaryText}`
          : `Returned from score preview. ${nextSummary.announcement}`;
      const accountedFor = new Set([
        ...(results.selectedIds ?? []),
        ...nextSummary.removedDuringRefresh.map((item) => item.id),
      ]);
      const discarded = previewReturn.picks.filter(
        (pick) => !accountedFor.has(pick.id),
      );
      if (discarded.length) {
        announcement += ` Preview selections could not be restored: ${discarded.map((pick) => pick.id).join(", ")}.`;
      }
      const focusTarget: PagedSelectionFocusTarget =
        nextSummary.offPageSelectedCount > 0
          ? {
              id: OFF_PAGE_REVIEW_ACTION,
              kind: "control",
              reason:
                "Returned from score preview with off-page selections kept.",
            }
          : {
              id: HEADING_FOCUS_TARGET_ID,
              kind: "heading",
              reason: "Returned from score preview to search results.",
            };
      current = render(
        nextOptions,
        "results",
        focusTarget,
        announcement,
        nextSummary,
      );
      return current;
    },
  };
}
