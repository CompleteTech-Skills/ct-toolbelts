import type { PickerHandlers } from "./picker-server.ts";
import {
  selectSearchResult,
  type ScorePreviewRequest,
  type ResolveSelectionResult,
  type ScorePreviewResult,
  type SelectionItemTarget,
  type SearchSelectionSnapshot,
} from "./search-result-selection.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
  type SearchPreviewReturnState,
} from "./search-preview-return.ts";
import { searchView, type SearchState } from "./search-view.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const SEARCH_PICKER_BACK_ACTION = "search-picker-back";

export type SearchPickerActionLoopOptions = {
  search: (
    text: string,
  ) => SearchSelectionSnapshot | Promise<SearchSelectionSnapshot>;
  resolveItems: (
    target: SelectionItemTarget,
  ) => ResolveSelectionResult | Promise<ResolveSelectionResult>;
  previewScore: (
    request: ScorePreviewRequest,
  ) => ScorePreviewResult | Promise<ScorePreviewResult>;
  requestId?: () => string;
};

export type SearchPickerActionLoop = PickerHandlers & {
  currentView(): PickerView;
  currentSnapshot(): SearchSelectionSnapshot | null;
};

function singleValue(values: ActionValues, key: string): string | undefined {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return undefined;
  }
  const raw = values[key];
  if (!Array.isArray(raw) || raw.length !== 1) return undefined;
  const value = raw[0];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function backForm() {
  return actionForm(
    SEARCH_PICKER_BACK_ACTION,
    {},
    el("button", { type: "submit" }, "Back to search results"),
  );
}

function withNotice(view: PickerView, message: string): PickerView {
  return {
    title: view.title,
    body: [el("p", { class: "error" }, message), ...view.body],
    announcement: message,
  };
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

/** Connect rendered search controls to injected search and preview functions. */
export function createSearchPickerActionLoop(
  options: SearchPickerActionLoopOptions,
): SearchPickerActionLoop {
  let snapshot: SearchSelectionSnapshot | null = null;
  let state: SearchState = { state: "empty" };
  let previewView: PickerView | null = null;
  let searchNotice: string | null = null;
  let returnState: SearchPreviewReturnState | null = null;
  let searchRevision = 0;
  let selectionRevision = 0;
  let requestSequence = 0;

  const currentView = (): PickerView => {
    if (previewView !== null) return previewView;
    const view = searchView(state);
    return searchNotice === null ? view : withNotice(view, searchNotice);
  };

  const actions: PickerHandlers["actions"] = {
    search: async (values) => {
      const text = singleValue(values, "text");
      if (text === undefined || text.length > 200) {
        searchRevision += 1;
        snapshot = null;
        returnState = null;
        searchNotice = null;
        state = {
          state: "error",
          text: text ?? "",
          message: "Enter a search term of 1 to 200 characters.",
        };
        previewView = null;
        return renderUpdate(currentView());
      }

      const revision = ++searchRevision;
      snapshot = null;
      previewView = null;
      searchNotice = null;
      returnState = null;
      state = { state: "loading", text };
      try {
        const result = await options.search(text);
        if (revision !== searchRevision) return renderUpdate(currentView());
        if (result.text !== text) {
          throw new Error("Search returned results for a different query.");
        }
        snapshot = result;
        state = result.state;
        searchNotice = null;
        returnState = startSearchPreviewReturn(result);
      } catch (error) {
        if (revision !== searchRevision) return renderUpdate(currentView());
        snapshot = null;
        returnState = null;
        state = {
          state: "error",
          text,
          message: error instanceof Error ? error.message : "Search failed.",
        };
      }
      return renderUpdate(currentView());
    },

    "pick-items": async (values) => select(values),
    "view-belt": async (values) => select(values),

    [SEARCH_PICKER_BACK_ACTION]: async () => {
      selectionRevision += 1;
      if (snapshot === null || returnState === null) {
        previewView = null;
        return renderUpdate(currentView());
      }
      state = returnToSearchResults(snapshot, returnState);
      previewView = null;
      return renderUpdate(currentView());
    },
  };

  async function select(values: ActionValues) {
    if (snapshot === null || returnState === null) {
      state = {
        state: "error",
        text: "",
        message: "Search before choosing a result.",
      };
      previewView = null;
      searchNotice = null;
      return renderUpdate(currentView());
    }
    const revision = searchRevision;
    const selection = ++selectionRevision;
    returnState = updateSearchPreviewReturn(returnState, snapshot, values);
    const nextId =
      options.requestId?.() ?? `search-preview-${++requestSequence}`;
    const outcome = await selectSearchResult({
      requestId: nextId,
      values,
      snapshot,
      resolveItems: options.resolveItems,
      previewScore: options.previewScore,
    });
    if (revision !== searchRevision || selection !== selectionRevision) {
      return renderUpdate(currentView());
    }
    if (!outcome.ok) {
      state = returnToSearchResults(snapshot, returnState);
      searchNotice = outcome.message;
      previewView = null;
      return renderUpdate(currentView());
    }
    searchNotice = null;
    previewView = {
      ...outcome.view,
      body: [
        ...outcome.view.body.flatMap((node) => {
          const kept = previewOnly(node);
          return kept === null ? [] : [kept];
        }),
        backForm(),
      ],
    };
    return renderUpdate(previewView);
  }

  return {
    page: async () => renderPage(currentView()),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions,
    currentView,
    currentSnapshot: () => snapshot,
  };
}
