/**
 * Read-only picker controller connecting exact notice version search to the
 * unread changes review and return-to-list flow.
 */

import {
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  OPEN_CHANGE_COMPARISON_ACTION,
  refreshNoticeUnreadChanges,
  RETURN_TO_CHANGE_LIST_ACTION,
  type NoticeUnreadChangeInput,
  type NoticeUnreadChangeReturnState,
  type ResolvedUnreadChange,
} from "./notice-unread-change-return.ts";
import {
  applyNoticeVersionFindAction,
  FIND_NOTICE_VERSION_ACTION,
  findNoticeVersions,
  type NoticeVersionFindResult,
} from "./notice-version-find.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  actionForm,
  el,
  PICKER_SCRIPT,
  PICKER_STYLE,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export {
  FIND_NOTICE_VERSION_ACTION,
  OPEN_CHANGE_COMPARISON_ACTION,
  RETURN_TO_CHANGE_LIST_ACTION,
};

export const CLEAR_NOTICE_VERSION_FIND_ACTION = "clear-notice-version-find";
export const STEP_NOTICE_FIND_PREVIOUS_ACTION = "step-notice-find-previous";
export const STEP_NOTICE_FIND_NEXT_ACTION = "step-notice-find-next";

export type NoticeFindOutcome =
  | "idle"
  | "matched"
  | "no-matches"
  | "stepping"
  | "restored"
  | "superseded"
  | "disappeared";

export type NoticeFindInUnreadReviewState = {
  readonly review: NoticeUnreadChangeReturnState;
  readonly query: string | null;
  readonly results: readonly NoticeVersionFindResult[];
  readonly focusedChangeKey: string | null;
  readonly focusedIndex: number | null;
  readonly findOutcome: NoticeFindOutcome;
  readonly message: string | null;
};

function singleValue(values: ActionValues, key: string): string | null {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return null;
  }
  if (!Object.hasOwn(values, key)) return null;
  const list = values[key];
  return Array.isArray(list) && list.length === 1 && typeof list[0] === "string"
    ? list[0]
    : null;
}

function targetLabel(entry: {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly repository: string | null;
  readonly folder: string | null;
  readonly server: string | null;
}): string {
  return entry.kind === "skill"
    ? `${entry.name} (${entry.folder ?? ""}) in ${entry.repository ?? ""}`
    : `${entry.name} on server ${entry.server ?? ""}`;
}

function isVersionReversal(
  previous: {
    readonly previousVersion: string;
    readonly currentVersion: string;
  },
  replacement: ResolvedUnreadChange,
): boolean {
  return (
    replacement.previousVersion === previous.currentVersion &&
    replacement.currentVersion === previous.previousVersion
  );
}

function matchSummaryMessage(
  query: string,
  results: readonly NoticeVersionFindResult[],
): string {
  if (results.length === 0) {
    return `No current update warnings match version ${query}. Warnings remain unread.`;
  }
  const noun = results.length === 1 ? "match" : "matches";
  return `${results.length} exact ${noun} for version ${query}. Warnings remain unread.`;
}

function stepMessage(
  result: NoticeVersionFindResult,
  index: number,
  total: number,
): string {
  const label = targetLabel(result.entry);
  const sideText = result.sides.map((side) => `${side} version`).join(" and ");
  return `Match ${index + 1} of ${total}: ${label} (${sideText}). Still unread.`;
}

function buildFindResults(
  review: NoticeUnreadChangeReturnState,
  query: string | null,
): readonly NoticeVersionFindResult[] {
  if (query === null) return Object.freeze([]);
  return findNoticeVersions(review, query);
}

function findEntryByChangeKey(
  entries: readonly ResolvedUnreadChange[],
  changeKey: string | null,
): ResolvedUnreadChange | null {
  if (changeKey === null) return null;
  return entries.find((entry) => entry.changeKey === changeKey) ?? null;
}

function findHitIndex(
  results: readonly NoticeVersionFindResult[],
  changeKey: string | null,
): number {
  if (changeKey === null) return -1;
  return results.findIndex((result) => result.entry.changeKey === changeKey);
}

function reconcileWithQuery(
  prev: NoticeFindInUnreadReviewState,
  nextReview: NoticeUnreadChangeReturnState,
): NoticeFindInUnreadReviewState {
  const query = prev.query;
  if (query === null) {
    const findOutcome: NoticeFindOutcome =
      nextReview.lastOutcome === "superseded"
        ? "superseded"
        : nextReview.lastOutcome === "disappeared"
          ? "disappeared"
          : nextReview.lastOutcome === "restored"
            ? "restored"
            : "idle";
    return Object.freeze({
      review: nextReview,
      query: null,
      results: Object.freeze([]),
      focusedChangeKey: null,
      focusedIndex: null,
      findOutcome,
      message: nextReview.message,
    });
  }

  const nextResults = buildFindResults(nextReview, query);
  const focusKey =
    prev.focusedChangeKey ?? prev.review.viewed?.changeKey ?? null;

  if (focusKey !== null) {
    const matchedIndex = findHitIndex(nextResults, focusKey);
    if (matchedIndex !== -1) {
      const stillInDetail = nextReview.mode === "detail";
      const message = stillInDetail
        ? null
        : nextReview.lastOutcome === "restored" &&
            nextReview.viewed?.changeKey === focusKey
          ? `Returned to match ${matchedIndex + 1} of ${nextResults.length}: ${targetLabel(nextResults[matchedIndex]!.entry)} (${nextResults[matchedIndex]!.entry.previousVersion} to ${nextResults[matchedIndex]!.entry.currentVersion}). Still unread.`
          : prev.focusedIndex !== null && prev.focusedIndex !== matchedIndex
            ? `Match moved to position ${matchedIndex + 1} of ${nextResults.length}: ${targetLabel(nextResults[matchedIndex]!.entry)}. Still unread.`
            : matchSummaryMessage(query, nextResults);
      return Object.freeze({
        review: nextReview,
        query,
        results: nextResults,
        focusedChangeKey: focusKey,
        focusedIndex: matchedIndex,
        findOutcome: stillInDetail
          ? "matched"
          : nextReview.lastOutcome === "restored"
            ? "restored"
            : "matched",
        message,
      });
    }

    const previousHit =
      findEntryByChangeKey(prev.review.entries, focusKey) ?? prev.review.viewed;
    const replacement =
      previousHit === null
        ? null
        : (nextReview.entries.find(
            (entry) => entry.itemKey === previousHit.itemKey,
          ) ?? null);

    if (previousHit !== null && replacement !== null) {
      const reversal = isVersionReversal(previousHit, replacement)
        ? " by a version reversal"
        : " by a newer change";
      const tail =
        nextResults.length === 0
          ? " No current update warnings match this version."
          : ` ${nextResults.length} matching ${nextResults.length === 1 ? "hit remains" : "hits remain"}.`;
      return Object.freeze({
        review: nextReview,
        query,
        results: nextResults,
        focusedChangeKey: null,
        focusedIndex: null,
        findOutcome: "superseded",
        message: `The previously selected match for ${targetLabel(previousHit)} (${previousHit.previousVersion} to ${previousHit.currentVersion}) was superseded${reversal} (${replacement.previousVersion} to ${replacement.currentVersion}) and stays unread.${tail}`,
      });
    }

    const tail =
      nextResults.length === 0
        ? " No current update warnings match this version."
        : ` ${nextResults.length} matching ${nextResults.length === 1 ? "hit remains" : "hits remain"}.`;
    return Object.freeze({
      review: nextReview,
      query,
      results: nextResults,
      focusedChangeKey: null,
      focusedIndex: null,
      findOutcome: "disappeared",
      message: `The previously selected match for version ${query} is no longer present.${tail}`,
    });
  }

  return Object.freeze({
    review: nextReview,
    query,
    results: nextResults,
    focusedChangeKey: null,
    focusedIndex: null,
    findOutcome: nextResults.length === 0 ? "no-matches" : "matched",
    message: matchSummaryMessage(query, nextResults),
  });
}

/** Create an offline combined find-and-review state for unread update warnings. */
export function createNoticeFindInUnreadReview(
  initialEntries: readonly NoticeUnreadChangeInput[],
): NoticeFindInUnreadReviewState {
  const review = createNoticeUnreadChangeReturn(initialEntries);
  return Object.freeze({
    review,
    query: null,
    results: Object.freeze([]),
    focusedChangeKey: null,
    focusedIndex: null,
    findOutcome: "idle",
    message: null,
  });
}

/**
 * Reconcile both the unread review state and any active version search results
 * against a refreshed snapshot, matching strictly by item identity and version pair.
 */
export function refreshNoticeFindInUnreadReview(
  state: NoticeFindInUnreadReviewState,
  nextEntries: readonly NoticeUnreadChangeInput[],
): NoticeFindInUnreadReviewState {
  const nextReview = refreshNoticeUnreadChanges(state.review, nextEntries);
  return reconcileWithQuery(state, nextReview);
}

/**
 * Apply read-only search, step, clear, open, and return actions.
 * Opening and returning are delegated to the existing notice-unread-change-return actions.
 * Unknown, malformed, or approval-style actions leave state unchanged with no side effects.
 */
export function applyNoticeFindInUnreadReviewAction(
  state: NoticeFindInUnreadReviewState,
  values: ActionValues,
  historyLengthAtOpen: number | null = null,
): NoticeFindInUnreadReviewState {
  const action = singleValue(values, "action");
  if (action === null) return state;

  if (action === FIND_NOTICE_VERSION_ACTION) {
    const found = applyNoticeVersionFindAction(state.review, values);
    if (found === null) return state;

    const firstResult = found.results[0] ?? null;
    const focusedIndex = firstResult === null ? null : 0;
    const focusedChangeKey =
      firstResult === null ? null : firstResult.entry.changeKey;
    const review =
      state.review.mode === "detail"
        ? applyNoticeUnreadChangeReturnAction(state.review, {
            action: [RETURN_TO_CHANGE_LIST_ACTION],
          })
        : state.review;

    return Object.freeze({
      review,
      query: found.query,
      results: found.results,
      focusedChangeKey,
      focusedIndex,
      findOutcome: found.results.length === 0 ? "no-matches" : "matched",
      message: matchSummaryMessage(found.query, found.results),
    });
  }

  if (action === CLEAR_NOTICE_VERSION_FIND_ACTION) {
    return Object.freeze({
      review: state.review,
      query: null,
      results: Object.freeze([]),
      focusedChangeKey: null,
      focusedIndex: null,
      findOutcome: "idle",
      message: state.review.message,
    });
  }

  if (
    action === STEP_NOTICE_FIND_PREVIOUS_ACTION ||
    action === STEP_NOTICE_FIND_NEXT_ACTION
  ) {
    if (state.query === null || state.results.length === 0) {
      return state;
    }
    const count = state.results.length;
    let nextIndex: number;
    if (state.focusedIndex === null) {
      nextIndex = action === STEP_NOTICE_FIND_NEXT_ACTION ? 0 : count - 1;
    } else if (action === STEP_NOTICE_FIND_NEXT_ACTION) {
      nextIndex = (state.focusedIndex + 1) % count;
    } else {
      nextIndex = (state.focusedIndex - 1 + count) % count;
    }
    const target = state.results[nextIndex]!;
    return Object.freeze({
      review: state.review,
      query: state.query,
      results: state.results,
      focusedChangeKey: target.entry.changeKey,
      focusedIndex: nextIndex,
      findOutcome: "stepping",
      message: stepMessage(target, nextIndex, count),
    });
  }

  if (action === OPEN_CHANGE_COMPARISON_ACTION) {
    const changeToken = singleValue(values, "change");
    if (changeToken === null) return state;

    const nextReview = applyNoticeUnreadChangeReturnAction(
      state.review,
      values,
      historyLengthAtOpen,
    );
    if (nextReview === state.review) return state;

    const hitIndex = findHitIndex(state.results, changeToken);
    return Object.freeze({
      review: nextReview,
      query: state.query,
      results: state.results,
      focusedChangeKey:
        state.query !== null && hitIndex !== -1
          ? changeToken
          : state.focusedChangeKey,
      focusedIndex:
        state.query !== null && hitIndex !== -1 ? hitIndex : state.focusedIndex,
      findOutcome: state.findOutcome,
      message: null,
    });
  }

  if (action === RETURN_TO_CHANGE_LIST_ACTION) {
    const nextReview = applyNoticeUnreadChangeReturnAction(
      state.review,
      values,
      historyLengthAtOpen,
    );
    if (nextReview === state.review && state.review.mode === "overview") {
      return state;
    }
    return reconcileWithQuery(state, nextReview);
  }

  return state;
}

function renderComparisonLink(entry: ResolvedUnreadChange): ViewNode | null {
  if (entry.notice.changesUrl === null) return null;
  const label = targetLabel(entry);
  return el(
    "p",
    {},
    el(
      "a",
      {
        href: entry.notice.changesUrl,
        "aria-label": `Compare versions for ${label} from ${entry.previousVersion} to ${entry.currentVersion}`,
      },
      "Compare versions",
    ),
  );
}

function renderSearchForm(query: string | null): ViewElement {
  return actionForm(
    FIND_NOTICE_VERSION_ACTION,
    {},
    el("label", { for: "notice-version-query" }, "Full version"),
    el("input", {
      id: "notice-version-query",
      name: "version",
      type: "search",
      required: true,
      autocomplete: "off",
      ...(query === null ? {} : { value: query }),
    }),
    el("button", { type: "submit", id: "notice-find-submit" }, "Find warnings"),
  );
}

function renderResultRow(
  result: NoticeVersionFindResult,
  index: number,
  isFocused: boolean,
): ViewElement {
  const { entry, sides } = result;
  const label = targetLabel(entry);
  const sideText = sides.map((side) => `${side} version`).join(" and ");
  const attrs: Record<string, string | true> = {
    id: `notice-find-hit-${index + 1}`,
    "data-unread": "true",
    "data-change-key": entry.changeKey,
  };
  if (isFocused) {
    attrs["aria-current"] = "true";
  }

  const children: ViewNode[] = [el("h3", {}, `${entry.kind}: ${label}`)];
  if (isFocused) {
    children.push(el("p", {}, el("strong", {}, "Current match")));
  }
  children.push(
    el("p", {}, `Exact match in ${sideText}.`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, entry.previousVersion),
      "; current version: ",
      el("code", {}, entry.currentVersion),
      ".",
    ),
    actionForm(
      OPEN_CHANGE_COMPARISON_ACTION,
      { change: entry.changeKey },
      el(
        "button",
        { type: "submit", id: `open-hit-${index + 1}` },
        "Inspect comparison",
      ),
    ),
  );

  return el("li", attrs, ...children);
}

function renderOverviewRow(
  entry: ResolvedUnreadChange,
  index: number,
  review: NoticeUnreadChangeReturnState,
): ViewElement {
  const isActive = review.activeIndex === index;
  const isReplacement = review.replacementIndex === index;
  const attrs: Record<string, string | true> = {
    id: `warning-row-${index + 1}`,
    "data-unread": "true",
    "data-change-key": entry.changeKey,
  };
  if (isActive) {
    attrs["aria-current"] = "true";
  }

  const label = targetLabel(entry);
  const children: ViewNode[] = [el("h3", {}, `${entry.kind}: ${label}`)];
  if (isActive) {
    children.push(el("p", {}, el("strong", {}, "Last viewed")));
  } else if (isReplacement) {
    children.push(
      el("p", {}, el("strong", {}, "Supersedes previously viewed change")),
    );
  }
  children.push(el("p", {}, entry.notice.text));

  const link = renderComparisonLink(entry);
  if (link !== null) {
    children.push(link);
  }

  children.push(
    actionForm(
      OPEN_CHANGE_COMPARISON_ACTION,
      { change: entry.changeKey },
      el(
        "button",
        { type: "submit", id: `open-warning-${index + 1}` },
        "Inspect comparison",
      ),
    ),
  );

  return el("li", attrs, ...children);
}

/** Render the combined read-only find and unread review picker view. */
export function renderNoticeFindInUnreadReviewView(
  state: NoticeFindInUnreadReviewState,
): PickerView {
  const { review, query, results, focusedIndex, message } = state;

  if (review.mode === "detail" && review.activeIndex !== null) {
    const entry = review.entries[review.activeIndex]!;
    const label = targetLabel(entry);
    const body: ViewNode[] = [
      el("h2", {}, `Comparing ${entry.kind}: ${label}`),
      el(
        "p",
        {},
        "Previous version: ",
        el("code", {}, entry.previousVersion),
        "; current version: ",
        el("code", {}, entry.currentVersion),
        ".",
      ),
      el("p", {}, entry.notice.text),
    ];

    const link = renderComparisonLink(entry);
    if (link !== null) {
      body.push(link);
    }

    body.push(
      el(
        "p",
        {},
        "Viewing this comparison or rendering its link does not mark any warning as reviewed.",
      ),
      actionForm(
        RETURN_TO_CHANGE_LIST_ACTION,
        {},
        el(
          "button",
          { type: "submit", id: "notice-find-return" },
          query !== null
            ? "Back to matching warnings"
            : "Back to update warnings",
        ),
      ),
    );

    return {
      title: "Update warning comparison",
      body,
      announcement: `Inspecting ${label} (${entry.previousVersion} to ${entry.currentVersion}). Still unread.`,
    };
  }

  if (query !== null) {
    const body: ViewNode[] = [
      el("h2", {}, "Update warnings matching this version"),
      el(
        "p",
        {},
        "Matches are exact and include previous and current versions. Searching and stepping do not mark warnings as read.",
      ),
      renderSearchForm(query),
      actionForm(
        CLEAR_NOTICE_VERSION_FIND_ACTION,
        {},
        el(
          "button",
          { type: "submit", id: "notice-find-clear" },
          "Clear search",
        ),
      ),
      el("p", {}, "Version: ", el("code", {}, query)),
    ];

    if (message !== null) {
      body.push(el("p", { role: "status" }, message));
    }

    if (results.length > 0) {
      body.push(
        el(
          "div",
          { "aria-label": "Match navigation" },
          actionForm(
            STEP_NOTICE_FIND_PREVIOUS_ACTION,
            {},
            el(
              "button",
              { type: "submit", id: "notice-find-step-prev" },
              "Previous match",
            ),
          ),
          actionForm(
            STEP_NOTICE_FIND_NEXT_ACTION,
            {},
            el(
              "button",
              { type: "submit", id: "notice-find-step-next" },
              "Next match",
            ),
          ),
        ),
        el(
          "ol",
          {},
          ...results.map((result, index) =>
            renderResultRow(result, index, focusedIndex === index),
          ),
        ),
      );
    } else {
      body.push(el("p", {}, "No current update warnings match this version."));
    }

    return {
      title: "Find update warnings by version",
      body,
      announcement: message ?? matchSummaryMessage(query, results),
    };
  }

  const count = review.entries.length;
  const countLabel =
    count === 1 ? "1 unread update warning" : `${count} unread update warnings`;
  const body: ViewNode[] = [
    el("h2", {}, countLabel),
    el(
      "p",
      {},
      "Searching, stepping, and rendering these links do not mark any warning as reviewed.",
    ),
    renderSearchForm(null),
  ];

  if (message !== null) {
    body.push(el("p", { role: "status" }, message));
  }

  if (count === 0) {
    body.push(el("p", {}, "No update warnings remain."));
  } else {
    body.push(
      el(
        "ol",
        {},
        ...review.entries.map((entry, index) =>
          renderOverviewRow(entry, index, review),
        ),
      ),
    );
  }

  return {
    title: "Update warnings",
    body,
    announcement: message ?? countLabel,
  };
}

/** Render the full HTML document for offline verification. */
export function renderNoticeFindInUnreadReviewPage(
  state: NoticeFindInUnreadReviewState,
): string {
  return renderPage(renderNoticeFindInUnreadReviewView(state));
}

/** Render an incremental picker update payload for offline verification. */
export function renderNoticeFindInUnreadReviewUpdate(
  state: NoticeFindInUnreadReviewState,
): PickerUpdate {
  return renderUpdate(renderNoticeFindInUnreadReviewView(state));
}

export type NoticeSnapshotReader = () =>
  | readonly NoticeUnreadChangeInput[]
  | Promise<readonly NoticeUnreadChangeInput[]>;

/**
 * Create a standalone serialized picker controller connecting exact version find
 * to the unread changes review. Finding and stepping remain strictly read-only.
 */
export function createNoticeFindInUnreadReviewController(
  readSnapshot: NoticeSnapshotReader,
): PickerHandlers {
  if (typeof readSnapshot !== "function") {
    throw new TypeError("Notice snapshot reader must be a function");
  }

  let state: NoticeFindInUnreadReviewState = createNoticeFindInUnreadReview([]);
  let pending: Promise<void> = Promise.resolve();

  async function serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function reconcile(): Promise<void> {
    const snapshot = await readSnapshot();
    state = refreshNoticeFindInUnreadReview(state, snapshot);
  }

  const runAction = (values: ActionValues): Promise<PickerUpdate> =>
    serialized(async () => {
      await reconcile();
      state = applyNoticeFindInUnreadReviewAction(state, values);
      return renderNoticeFindInUnreadReviewUpdate(state);
    });

  return {
    page: () =>
      serialized(async () => {
        await reconcile();
        return renderNoticeFindInUnreadReviewPage(state);
      }),
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [FIND_NOTICE_VERSION_ACTION]: runAction,
      [CLEAR_NOTICE_VERSION_FIND_ACTION]: runAction,
      [STEP_NOTICE_FIND_PREVIOUS_ACTION]: runAction,
      [STEP_NOTICE_FIND_NEXT_ACTION]: runAction,
      [OPEN_CHANGE_COMPARISON_ACTION]: runAction,
      [RETURN_TO_CHANGE_LIST_ACTION]: runAction,
    },
  };
}
