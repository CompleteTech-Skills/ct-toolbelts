/** Read-only return-to-list state and views for inspecting unread update warnings. */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import {
  createUpdateNotice,
  type ChangedItem,
  type UpdateNotice,
} from "../../core/src/update-notice.ts";
import {
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const OPEN_CHANGE_COMPARISON_ACTION = "open-change-comparison";
export const RETURN_TO_CHANGE_LIST_ACTION = "return-to-change-list";

export type NoticeUnreadChangeInput = {
  readonly decision: ApprovalDecision;
  readonly changedItem: ChangedItem;
  /** Required for skills so two folders using the same commit pair stay distinct. */
  readonly folder?: string;
};

export type ResolvedUnreadChange = {
  readonly itemKey: string;
  readonly changeKey: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly repository: string | null;
  readonly folder: string | null;
  readonly server: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly notice: UpdateNotice;
  readonly reviewed: false;
};

export type ViewedChangeTarget = {
  readonly itemKey: string;
  readonly changeKey: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly repository: string | null;
  readonly folder: string | null;
  readonly server: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly originalIndex: number;
  readonly historyLengthAtOpen: number | null;
};

export type NoticeUnreadChangeOutcome =
  "overview" | "inspecting" | "restored" | "superseded" | "disappeared";

export type NoticeUnreadChangeReturnState = {
  readonly mode: "overview" | "detail";
  readonly viewed: ViewedChangeTarget | null;
  readonly lastOutcome: NoticeUnreadChangeOutcome;
  readonly entries: readonly ResolvedUnreadChange[];
  readonly activeIndex: number | null;
  readonly replacementIndex: number | null;
  readonly message: string | null;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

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

function buildItemKey(item: ChangedItem, folder: string | null): string {
  return item.kind === "skill"
    ? JSON.stringify(["skill", item.repository, folder])
    : JSON.stringify(["tool", item.server, item.name]);
}

function buildChangeKey(
  itemKey: string,
  previousVersion: string,
  currentVersion: string,
): string {
  return JSON.stringify([itemKey, previousVersion, currentVersion]);
}

function resolveEntries(
  inputs: readonly NoticeUnreadChangeInput[],
): readonly ResolvedUnreadChange[] {
  if (!Array.isArray(inputs)) {
    throw new TypeError("entries must be an array");
  }
  const seenItems = new Set<string>();
  const resolved: ResolvedUnreadChange[] = [];

  for (const input of inputs) {
    const notice = createUpdateNotice(input.decision, input.changedItem);
    if (notice === null) continue;

    let folder: string | null = null;
    let repository: string | null = null;
    let server: string | null = null;

    if (input.changedItem.kind === "skill") {
      if (!nonblank(input.folder)) {
        throw new TypeError(
          "Skill entries must provide a non-empty folder path",
        );
      }
      folder = input.folder;
      repository = input.changedItem.repository;
    } else {
      server = input.changedItem.server;
    }

    const itemKey = buildItemKey(input.changedItem, folder);
    if (seenItems.has(itemKey)) {
      throw new TypeError(`Duplicate update warning item: ${itemKey}`);
    }
    seenItems.add(itemKey);

    const changeKey = buildChangeKey(
      itemKey,
      notice.previousVersion,
      notice.currentVersion,
    );

    resolved.push(
      Object.freeze({
        itemKey,
        changeKey,
        kind: notice.kind,
        name: notice.name,
        repository: repository === null ? null : cleanText(repository),
        folder: folder === null ? null : cleanText(folder),
        server: server === null ? null : cleanText(server),
        previousVersion: notice.previousVersion,
        currentVersion: notice.currentVersion,
        notice,
        reviewed: false as const,
      }),
    );
  }

  return Object.freeze(resolved);
}

function targetLabel(target: {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly repository: string | null;
  readonly folder: string | null;
  readonly server: string | null;
}): string {
  if (target.kind === "skill") {
    return `${target.name} (${target.folder ?? ""}) in ${target.repository ?? ""}`;
  }
  return `${target.name} on server ${target.server ?? ""}`;
}

function buildTarget(
  entry: ResolvedUnreadChange,
  index: number,
  historyLengthAtOpen: number | null,
): ViewedChangeTarget {
  return Object.freeze({
    itemKey: entry.itemKey,
    changeKey: entry.changeKey,
    kind: entry.kind,
    name: entry.name,
    repository: entry.repository,
    folder: entry.folder,
    server: entry.server,
    previousVersion: entry.previousVersion,
    currentVersion: entry.currentVersion,
    originalIndex: index,
    historyLengthAtOpen,
  });
}

function isVersionReversal(
  viewed: ViewedChangeTarget,
  replacement: ResolvedUnreadChange,
): boolean {
  return (
    replacement.previousVersion === viewed.currentVersion &&
    replacement.currentVersion === viewed.previousVersion
  );
}

function restoredMessage(
  viewed: ViewedChangeTarget,
  newIndex: number,
  total: number,
): string {
  const position = newIndex + 1;
  const label = targetLabel(viewed);
  const moved =
    newIndex === viewed.originalIndex
      ? ""
      : ` (moved from position ${viewed.originalIndex + 1})`;
  return `Returned to ${label} (${viewed.previousVersion} to ${viewed.currentVersion}) at position ${position} of ${total}${moved}.`;
}

function supersededMessage(
  viewed: ViewedChangeTarget,
  replacement: ResolvedUnreadChange,
  replacementIndex: number,
  total: number,
): string {
  const label = targetLabel(viewed);
  const reversal = isVersionReversal(viewed, replacement)
    ? " by a version reversal"
    : " by a newer change";
  return `The viewed change for ${label} (${viewed.previousVersion} to ${viewed.currentVersion}) was superseded${reversal} (${replacement.previousVersion} to ${replacement.currentVersion}), now at position ${replacementIndex + 1} of ${total}.`;
}

function disappearedMessage(
  viewed: ViewedChangeTarget,
  remaining: number,
): string {
  const label = targetLabel(viewed);
  const tail =
    remaining === 0
      ? " No update warnings remain."
      : ` Showing ${remaining} remaining update ${remaining === 1 ? "warning" : "warnings"}.`;
  return `The viewed change for ${label} (${viewed.previousVersion} to ${viewed.currentVersion}) is no longer present. Returned to the overview.${tail}`;
}

function reconcileViewed(
  viewed: ViewedChangeTarget | null,
  entries: readonly ResolvedUnreadChange[],
  keepDetailIfMatched: boolean,
): NoticeUnreadChangeReturnState {
  if (viewed === null) {
    return Object.freeze({
      mode: "overview",
      viewed: null,
      lastOutcome: "overview",
      entries,
      activeIndex: null,
      replacementIndex: null,
      message: null,
    });
  }

  const exactIndex = entries.findIndex(
    (entry) => entry.changeKey === viewed.changeKey,
  );
  if (exactIndex !== -1) {
    if (keepDetailIfMatched) {
      return Object.freeze({
        mode: "detail",
        viewed,
        lastOutcome: "inspecting",
        entries,
        activeIndex: exactIndex,
        replacementIndex: null,
        message: null,
      });
    }
    return Object.freeze({
      mode: "overview",
      viewed,
      lastOutcome: "restored",
      entries,
      activeIndex: exactIndex,
      replacementIndex: null,
      message: restoredMessage(viewed, exactIndex, entries.length),
    });
  }

  const replacementIndex = entries.findIndex(
    (entry) => entry.itemKey === viewed.itemKey,
  );
  if (replacementIndex !== -1) {
    const replacement = entries[replacementIndex];
    return Object.freeze({
      mode: "overview",
      viewed,
      lastOutcome: "superseded",
      entries,
      activeIndex: null,
      replacementIndex,
      message: supersededMessage(
        viewed,
        replacement,
        replacementIndex,
        entries.length,
      ),
    });
  }

  return Object.freeze({
    mode: "overview",
    viewed: null,
    lastOutcome: "disappeared",
    entries,
    activeIndex: null,
    replacementIndex: null,
    message: disappearedMessage(viewed, entries.length),
  });
}

/** Create an offline return-to-list state for unread update warnings. */
export function createNoticeUnreadChangeReturn(
  initialEntries: readonly NoticeUnreadChangeInput[],
): NoticeUnreadChangeReturnState {
  const entries = resolveEntries(initialEntries);
  return Object.freeze({
    mode: "overview",
    viewed: null,
    lastOutcome: "overview",
    entries,
    activeIndex: null,
    replacementIndex: null,
    message: null,
  });
}

/** Reconcile the currently viewed exact change against a refreshed warning list. */
export function refreshNoticeUnreadChanges(
  state: NoticeUnreadChangeReturnState,
  nextEntries: readonly NoticeUnreadChangeInput[],
): NoticeUnreadChangeReturnState {
  const entries = resolveEntries(nextEntries);
  return reconcileViewed(state.viewed, entries, state.mode === "detail");
}

/**
 * Handle read-only inspect and return actions. Unknown, malformed, or
 * approval-style actions leave state unchanged with no side effects.
 */
export function applyNoticeUnreadChangeReturnAction(
  state: NoticeUnreadChangeReturnState,
  values: ActionValues,
  historyLengthAtOpen: number | null = null,
): NoticeUnreadChangeReturnState {
  const action = singleValue(values, "action");
  if (action === RETURN_TO_CHANGE_LIST_ACTION) {
    if (state.viewed === null) {
      return Object.freeze({
        mode: "overview",
        viewed: null,
        lastOutcome:
          state.lastOutcome === "disappeared" ? "disappeared" : "overview",
        entries: state.entries,
        activeIndex: null,
        replacementIndex: null,
        message: state.message,
      });
    }
    return reconcileViewed(state.viewed, state.entries, false);
  }

  if (action !== OPEN_CHANGE_COMPARISON_ACTION) {
    return state;
  }

  const changeToken = singleValue(values, "change");
  if (changeToken === null) {
    return state;
  }

  const index = state.entries.findIndex(
    (entry) => entry.changeKey === changeToken,
  );
  if (index === -1) {
    return state;
  }

  const entry = state.entries[index];
  return Object.freeze({
    mode: "detail",
    viewed: buildTarget(entry, index, historyLengthAtOpen),
    lastOutcome: "inspecting",
    entries: state.entries,
    activeIndex: index,
    replacementIndex: null,
    message: null,
  });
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

function renderOverviewRow(
  entry: ResolvedUnreadChange,
  index: number,
  state: NoticeUnreadChangeReturnState,
): ViewElement {
  const isActive = state.activeIndex === index;
  const isReplacement = state.replacementIndex === index;
  const attrs: Record<string, string | true> = {
    id: `warning-row-${index + 1}`,
    "data-unread": "true",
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
      el("button", { type: "submit" }, "Inspect comparison"),
    ),
  );

  return el("li", attrs, ...children);
}

/** Build the read-only picker view for either the warning list or a single comparison. */
export function renderNoticeUnreadChangeReturnView(
  state: NoticeUnreadChangeReturnState,
): PickerView {
  if (state.mode === "detail" && state.activeIndex !== null) {
    const entry = state.entries[state.activeIndex];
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
        el("button", { type: "submit" }, "Back to update warnings"),
      ),
    );

    return {
      title: "Update warning comparison",
      body,
      announcement: `Inspecting ${label} (${entry.previousVersion} to ${entry.currentVersion}). Still unread.`,
    };
  }

  const count = state.entries.length;
  const countLabel =
    count === 1 ? "1 unread update warning" : `${count} unread update warnings`;
  const body: ViewNode[] = [
    el("h2", {}, countLabel),
    el("p", {}, "Rendering these links does not mark any warning as reviewed."),
  ];

  if (state.message !== null) {
    body.push(el("p", {}, state.message));
  }

  if (count === 0) {
    body.push(el("p", {}, "No update warnings remain."));
  } else {
    body.push(
      el(
        "ol",
        {},
        ...state.entries.map((entry, index) =>
          renderOverviewRow(entry, index, state),
        ),
      ),
    );
  }

  return {
    title: "Update warnings",
    body,
    announcement: state.message ?? countLabel,
  };
}

/** Render the initial full HTML document for offline verification. */
export function renderNoticeUnreadChangeReturnPage(
  state: NoticeUnreadChangeReturnState,
): string {
  return renderPage(renderNoticeUnreadChangeReturnView(state));
}

/** Render an incremental picker update payload for offline verification. */
export function renderNoticeUnreadChangeReturnUpdate(
  state: NoticeUnreadChangeReturnState,
): PickerUpdate {
  return renderUpdate(renderNoticeUnreadChangeReturnView(state));
}
