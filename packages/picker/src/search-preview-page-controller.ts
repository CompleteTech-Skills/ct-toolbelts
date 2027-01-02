/** Compose search view, result selection, and preview return into PickerHandlers. */

import type { PickerHandlers } from "./picker-server.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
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
  beltView,
  type BeltViewInput,
  type BeltViewItem,
} from "./belt-view.ts";
import { pickerSelectionCostDelta } from "./picker-selection-cost-delta.ts";
import { describeScore } from "./score-warning.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
  type SearchPreviewReturnState,
} from "./search-preview-return.ts";
import {
  selectSearchResult,
  type ResolveSelectionResult,
  type ScorePreviewRequest,
  type ScorePreviewResult,
  type SearchSelectionSnapshot,
  type SelectionItemTarget,
} from "./search-result-selection.ts";
import { searchView, type ResultRow, type SearchState } from "./search-view.ts";

export type SearchPreviewPageControllerOptions = {
  /** Execute a search query and return the latest result snapshot. */
  search: (
    text: string,
    signal: AbortSignal,
  ) => Promise<SearchSelectionSnapshot>;
  /** Resolve a validated selection target into previewable items. */
  resolveItems: (
    target: SelectionItemTarget,
  ) => ResolveSelectionResult | Promise<ResolveSelectionResult>;
  /** Calculate a proposed load score for the resolved items. */
  previewScore: (
    request: ScorePreviewRequest,
  ) => ScorePreviewResult | Promise<ScorePreviewResult>;
  /** Optional starting snapshot from an injected result stream. */
  initialSnapshot?: SearchSelectionSnapshot;
  /** Optional deterministic request ID generator for previews. */
  nextRequestId?: () => string;
};

export type SearchPreviewPageController = PickerHandlers & {
  /** Apply a new snapshot pushed from an injected result stream. */
  receiveSnapshot(snapshot: SearchSelectionSnapshot): PickerUpdate;
  /** Inspect the current rendered view without mutating state. */
  currentView(): PickerView;
  /** Inspect the active search state. */
  currentSearchState(): SearchState;
  /** Whether a preview is currently open. */
  hasOpenPreview(): boolean;
  /** Abort any in-flight search query. */
  close(): void;
};

type ActivePreview = {
  snapshotText: string;
  target: SelectionItemTarget;
  beltInput: BeltViewInput;
  view: PickerView;
  snapshotUpdated: boolean;
  lastScorePreview: ScorePreviewResult | null;
  previousScorePreview: ScorePreviewResult | null;
};

const RETURN_ACTION = "return-to-results";
const SCORE_ITEMS_ACTION = "score-items";
const LOAD_ITEMS_ACTION = "load-items";

const PREVIEW_ONLY_NOTICE =
  "Preview only: loading is not performed here. Return to results to change your choice.";
const SNAPSHOT_CHANGED_CLOSE_NOTICE =
  "Results changed while the preview was open. Choose again from the updated results.";
const SNAPSHOT_CHANGED_IN_FLIGHT_NOTICE =
  "Results changed while opening the preview. Choose again from the updated results.";
const SNAPSHOT_UPDATED_OPEN_NOTICE =
  "Results updated while this preview is open. Return to results to review changes.";

function rowIdentity(row: ResultRow): string {
  return JSON.stringify([
    row.id,
    row.kind,
    row.name,
    row.provider,
    row.sources,
  ]);
}

function identitiesById(
  snapshot: SearchSelectionSnapshot,
): Map<string, string> {
  const map = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const row of snapshot.rows) {
    if (map.has(row.id)) {
      duplicates.add(row.id);
    } else {
      map.set(row.id, rowIdentity(row));
    }
  }
  for (const id of duplicates) {
    map.delete(id);
  }
  return map;
}

function targetStillMatchesSnapshot(
  target: SelectionItemTarget,
  snapshotText: string,
  snapshot: SearchSelectionSnapshot,
): boolean {
  if (snapshot.text !== snapshotText) return false;
  const identities = identitiesById(snapshot);

  if (target.kind === "belt") {
    return (
      snapshot.beltsById.has(target.id) &&
      identities.get(target.id) === rowIdentity(target.row)
    );
  }

  return target.rows.every(
    (row) =>
      snapshot.skillsById.has(row.id) &&
      identities.get(row.id) === rowIdentity(row),
  );
}

function singleValue(values: ActionValues, key: string): string | undefined {
  if (!Object.hasOwn(values, key)) return undefined;
  const list = values[key];
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  const value = list[0];
  return typeof value === "string" ? value : undefined;
}

function isUnavailable(item: BeltViewItem): boolean {
  return item.unavailable !== undefined && item.unavailable !== "";
}

function noticeNode(message: string): ViewNode {
  return el(
    "p",
    { class: "error", role: "alert", id: "picker-notice" },
    message,
  );
}

function withNotice(view: PickerView, message: string | null): PickerView {
  if (message === null || message === "") return view;
  return {
    title: view.title,
    body: [noticeNode(message), ...view.body],
    announcement: message,
  };
}

function renderPreviewView(
  preview: ActivePreview,
  message: string | null,
): PickerView {
  const backForm = actionForm(
    RETURN_ACTION,
    {},
    el(
      "button",
      { type: "submit", id: "return-to-results" },
      "Back to results",
    ),
  );
  const comparison =
    preview.previousScorePreview !== null && preview.lastScorePreview !== null
      ? [
          pickerSelectionCostDelta({
            current: preview.previousScorePreview,
            projected: preview.lastScorePreview,
            sectionLabel: "Preview score comparison",
            currentLabel: "Previous preview",
            projectedLabel: "Revised preview",
          }),
        ]
      : [];
  const body: ViewNode[] = [
    ...(message !== null && message !== "" ? [noticeNode(message)] : []),
    ...preview.view.body,
    ...comparison,
    backForm,
  ];
  return {
    title: preview.view.title,
    body,
    announcement:
      message !== null && message !== "" ? message : preview.view.announcement,
  };
}

function cloneScorePreviewResult(
  preview: ScorePreviewResult,
): ScorePreviewResult {
  return {
    score: structuredClone(preview.score),
    estimate: preview.estimate,
    personPresent: preview.personPresent,
    ...(preview.usageBasis === undefined
      ? {}
      : { usageBasis: preview.usageBasis }),
    ...(preview.contextBasis === undefined
      ? {}
      : { contextBasis: preview.contextBasis }),
    ...(preview.usageEstimate === undefined
      ? {}
      : { usageEstimate: preview.usageEstimate }),
    ...(preview.contextEstimate === undefined
      ? {}
      : { contextEstimate: preview.contextEstimate }),
  };
}

function cloneBeltItem(item: BeltViewItem): BeltViewItem {
  return {
    id: item.id,
    kind: item.kind,
    name: item.name,
    ...(item.description === undefined
      ? {}
      : { description: item.description }),
    provider: item.provider,
    trust: item.trust,
    tokens: item.tokens,
    ...(item.unavailable === undefined
      ? {}
      : { unavailable: item.unavailable }),
  };
}

function cloneBeltInput(input: BeltViewInput): BeltViewInput {
  return {
    requestId: input.requestId,
    name: input.name,
    ...(input.description === undefined
      ? {}
      : { description: input.description }),
    items: input.items.map(cloneBeltItem),
    warning: structuredClone(input.warning),
  };
}

function safeQueryErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== "") {
    return error.message;
  }
  return "Search could not be completed.";
}

/**
 * Create standalone PickerHandlers for search, result selection, load score
 * preview, and returning to the same results without loading any items.
 */
export function createSearchPreviewPageController(
  options: SearchPreviewPageControllerOptions,
): SearchPreviewPageController {
  let requestCounter = 0;
  const nextRequestId =
    options.nextRequestId ?? (() => `search-preview-${++requestCounter}`);

  let currentSnapshot: SearchSelectionSnapshot | null =
    options.initialSnapshot ?? null;
  let returnState: SearchPreviewReturnState | null =
    currentSnapshot === null ? null : startSearchPreviewReturn(currentSnapshot);
  let searchState: SearchState =
    currentSnapshot === null ? { state: "empty" } : currentSnapshot.state;
  let activePreview: ActivePreview | null = null;
  let notice: string | null = null;

  let latestQuerySeq = 0;
  let activeQueryAbort: AbortController | null = null;
  let latestSelectionSeq = 0;

  const abortActiveQuery = (): void => {
    const controller = activeQueryAbort;
    activeQueryAbort = null;
    controller?.abort();
  };

  const buildCurrentView = (): PickerView => {
    if (activePreview !== null) {
      return renderPreviewView(activePreview, notice);
    }
    return withNotice(searchView(searchState), notice);
  };

  const applySnapshot = (
    snapshot: SearchSelectionSnapshot,
    options?: { fromStream?: boolean },
  ): void => {
    currentSnapshot = snapshot;
    const nextReturnState =
      returnState === null
        ? startSearchPreviewReturn(snapshot)
        : updateSearchPreviewReturn(returnState, snapshot, {
            action: [RETURN_ACTION],
          });
    returnState = nextReturnState;
    searchState = returnToSearchResults(snapshot, nextReturnState);

    if (activePreview !== null) {
      if (
        !targetStillMatchesSnapshot(
          activePreview.target,
          activePreview.snapshotText,
          snapshot,
        )
      ) {
        activePreview = null;
        notice = SNAPSHOT_CHANGED_CLOSE_NOTICE;
        return;
      }
      if (options?.fromStream) {
        activePreview = {
          ...activePreview,
          snapshotUpdated: true,
        };
        notice = SNAPSHOT_UPDATED_OPEN_NOTICE;
      }
      return;
    }

    if (!options?.fromStream) {
      notice = null;
    }
  };

  const handleSearch = async (values: ActionValues): Promise<PickerUpdate> => {
    const rawText = singleValue(values, "text");
    if (rawText === undefined) {
      notice = "Enter a search query.";
      return renderUpdate(buildCurrentView());
    }

    const text = rawText.trim();
    if (text === "") {
      latestQuerySeq += 1;
      latestSelectionSeq += 1;
      abortActiveQuery();
      currentSnapshot = null;
      returnState = null;
      activePreview = null;
      notice = null;
      searchState = { state: "empty" };
      return renderUpdate(buildCurrentView());
    }

    const querySeq = ++latestQuerySeq;
    latestSelectionSeq += 1;
    abortActiveQuery();
    const controller = new AbortController();
    activeQueryAbort = controller;

    activePreview = null;
    notice = null;
    searchState = { state: "loading", text };

    try {
      const snapshot = await options.search(text, controller.signal);
      if (querySeq !== latestQuerySeq) {
        return renderUpdate(buildCurrentView());
      }
      if (activeQueryAbort === controller) {
        activeQueryAbort = null;
      }
      applySnapshot(snapshot, { fromStream: false });
      return renderUpdate(buildCurrentView());
    } catch (error) {
      if (querySeq !== latestQuerySeq) {
        return renderUpdate(buildCurrentView());
      }
      if (activeQueryAbort === controller) {
        activeQueryAbort = null;
      }
      currentSnapshot = null;
      returnState = null;
      activePreview = null;
      notice = null;
      searchState = {
        state: "error",
        text,
        message: safeQueryErrorMessage(error),
      };
      return renderUpdate(buildCurrentView());
    }
  };

  const handleSelect = async (values: ActionValues): Promise<PickerUpdate> => {
    if (currentSnapshot === null) {
      notice = "Run a search before selecting results.";
      return renderUpdate(buildCurrentView());
    }

    const snapshotAtStart = currentSnapshot;
    const querySeqAtStart = latestQuerySeq;
    const selectionSeq = ++latestSelectionSeq;
    const requestId = nextRequestId();

    let capturedScorePreview: ScorePreviewResult | null = null;
    const outcome = await selectSearchResult({
      requestId,
      values,
      snapshot: snapshotAtStart,
      resolveItems: options.resolveItems,
      previewScore: async (request) => {
        const result = await options.previewScore(request);
        capturedScorePreview = cloneScorePreviewResult(result);
        return result;
      },
    });

    if (
      querySeqAtStart !== latestQuerySeq ||
      selectionSeq !== latestSelectionSeq
    ) {
      return renderUpdate(buildCurrentView());
    }

    if (!outcome.ok) {
      notice = outcome.message;
      return renderUpdate(buildCurrentView());
    }

    if (currentSnapshot !== snapshotAtStart) {
      if (
        !targetStillMatchesSnapshot(
          outcome.target,
          snapshotAtStart.text,
          currentSnapshot,
        )
      ) {
        activePreview = null;
        notice = SNAPSHOT_CHANGED_IN_FLIGHT_NOTICE;
        return renderUpdate(buildCurrentView());
      }
    }

    const baseReturn =
      returnState === null
        ? startSearchPreviewReturn(currentSnapshot)
        : returnState;
    returnState = updateSearchPreviewReturn(
      baseReturn,
      currentSnapshot,
      values,
    );
    searchState = returnToSearchResults(currentSnapshot, returnState);

    const snapshotUpdated = currentSnapshot !== snapshotAtStart;
    activePreview = {
      snapshotText: snapshotAtStart.text,
      target: outcome.target,
      beltInput: cloneBeltInput(outcome.beltInput),
      view: outcome.view,
      snapshotUpdated,
      lastScorePreview: capturedScorePreview,
      previousScorePreview: null,
    };
    notice = snapshotUpdated ? SNAPSHOT_UPDATED_OPEN_NOTICE : null;
    return renderUpdate(buildCurrentView());
  };

  const handleScoreItems = async (
    values: ActionValues,
  ): Promise<PickerUpdate> => {
    if (activePreview === null) {
      notice = "No preview is open.";
      return renderUpdate(buildCurrentView());
    }

    const previewAtStart = activePreview;
    const submittedRequest = singleValue(values, "request");
    if (submittedRequest !== previewAtStart.beltInput.requestId) {
      notice =
        "This score request is out of date. Reopen or return to results.";
      return renderUpdate(buildCurrentView());
    }

    const rawItems = Object.hasOwn(values, "item") ? values.item : undefined;
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
      notice = "Select at least one available item to update the score.";
      return renderUpdate(buildCurrentView());
    }

    const itemsById = new Map<string, BeltViewItem>();
    for (const item of previewAtStart.beltInput.items) {
      itemsById.set(item.id, item);
    }

    const seen = new Set<string>();
    const selectedItems: BeltViewItem[] = [];
    for (const id of rawItems) {
      const item = itemsById.get(id);
      if (item === undefined) {
        notice = `Unknown item in score request: ${id}.`;
        return renderUpdate(buildCurrentView());
      }
      if (seen.has(id)) {
        notice = `Duplicate item in score request: ${id}.`;
        return renderUpdate(buildCurrentView());
      }
      if (isUnavailable(item)) {
        notice = `Unavailable item cannot be scored: ${item.name}.`;
        return renderUpdate(buildCurrentView());
      }
      seen.add(id);
      selectedItems.push(cloneBeltItem(item));
    }

    const selectionSeq = ++latestSelectionSeq;
    const querySeqAtStart = latestQuerySeq;
    const requestId = nextRequestId();

    let preview: ScorePreviewResult;
    try {
      preview = await options.previewScore({
        requestId,
        target: previewAtStart.target,
        items: selectedItems,
      });
    } catch {
      if (
        querySeqAtStart !== latestQuerySeq ||
        selectionSeq !== latestSelectionSeq ||
        activePreview !== previewAtStart
      ) {
        return renderUpdate(buildCurrentView());
      }
      notice = "Could not update load score preview.";
      return renderUpdate(buildCurrentView());
    }

    if (
      querySeqAtStart !== latestQuerySeq ||
      selectionSeq !== latestSelectionSeq ||
      activePreview !== previewAtStart
    ) {
      return renderUpdate(buildCurrentView());
    }

    const warning = describeScore(structuredClone(preview.score), {
      estimate: preview.estimate,
      personPresent: preview.personPresent,
      ...(preview.usageBasis === undefined
        ? {}
        : { usageBasis: preview.usageBasis }),
      ...(preview.contextBasis === undefined
        ? {}
        : { contextBasis: preview.contextBasis }),
      ...(preview.usageEstimate === undefined
        ? {}
        : { usageEstimate: preview.usageEstimate }),
      ...(preview.contextEstimate === undefined
        ? {}
        : { contextEstimate: preview.contextEstimate }),
    });

    const nextBeltInput: BeltViewInput = {
      requestId,
      name: previewAtStart.beltInput.name,
      ...(previewAtStart.beltInput.description === undefined
        ? {}
        : { description: previewAtStart.beltInput.description }),
      items: previewAtStart.beltInput.items.map(cloneBeltItem),
      warning,
    };

    activePreview = {
      ...previewAtStart,
      beltInput: nextBeltInput,
      view: beltView(nextBeltInput),
      lastScorePreview: cloneScorePreviewResult(preview),
      previousScorePreview: previewAtStart.lastScorePreview,
    };
    notice = previewAtStart.snapshotUpdated
      ? SNAPSHOT_UPDATED_OPEN_NOTICE
      : null;
    return renderUpdate(buildCurrentView());
  };

  const handleLoadItems = async (): Promise<PickerUpdate> => {
    if (activePreview === null) {
      notice = "No preview is open.";
      return renderUpdate(buildCurrentView());
    }
    notice = PREVIEW_ONLY_NOTICE;
    return renderUpdate(buildCurrentView());
  };

  const handleReturn = async (): Promise<PickerUpdate> => {
    latestSelectionSeq += 1;
    activePreview = null;
    notice = null;
    if (currentSnapshot !== null) {
      const nextReturn =
        returnState === null
          ? startSearchPreviewReturn(currentSnapshot)
          : updateSearchPreviewReturn(returnState, currentSnapshot, {
              action: [RETURN_ACTION],
            });
      returnState = nextReturn;
      searchState = returnToSearchResults(currentSnapshot, nextReturn);
    }
    return renderUpdate(buildCurrentView());
  };

  return {
    page: async () => renderPage(buildCurrentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      search: handleSearch,
      "pick-items": handleSelect,
      "view-belt": handleSelect,
      [SCORE_ITEMS_ACTION]: handleScoreItems,
      [LOAD_ITEMS_ACTION]: handleLoadItems,
      [RETURN_ACTION]: handleReturn,
    },
    receiveSnapshot(snapshot: SearchSelectionSnapshot): PickerUpdate {
      applySnapshot(snapshot, { fromStream: true });
      return renderUpdate(buildCurrentView());
    },
    currentView: buildCurrentView,
    currentSearchState: () => searchState,
    hasOpenPreview: () => activePreview !== null,
    close(): void {
      latestQuerySeq += 1;
      latestSelectionSeq += 1;
      abortActiveQuery();
    },
  };
}
