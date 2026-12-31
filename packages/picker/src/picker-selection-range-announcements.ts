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

function sameIdSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  for (const id of b) {
    if (!setA.has(id)) return false;
  }
  return true;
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
        rowNumber: index + 1,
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

function buildSummaryText(
  onPageCount: number,
  totalCount: number,
  offPageCount: number,
  missingCount: number,
): string {
  const base =
    offPageCount > 0
      ? `${onPageCount} selected on this page; ${totalCount} selected across all pages (${offPageCount} off this page).`
      : `${onPageCount} selected on this page; ${totalCount} selected across all pages.`;
  if (missingCount === 0) return base;
  return `${base} ${countWord(missingCount, "selected item is", "selected items are")} no longer in the results.`;
}

function buildPageState(
  options: PagedSelectionOptions,
  pageRows: readonly ResultRow[],
  selectedOnPageIds: readonly string[],
  missingSelectedIds: readonly string[],
): SearchState {
  const skipped = options.skipped ?? [];
  const unresolved = uniqueIds([
    ...(options.unresolvedSelectionIds ?? []),
    ...missingSelectedIds,
  ]);
  if (options.stateKind === "offline") {
    return {
      state: "offline",
      text: options.text,
      rows: pageRows,
      skipped,
      selectedIds: selectedOnPageIds,
      ...(options.beltNotice === undefined
        ? {}
        : { beltNotice: options.beltNotice }),
    };
  }
  return {
    state: "results",
    text: options.text,
    rows: pageRows,
    skipped,
    selectedIds: selectedOnPageIds,
    ...(options.allSourcesFailed === undefined
      ? {}
      : { allSourcesFailed: options.allSourcesFailed }),
    ...(options.pendingSources === undefined
      ? {}
      : { pendingSources: options.pendingSources }),
    ...(unresolved.length === 0 ? {} : { unresolvedSelectionIds: unresolved }),
    ...(options.beltNotice === undefined
      ? {}
      : { beltNotice: options.beltNotice }),
  };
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
  const missingSelectedIds: string[] = [];

  for (const id of selectedIds) {
    const entry = indexed.get(id);
    if (entry === undefined) {
      missingSelectedIds.push(id);
      continue;
    }
    const detail = toDetail(entry, page, nameCounts);
    if (detail.onCurrentPage) {
      onPageSelected.push(detail);
    } else {
      offPageSelected.push(detail);
    }
  }

  const onPageIds = onPageSelected.map((item) => item.id);
  const pageState = buildPageState(
    options,
    pageRows,
    onPageIds,
    missingSelectedIds,
  );
  const pageRangeSummary = summarizeSelectionRowRanges(pageState);

  const totalSelectedCount = onPageSelected.length + offPageSelected.length;
  const onPageSelectedCount = onPageSelected.length;
  const offPageSelectedCount = offPageSelected.length;
  const hasPartialPageSelection = offPageSelectedCount > 0;

  const hasPrevious = options.previousSelectedIds !== undefined;
  const previousIds = uniqueIds(options.previousSelectedIds);
  const previousIndexed =
    options.previousRows !== undefined
      ? indexSelectableRows(options.previousRows, pageSize)
      : indexed;
  const previousNameCounts =
    options.previousRows !== undefined
      ? buildNameCounts(options.previousRows)
      : nameCounts;

  const effectiveSelectedIds = [
    ...onPageSelected.map((item) => item.id),
    ...offPageSelected.map((item) => item.id),
  ];

  const added: SelectionItemDetail[] = [];
  const removed: SelectionItemDetail[] = [];
  const removedMissingIds: string[] = [];
  const removedDuringRefresh: SelectionItemDetail[] = [];

  if (hasPrevious) {
    const prevSet = new Set(previousIds);
    const currSet = new Set(effectiveSelectedIds);

    for (const id of effectiveSelectedIds) {
      if (!prevSet.has(id)) {
        const entry = indexed.get(id);
        if (entry !== undefined) {
          added.push(toDetail(entry, page, nameCounts));
        }
      }
    }

    for (const id of previousIds) {
      if (!currSet.has(id)) {
        const prevEntry = previousIndexed.get(id);
        if (prevEntry !== undefined) {
          const detail = toDetail(prevEntry, page, previousNameCounts);
          removed.push(detail);
          if (!indexed.has(id)) {
            removedDuringRefresh.push(detail);
          }
        } else {
          removedMissingIds.push(id);
        }
      }
    }
  }

  const countChanged =
    hasPrevious && previousIds.length !== effectiveSelectedIds.length;
  const identitiesChanged =
    hasPrevious && !sameIdSet(previousIds, effectiveSelectedIds);
  const sameCountDifferentIdentities =
    hasPrevious && !countChanged && identitiesChanged;

  const diff: SelectionIdentityDiff = {
    added,
    removed,
    removedMissingIds,
    countChanged,
    identitiesChanged,
    sameCountDifferentIdentities,
  };

  const summaryText = buildSummaryText(
    onPageSelectedCount,
    totalSelectedCount,
    offPageSelectedCount,
    missingSelectedIds.length,
  );

  let announcement: string | null;
  if (!hasPrevious) {
    announcement =
      offPageSelectedCount > 0
        ? `Page ${page} of ${totalPages}. ${summaryText} Use Review off-page selection to inspect off-page names.`
        : `Page ${page} of ${totalPages}. ${summaryText}`;
  } else if (sameCountDifferentIdentities) {
    const parts = [
      `Selection updated: count unchanged (${totalSelectedCount} selected across all pages; ${onPageSelectedCount} on this page, ${offPageSelectedCount} off this page).`,
    ];
    if (added.length > 0) {
      parts.push(`Added ${joinLabels(added)}.`);
    }
    if (removed.length > 0) {
      parts.push(`Removed ${joinLabels(removed)}.`);
    }
    if (removedMissingIds.length > 0) {
      parts.push(`Removed missing ids: ${removedMissingIds.join(", ")}.`);
    }
    announcement = parts.join(" ");
  } else if (identitiesChanged) {
    const parts = [`Selection updated. ${summaryText}`];
    if (added.length > 0) {
      parts.push(`Added ${joinLabels(added)}.`);
    }
    if (removedDuringRefresh.length > 0) {
      parts.push(`No longer in results: ${joinLabels(removedDuringRefresh)}.`);
    } else if (removed.length > 0) {
      parts.push(`Removed ${joinLabels(removed)}.`);
    }
    if (removedMissingIds.length > 0) {
      parts.push(`No longer in results: ${removedMissingIds.join(", ")}.`);
    }
    announcement = parts.join(" ");
  } else if (missingSelectedIds.length > 0) {
    announcement = summaryText;
  } else {
    announcement = null;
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
    announcement: description,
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

  return {
    title: baseView.title,
    body: [
      buildSummarySection(summary, version),
      summary.pageRangeSummary.visual,
      ...baseView.body,
    ],
    announcement: summary.announcement,
  };
}

/**
 * Manage paged search selection feedback, off-page name review, return
 * navigation without losing checked rows, and score-preview reconciliation.
 */
export function createPagedSelectionController(initial: PagedSelectionOptions) {
  let options: PagedSelectionOptions = {
    ...initial,
    rows: [...initial.rows],
    skipped: [...(initial.skipped ?? [])],
    selectedIds: uniqueIds(initial.selectedIds),
    pageSize: normalizePageSize(initial.pageSize),
  };
  let mode: "results" | "off-page-review" = "results";
  let revision = 0;

  function render(
    nextOptions: PagedSelectionOptions,
    nextMode: "results" | "off-page-review",
    focusTarget: PagedSelectionFocusTarget,
    announcementOverride?: string | null,
  ): PagedSelectionState {
    const version = String(++revision);
    const summary = summarizePagedSelection(nextOptions);
    const effectiveMode =
      nextMode === "off-page-review" && summary.offPageSelectedCount === 0
        ? "results"
        : nextMode;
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
    mode = effectiveMode;

    return {
      mode,
      text: options.text,
      page: summary.page,
      pageSize: summary.pageSize,
      view,
      update: renderUpdate(view),
      pageHtml: renderPage(view),
      summary,
      focusTarget,
      version,
    };
  }

  let current = render(options, "results", {
    id: HEADING_FOCUS_TARGET_ID,
    kind: "heading",
    reason: "Initial paged search results view.",
  });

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
      const next = {
        ...options,
        selectedIds: uniqueIds(nextSelectedIds),
        previousSelectedIds: uniqueIds(options.selectedIds),
        previousRows: options.rows,
      };
      const nextSummary = summarizePagedSelection(next);
      const nextMode =
        mode === "off-page-review" && nextSummary.offPageSelectedCount === 0
          ? "results"
          : mode;
      const focusTarget: PagedSelectionFocusTarget =
        nextMode === "results" && mode === "off-page-review"
          ? {
              id: HEADING_FOCUS_TARGET_ID,
              kind: "heading",
              reason:
                "No off-page selected items remain after selection update.",
            }
          : current.focusTarget;
      current = render(
        next,
        nextMode,
        focusTarget,
        nextMode === "off-page-review" ? nextSummary.announcement : undefined,
      );
      return current;
    },

    refresh(
      next: Omit<PagedSelectionOptions, "selectedIds"> & {
        readonly selectedIds?: readonly string[];
      },
    ): PagedSelectionState {
      const prevIds = uniqueIds(options.selectedIds);
      const prevRows = options.rows;
      const merged: PagedSelectionOptions = {
        ...next,
        rows: [...next.rows],
        skipped: [...(next.skipped ?? [])],
        page: next.page ?? options.page,
        pageSize: normalizePageSize(next.pageSize ?? options.pageSize),
        selectedIds:
          next.selectedIds === undefined
            ? prevIds
            : uniqueIds(next.selectedIds),
        previousSelectedIds: prevIds,
        previousRows: prevRows,
      };
      const nextSummary = summarizePagedSelection(merged);
      const nextMode =
        mode === "off-page-review" && nextSummary.offPageSelectedCount === 0
          ? "results"
          : mode;
      const focusTarget: PagedSelectionFocusTarget =
        nextMode === "results" && mode === "off-page-review"
          ? {
              id: HEADING_FOCUS_TARGET_ID,
              kind: "heading",
              reason: "No off-page selected items remain after refresh.",
            }
          : current.focusTarget;
      current = render(merged, nextMode, focusTarget);
      return current;
    },

    returnFromScorePreview(
      snapshot: SearchSelectionSnapshot,
      previewReturn: SearchPreviewReturnState,
    ): PagedSelectionState {
      const returnedState = returnToSearchResults(snapshot, previewReturn);
      const reconciledIds =
        returnedState.state === "results" || returnedState.state === "offline"
          ? uniqueIds(returnedState.selectedIds)
          : [];
      const prevIds = uniqueIds([
        ...(options.selectedIds ?? []),
        ...previewReturn.picks.map((pick) => pick.id),
      ]);
      const prevRows = options.rows;
      const nextOptions: PagedSelectionOptions = {
        text: snapshot.text,
        rows: [...snapshot.rows],
        skipped: [...snapshot.skipped],
        stateKind: returnedState.state === "offline" ? "offline" : "results",
        page: options.page,
        pageSize: options.pageSize,
        selectedIds: reconciledIds,
        previousSelectedIds: prevIds,
        previousRows: prevRows,
      };
      const nextSummary = summarizePagedSelection(nextOptions);
      const announcement =
        nextSummary.announcement === null
          ? `Returned from score preview to page ${nextSummary.page} of ${nextSummary.totalPages}. ${nextSummary.summaryText}`
          : `Returned from score preview. ${nextSummary.announcement}`;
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
      current = render(nextOptions, "results", focusTarget, announcement);
      return current;
    },
  };
}
