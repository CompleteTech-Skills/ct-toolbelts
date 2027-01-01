/**
 * Standalone picker controller composing local description find with score
 * preview return. Restores the query, match position, and checked identities
 * independently using only supplied results and scores.
 */

import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
  type SearchPreviewReturnState,
} from "./search-preview-return.ts";
import {
  DESCRIPTION_FIND_ACTION,
  DESCRIPTION_FIND_NEXT_ACTION,
  DESCRIPTION_FIND_PREV_ACTION,
  DESCRIPTION_FIND_RETURN_ACTION,
  createDescriptionFindState,
  readDescriptionFindAction,
  refreshDescriptionFind,
  searchResultDescriptionFindView,
  type DescriptionFindMatch,
  type DescriptionFindState,
} from "./search-result-description-find.ts";
import type { SearchSelectionSnapshot } from "./search-result-selection.ts";
import type { SearchState } from "./search-view.ts";

export const RETURN_TO_DESCRIPTION_MATCH_ACTION = "return-to-description-match";

const INVALID_VALUE = Symbol("invalid action value");

export type ReturnToDescriptionMatchMode = "results" | "preview";

export type ReturnToDescriptionMatchOptions = {
  readonly contextGraphemes?: number;
};

export type ReturnToDescriptionMatchActionOptions = {
  readonly previewView?: PickerView;
  readonly nextSnapshot?: SearchSelectionSnapshot;
};

export type ReturnToDescriptionMatchState = {
  readonly mode: ReturnToDescriptionMatchMode;
  readonly snapshot: SearchSelectionSnapshot;
  readonly searchState: SearchState;
  readonly descriptionFind: DescriptionFindState;
  readonly previewReturn: SearchPreviewReturnState;
  readonly activeMatch: DescriptionFindMatch | null;
  readonly previewView: PickerView | null;
};

export type ReturnToDescriptionMatchOutcome =
  | {
      readonly status: "updated";
      readonly state: ReturnToDescriptionMatchState;
      readonly view: PickerView;
    }
  | {
      readonly status: "preview";
      readonly state: ReturnToDescriptionMatchState;
      readonly view: PickerView;
    }
  | {
      readonly status: "returned";
      readonly state: ReturnToDescriptionMatchState;
      readonly view: PickerView;
      readonly targetResultId?: string;
      readonly targetResultIndex?: number;
    }
  | {
      readonly status: "dropped";
      readonly state: ReturnToDescriptionMatchState;
      readonly view: PickerView;
    }
  | {
      readonly status: "unavailable";
      readonly state: ReturnToDescriptionMatchState;
      readonly view: PickerView;
    }
  | {
      readonly status: "invalid";
      readonly state: ReturnToDescriptionMatchState;
      readonly view: PickerView;
    };

export type ReturnToDescriptionMatchController = {
  currentState(): ReturnToDescriptionMatchState;
  currentView(): PickerView;
  openScorePreview(
    previewView: PickerView,
    selectionValues?: ActionValues,
  ): ReturnToDescriptionMatchOutcome;
  returnFromScorePreview(
    nextSnapshot?: SearchSelectionSnapshot,
  ): ReturnToDescriptionMatchOutcome;
  updateSnapshot(
    nextSnapshot: SearchSelectionSnapshot,
  ): ReturnToDescriptionMatchOutcome;
  handleAction(
    values: ActionValues,
    options?: ReturnToDescriptionMatchActionOptions,
  ): ReturnToDescriptionMatchOutcome;
};

function isRecord(value: unknown): value is ActionValues {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function singleAction(
  values: ActionValues,
): string | null | typeof INVALID_VALUE {
  if (!Object.hasOwn(values, "action")) return null;
  const raw = values.action;
  if (!Array.isArray(raw) || raw.length !== 1 || typeof raw[0] !== "string") {
    return INVALID_VALUE;
  }
  return raw[0];
}

function activeMatchOf(
  descriptionFind: DescriptionFindState,
): DescriptionFindMatch | null {
  if (descriptionFind.activeMatchIndex === null) return null;
  return descriptionFind.matches[descriptionFind.activeMatchIndex] ?? null;
}

function selectedIdsOf(searchState: SearchState): readonly string[] {
  if (
    (searchState.state !== "results" && searchState.state !== "offline") ||
    !searchState.selectedIds
  ) {
    return Object.freeze([]);
  }
  return Object.freeze([...searchState.selectedIds]);
}

function previewOnly(node: ViewNode): ViewNode | null {
  if (typeof node === "string") return node;
  if (
    node.tag === "button" &&
    node.attrs.name === "action" &&
    (node.attrs.value === "load-items" || node.attrs.value === "score-items")
  ) {
    return null;
  }
  return {
    ...node,
    children: node.children.flatMap((child) => {
      const kept = previewOnly(child);
      return kept === null ? [] : [kept];
    }),
  };
}

function buildPreviewView(supplied: PickerView): PickerView {
  const body = supplied.body.flatMap((node) => {
    const kept = previewOnly(node);
    return kept === null ? [] : [kept];
  });
  body.push(
    actionForm(
      RETURN_TO_DESCRIPTION_MATCH_ACTION,
      {},
      el(
        "button",
        { type: "submit", id: "return-to-description-match" },
        "Back to search results",
      ),
    ),
  );
  return Object.freeze({
    title: supplied.title,
    body: Object.freeze(body),
    announcement: supplied.announcement,
  });
}

function withNotice(view: PickerView, message: string): PickerView {
  return Object.freeze({
    title: view.title,
    body: Object.freeze([
      el("p", { class: "notice", role: "status" }, message),
      ...view.body,
    ]),
    announcement: message,
  });
}

/**
 * Create a standalone controller that keeps description-find state (query and
 * active match) and preview-return state (checked identities) independent when
 * previewing a selection's score and returning to search results.
 */
export function createReturnToDescriptionMatchController(
  initialSnapshot: SearchSelectionSnapshot,
  options?: ReturnToDescriptionMatchOptions,
): ReturnToDescriptionMatchController {
  const findOptions =
    options?.contextGraphemes === undefined
      ? undefined
      : { contextGraphemes: options.contextGraphemes };

  let mode: ReturnToDescriptionMatchMode = "results";
  let snapshot = initialSnapshot;
  let previewReturn = startSearchPreviewReturn(initialSnapshot);
  let searchState = returnToSearchResults(initialSnapshot, previewReturn);
  let descriptionFind = createDescriptionFindState(searchState);
  let activePreviewView: PickerView | null = null;

  const currentState = (): ReturnToDescriptionMatchState =>
    Object.freeze({
      mode,
      snapshot,
      searchState,
      descriptionFind,
      previewReturn,
      activeMatch: activeMatchOf(descriptionFind),
      previewView: activePreviewView,
    });

  const currentView = (): PickerView => {
    if (mode === "preview" && activePreviewView !== null) {
      return activePreviewView;
    }
    return searchResultDescriptionFindView(searchState, descriptionFind);
  };

  const reconcileWithSnapshot = (
    nextSnapshot: SearchSelectionSnapshot,
  ): void => {
    snapshot = nextSnapshot;
    previewReturn = updateSearchPreviewReturn(previewReturn, nextSnapshot, {
      action: [RETURN_TO_DESCRIPTION_MATCH_ACTION],
    });
    searchState = returnToSearchResults(nextSnapshot, previewReturn);
    descriptionFind = refreshDescriptionFind(
      descriptionFind,
      searchState,
      findOptions,
    );
  };

  const openScorePreview = (
    suppliedPreviewView: PickerView,
    selectionValues?: ActionValues,
  ): ReturnToDescriptionMatchOutcome => {
    if (selectionValues !== undefined && !isRecord(selectionValues)) {
      return {
        status: "invalid",
        state: currentState(),
        view: withNotice(currentView(), "The submitted action is not valid."),
      };
    }

    if (selectionValues !== undefined) {
      previewReturn = updateSearchPreviewReturn(
        previewReturn,
        snapshot,
        selectionValues,
      );
      searchState = returnToSearchResults(snapshot, previewReturn);
      descriptionFind = Object.freeze({
        ...descriptionFind,
        selectedIds: selectedIdsOf(searchState),
      });
    }

    activePreviewView = buildPreviewView(suppliedPreviewView);
    mode = "preview";
    return {
      status: "preview",
      state: currentState(),
      view: activePreviewView,
    };
  };

  const returnFromScorePreview = (
    nextSnapshot?: SearchSelectionSnapshot,
  ): ReturnToDescriptionMatchOutcome => {
    if (nextSnapshot !== undefined) {
      reconcileWithSnapshot(nextSnapshot);
    } else {
      previewReturn = updateSearchPreviewReturn(previewReturn, snapshot, {
        action: [RETURN_TO_DESCRIPTION_MATCH_ACTION],
      });
      searchState = returnToSearchResults(snapshot, previewReturn);
      descriptionFind = refreshDescriptionFind(
        descriptionFind,
        searchState,
        findOptions,
      );
    }

    mode = "results";
    activePreviewView = null;
    const view = searchResultDescriptionFindView(searchState, descriptionFind);
    return {
      status: descriptionFind.droppedMatch ? "dropped" : "returned",
      state: currentState(),
      view,
    };
  };

  const updateSnapshot = (
    nextSnapshot: SearchSelectionSnapshot,
  ): ReturnToDescriptionMatchOutcome => {
    reconcileWithSnapshot(nextSnapshot);
    const view = currentView();
    return {
      status: descriptionFind.droppedMatch ? "dropped" : "updated",
      state: currentState(),
      view,
    };
  };

  const handleAction = (
    values: ActionValues,
    actionOptions?: ReturnToDescriptionMatchActionOptions,
  ): ReturnToDescriptionMatchOutcome => {
    if (!isRecord(values)) {
      return {
        status: "invalid",
        state: currentState(),
        view: withNotice(currentView(), "The submitted action is not valid."),
      };
    }

    const action = singleAction(values);
    if (action === INVALID_VALUE || action === null) {
      return {
        status: "invalid",
        state: currentState(),
        view: withNotice(currentView(), "The submitted action is not valid."),
      };
    }

    if (action === RETURN_TO_DESCRIPTION_MATCH_ACTION) {
      return returnFromScorePreview(actionOptions?.nextSnapshot);
    }

    if (action === "pick-items" || action === "view-belt") {
      if (actionOptions?.previewView !== undefined) {
        if (actionOptions.nextSnapshot !== undefined) {
          reconcileWithSnapshot(actionOptions.nextSnapshot);
        }
        return openScorePreview(actionOptions.previewView, values);
      }

      if (actionOptions?.nextSnapshot !== undefined) {
        snapshot = actionOptions.nextSnapshot;
      }
      previewReturn = updateSearchPreviewReturn(
        previewReturn,
        snapshot,
        values,
      );
      searchState = returnToSearchResults(snapshot, previewReturn);
      descriptionFind =
        actionOptions?.nextSnapshot !== undefined
          ? refreshDescriptionFind(descriptionFind, searchState, findOptions)
          : Object.freeze({
              ...descriptionFind,
              selectedIds: selectedIdsOf(searchState),
            });

      return {
        status: descriptionFind.droppedMatch ? "dropped" : "updated",
        state: currentState(),
        view: currentView(),
      };
    }

    if (
      action === DESCRIPTION_FIND_ACTION ||
      action === DESCRIPTION_FIND_PREV_ACTION ||
      action === DESCRIPTION_FIND_NEXT_ACTION ||
      action === DESCRIPTION_FIND_RETURN_ACTION
    ) {
      if (actionOptions?.nextSnapshot !== undefined) {
        reconcileWithSnapshot(actionOptions.nextSnapshot);
      }
      const result = readDescriptionFindAction(
        values,
        descriptionFind,
        searchState,
        findOptions,
      );
      if (result.status === "invalid") {
        return {
          status: "invalid",
          state: currentState(),
          view: withNotice(
            currentView(),
            result.state.notice ?? "The submitted action is not valid.",
          ),
        };
      }
      descriptionFind = result.state;
      mode = "results";
      activePreviewView = null;
      if (result.status === "returned") {
        return {
          status: "returned",
          state: currentState(),
          view: result.view,
          targetResultId: result.targetResultId,
          targetResultIndex: result.targetResultIndex,
        };
      }
      return {
        status: result.status,
        state: currentState(),
        view: result.view,
      };
    }

    return {
      status: "invalid",
      state: currentState(),
      view: withNotice(currentView(), "The submitted action is not valid."),
    };
  };

  return {
    currentState,
    currentView,
    openScorePreview,
    returnFromScorePreview,
    updateSnapshot,
    handleAction,
  };
}
