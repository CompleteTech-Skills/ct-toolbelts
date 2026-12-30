/**
 * Offline review inbox connecting the existing sourceReviewView forms and
 * resolveSourceReviewAction validator to a sequential review flow over
 * injected snapshots. Emits review intentions only; never fetches updates,
 * persists configuration, or activates sources.
 */

import type {
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../connectors/src/source-list.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { activeEnabledLabel } from "./source-entry-labels.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  resolveSourceReviewAction,
  sourceReviewView,
  type SourceReviewChangeKind,
  type SourceReviewRejectionReason,
} from "./source-review-actions.ts";

export const NEXT_SOURCE_REVIEW_ACTION = "review-next-source";
export const OVERVIEW_SOURCE_REVIEW_ACTION = "source-review-overview";

export type SourceReviewSnapshot = {
  readonly state: SourceState;
  readonly notices: readonly SourceNotice[];
  readonly optIns?: ReadonlySet<string>;
};

export type SourceReviewInboxOptions = {
  /** Supplies the current read-only snapshot. Never mutated or fetched over the network. */
  readonly readSnapshot: () => SourceReviewSnapshot;
};

export type SourceReviewIntention =
  | {
      readonly kind: "accept-source";
      readonly sourceId: string;
      readonly revision: number;
      readonly changeKind: SourceReviewChangeKind;
      readonly proposedState: SourceState;
      readonly message: string;
    }
  | {
      readonly kind: "leave-pending";
      readonly sourceId: string;
      readonly revision: number;
      readonly changeKind: SourceReviewChangeKind;
      readonly message: string;
    }
  | {
      readonly kind: "cancel-review";
      readonly revision: number;
      readonly message: string;
    };

export type SourceReviewInboxStepResult =
  | {
      readonly status: "overview";
      readonly revision: number;
      readonly outstandingCount: number;
      readonly focusedSourceId: null;
      readonly intention: SourceReviewIntention | null;
      readonly intentions: readonly SourceReviewIntention[];
      readonly view: PickerView;
    }
  | {
      readonly status: "reviewing";
      readonly revision: number;
      readonly outstandingCount: number;
      readonly focusedSourceId: string;
      readonly intention: SourceReviewIntention | null;
      readonly intentions: readonly SourceReviewIntention[];
      readonly view: PickerView;
    }
  | {
      readonly status: "cancelled";
      readonly revision: number;
      readonly outstandingCount: number;
      readonly focusedSourceId: null;
      readonly intention: SourceReviewIntention;
      readonly intentions: readonly SourceReviewIntention[];
      readonly view: PickerView;
    }
  | {
      readonly status: "superseded";
      readonly revision: number;
      readonly outstandingCount: number;
      readonly focusedSourceId: null;
      readonly intention: null;
      readonly intentions: readonly SourceReviewIntention[];
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "rejected";
      readonly reason: SourceReviewRejectionReason;
      readonly revision: number;
      readonly outstandingCount: number;
      readonly focusedSourceId: null;
      readonly intention: null;
      readonly intentions: readonly SourceReviewIntention[];
      readonly message: string;
      readonly view: PickerView;
    };

export type SourceReviewInbox = {
  open(): SourceReviewInboxStepResult;
  submit(values: ActionValues): SourceReviewInboxStepResult;
  intentions(): readonly SourceReviewIntention[];
};

const INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/;

function singleValue(values: ActionValues, key: string): string | undefined {
  const list = Object.hasOwn(values, key) ? values[key] : undefined;
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return typeof list[0] === "string" ? list[0] : undefined;
}

function parseRevision(raw: string): number | undefined {
  if (!INTEGER_PATTERN.test(raw)) return undefined;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function cloneSnapshot(snapshot: SourceReviewSnapshot): SourceReviewSnapshot {
  return {
    state: structuredClone(snapshot.state),
    notices: structuredClone([...snapshot.notices]),
    ...(snapshot.optIns !== undefined
      ? { optIns: new Set(snapshot.optIns) }
      : {}),
  };
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function renderActiveSourceItem(entry: SourceEntry): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Address"),
    el("dd", {}, el("code", {}, entry.baseUrl)),
    el("dt", {}, "Connector"),
    el("dd", {}, el("code", {}, entry.connector)),
    el("dt", {}, "Enabled"),
    el("dd", {}, activeEnabledLabel(entry)),
    el("dt", {}, "Save results"),
    el("dd", {}, entry.saveResults ? "Allowed" : "Not allowed"),
  ];
  if (entry.dailyLimit !== undefined) {
    details.push(
      el("dt", {}, "Daily limit"),
      el("dd", {}, `${entry.dailyLimit} per day`),
    );
  }
  return el(
    "li",
    {},
    el("strong", {}, entry.name),
    " (",
    el("code", {}, entry.id),
    ")",
    el("dl", {}, ...details),
  );
}

function renderActiveCopySection(state: SourceState): ViewNode {
  const activeSources = state.list.sources;
  const revision = state.list.revision;
  return el(
    "section",
    { "aria-label": "Active source list" },
    el("h2", {}, `Active source list (revision ${revision})`),
    el(
      "p",
      {},
      "These sources are currently active. Pending proposals are separate and reviewing them only records an intention.",
    ),
    ...(activeSources.length > 0
      ? [el("ul", {}, ...activeSources.map(renderActiveSourceItem))]
      : [el("p", {}, "No active sources are currently configured.")]),
  );
}

function renderNoticeBanner(noticeMessage: string | null): ViewNode[] {
  if (noticeMessage === null) return [];
  return [
    el(
      "section",
      { "aria-label": "Review status" },
      el("p", {}, noticeMessage),
    ),
  ];
}

function renderOverviewNavigation(
  revision: number,
  outstandingCount: number,
  recordedAcceptIds: ReadonlySet<string>,
  deferredIds: ReadonlySet<string>,
): ViewNode {
  const children: ViewNode[] = [el("h2", {}, "Pending review inbox")];
  if (outstandingCount === 0) {
    children.push(el("p", {}, "No pending sources require review."));
  } else {
    const parts: string[] = [
      countPhrase(outstandingCount, "pending source", "pending sources"),
    ];
    if (recordedAcceptIds.size > 0) {
      parts.push(
        `${countPhrase(recordedAcceptIds.size, "acceptance intention recorded", "acceptance intentions recorded")}`,
      );
    }
    if (deferredIds.size > 0) {
      parts.push(`${deferredIds.size} left pending in this pass`);
    }
    children.push(el("p", {}, `Revision ${revision}: ${parts.join(", ")}.`));
    children.push(
      actionForm(
        NEXT_SOURCE_REVIEW_ACTION,
        { revision: String(revision) },
        el("button", { type: "submit" }, "Review next outstanding entry"),
      ),
    );
  }
  return el("section", { "aria-label": "Pending review inbox" }, ...children);
}

function focusedSnapshotFor(
  snapshot: SourceReviewSnapshot,
  entry: SourceEntry,
): SourceReviewSnapshot {
  const notices = snapshot.notices.filter(
    (notice) =>
      notice.kind === "update-failed" ||
      (notice.id !== undefined && notice.id === entry.id),
  );
  return {
    state: {
      ...structuredClone(snapshot.state),
      waiting: [structuredClone(entry)],
    },
    notices: structuredClone(notices),
    ...(snapshot.optIns !== undefined
      ? { optIns: new Set(snapshot.optIns) }
      : {}),
  };
}

function buildOverviewView(
  snapshot: SourceReviewSnapshot,
  recordedAcceptIds: ReadonlySet<string>,
  deferredIds: ReadonlySet<string>,
  noticeMessage: string | null,
): PickerView {
  const reviewView = sourceReviewView(snapshot);
  const revision = snapshot.state.list.revision;
  const outstandingCount = snapshot.state.waiting.length;
  const body: ViewNode[] = [
    ...renderNoticeBanner(noticeMessage),
    renderActiveCopySection(snapshot.state),
    renderOverviewNavigation(
      revision,
      outstandingCount,
      recordedAcceptIds,
      deferredIds,
    ),
    ...reviewView.body,
  ];
  const announcement =
    noticeMessage ??
    reviewView.announcement ??
    (outstandingCount === 0 ? "No pending source changes to review." : null);
  return {
    title: reviewView.title,
    body,
    announcement,
  };
}

function buildFocusedView(
  snapshot: SourceReviewSnapshot,
  entry: SourceEntry,
  position: number,
  total: number,
  noticeMessage: string | null,
): PickerView {
  const revision = snapshot.state.list.revision;
  const focused = focusedSnapshotFor(snapshot, entry);
  const reviewView = sourceReviewView(focused);
  const navSection = el(
    "section",
    { "aria-label": "Entry navigation" },
    el(
      "p",
      {},
      `Entry ${position} of ${total} pending at revision ${revision}.`,
    ),
    actionForm(
      OVERVIEW_SOURCE_REVIEW_ACTION,
      { revision: String(revision) },
      el("button", { type: "submit" }, "Return to overview"),
    ),
  );
  const body: ViewNode[] = [
    ...renderNoticeBanner(noticeMessage),
    renderActiveCopySection(snapshot.state),
    navSection,
    ...reviewView.body,
  ];
  const announcement =
    noticeMessage ??
    `Reviewing pending source ${entry.name} (${position} of ${total}) at revision ${revision}.`;
  return {
    title: reviewView.title,
    body,
    announcement,
  };
}

function copyIntentions(
  items: readonly SourceReviewIntention[],
): readonly SourceReviewIntention[] {
  return items.map(copyIntention);
}

function copyIntention(item: SourceReviewIntention): SourceReviewIntention {
  return item.kind === "accept-source"
    ? { ...item, proposedState: structuredClone(item.proposedState) }
    : { ...item };
}

function entryContent(entry: SourceEntry): string {
  return JSON.stringify(entry);
}

/**
 * Create an offline sequential review inbox over an injected snapshot reader.
 */
export function createSourceReviewInbox(
  options: SourceReviewInboxOptions,
): SourceReviewInbox {
  let trackedRevision: number | null = null;
  const recordedAcceptIds = new Map<string, string>();
  const deferredIds = new Map<string, string>();
  const recordedIntentions: SourceReviewIntention[] = [];

  function syncRevision(currentRevision: number): void {
    if (trackedRevision !== null && trackedRevision !== currentRevision) {
      recordedAcceptIds.clear();
      deferredIds.clear();
    }
    trackedRevision = currentRevision;
  }

  function syncEntries(waiting: readonly SourceEntry[]): void {
    const currentEntries = new Map(
      waiting.map((entry) => [entry.id, entryContent(entry)]),
    );
    for (const [id, content] of recordedAcceptIds) {
      if (currentEntries.get(id) !== content) recordedAcceptIds.delete(id);
    }
    for (const [id, content] of deferredIds) {
      if (currentEntries.get(id) !== content) deferredIds.delete(id);
    }
  }

  function nextOutstandingEntry(
    waiting: readonly SourceEntry[],
  ): SourceEntry | undefined {
    return waiting.find(
      (entry) =>
        recordedAcceptIds.get(entry.id) !== entryContent(entry) &&
        deferredIds.get(entry.id) !== entryContent(entry),
    );
  }

  function overviewResult(
    snapshot: SourceReviewSnapshot,
    intention: SourceReviewIntention | null,
    noticeMessage: string | null,
  ): SourceReviewInboxStepResult {
    return {
      status: "overview",
      revision: snapshot.state.list.revision,
      outstandingCount: snapshot.state.waiting.length,
      focusedSourceId: null,
      intention,
      intentions: copyIntentions(recordedIntentions),
      view: buildOverviewView(
        snapshot,
        new Set(recordedAcceptIds.keys()),
        new Set(deferredIds.keys()),
        noticeMessage,
      ),
    };
  }

  function focusedResult(
    snapshot: SourceReviewSnapshot,
    entry: SourceEntry,
    intention: SourceReviewIntention | null,
    noticeMessage: string | null,
  ): SourceReviewInboxStepResult {
    const total = snapshot.state.waiting.length;
    const index = snapshot.state.waiting.findIndex(
      (item) => item.id === entry.id,
    );
    const position = index >= 0 ? index + 1 : 1;
    return {
      status: "reviewing",
      revision: snapshot.state.list.revision,
      outstandingCount: total,
      focusedSourceId: entry.id,
      intention,
      intentions: copyIntentions(recordedIntentions),
      view: buildFocusedView(snapshot, entry, position, total, noticeMessage),
    };
  }

  function supersededResult(
    snapshot: SourceReviewSnapshot,
    message: string,
  ): SourceReviewInboxStepResult {
    recordedAcceptIds.clear();
    deferredIds.clear();
    trackedRevision = snapshot.state.list.revision;
    return {
      status: "superseded",
      revision: snapshot.state.list.revision,
      outstandingCount: snapshot.state.waiting.length,
      focusedSourceId: null,
      intention: null,
      intentions: copyIntentions(recordedIntentions),
      message,
      view: buildOverviewView(
        snapshot,
        new Set(recordedAcceptIds.keys()),
        new Set(deferredIds.keys()),
        message,
      ),
    };
  }

  function rejectedResult(
    snapshot: SourceReviewSnapshot,
    reason: SourceReviewRejectionReason,
    message: string,
  ): SourceReviewInboxStepResult {
    return {
      status: "rejected",
      reason,
      revision: snapshot.state.list.revision,
      outstandingCount: snapshot.state.waiting.length,
      focusedSourceId: null,
      intention: null,
      intentions: copyIntentions(recordedIntentions),
      message,
      view: buildOverviewView(
        snapshot,
        new Set(recordedAcceptIds.keys()),
        new Set(deferredIds.keys()),
        message,
      ),
    };
  }

  function open(): SourceReviewInboxStepResult {
    const snapshot = cloneSnapshot(options.readSnapshot());
    syncRevision(snapshot.state.list.revision);
    syncEntries(snapshot.state.waiting);
    return overviewResult(snapshot, null, null);
  }

  function submit(values: ActionValues): SourceReviewInboxStepResult {
    const snapshot = cloneSnapshot(options.readSnapshot());
    const currentRevision = snapshot.state.list.revision;
    syncRevision(currentRevision);
    syncEntries(snapshot.state.waiting);
    const action = singleValue(values, "action");

    if (
      action === NEXT_SOURCE_REVIEW_ACTION ||
      action === OVERVIEW_SOURCE_REVIEW_ACTION
    ) {
      const rawRevision = singleValue(values, "revision");
      const submittedRevision =
        rawRevision === undefined ? undefined : parseRevision(rawRevision);
      if (submittedRevision === undefined) {
        syncRevision(currentRevision);
        return rejectedResult(
          snapshot,
          "invalid-selection",
          "The submitted navigation request is missing a valid revision.",
        );
      }
      if (submittedRevision !== currentRevision) {
        return supersededResult(
          snapshot,
          `A newer source list (revision ${currentRevision}) superseded revision ${submittedRevision}. Review the updated list below.`,
        );
      }
      syncRevision(currentRevision);
      if (action === OVERVIEW_SOURCE_REVIEW_ACTION) {
        return overviewResult(snapshot, null, null);
      }
      const next = nextOutstandingEntry(snapshot.state.waiting);
      if (next === undefined) {
        return overviewResult(
          snapshot,
          null,
          snapshot.state.waiting.length === 0
            ? "No pending sources require review."
            : "All pending sources have already been reviewed or left pending in this pass.",
        );
      }
      return focusedResult(snapshot, next, null, null);
    }

    if (
      action !== ACCEPT_SOURCE_ACTION &&
      action !== LEAVE_SOURCE_PENDING_ACTION &&
      action !== CANCEL_SOURCE_REVIEW_ACTION
    ) {
      syncRevision(currentRevision);
      return rejectedResult(
        snapshot,
        "invalid-action",
        "Unsupported or missing source review action.",
      );
    }

    const submittedRevision = parseRevision(
      singleValue(values, "revision") ?? "",
    );
    if (submittedRevision === undefined) {
      return rejectedResult(
        snapshot,
        "invalid-selection",
        "The submitted review request is missing a valid revision.",
      );
    }
    if (submittedRevision !== currentRevision) {
      return supersededResult(
        snapshot,
        `A newer source list (revision ${currentRevision}) superseded revision ${submittedRevision}. Review the updated list below.`,
      );
    }

    const result = resolveSourceReviewAction(
      values,
      snapshot.state,
      snapshot.optIns !== undefined ? { optIns: snapshot.optIns } : undefined,
    );

    if (result.status === "rejected") {
      if (result.reason === "revision-changed") {
        return supersededResult(
          snapshot,
          `A newer source list (revision ${currentRevision}) superseded the one on screen. Review the updated list below.`,
        );
      }
      syncRevision(currentRevision);
      return rejectedResult(snapshot, result.reason, result.message);
    }

    syncRevision(currentRevision);

    if (result.status === "cancelled") {
      deferredIds.clear();
      const intention: SourceReviewIntention = {
        kind: "cancel-review",
        revision: currentRevision,
        message: result.message,
      };
      recordedIntentions.push(intention);
      return {
        status: "cancelled",
        revision: currentRevision,
        outstandingCount: snapshot.state.waiting.length,
        focusedSourceId: null,
        intention: copyIntention(intention),
        intentions: copyIntentions(recordedIntentions),
        view: buildOverviewView(
          snapshot,
          new Set(recordedAcceptIds.keys()),
          new Set(deferredIds.keys()),
          result.message,
        ),
      };
    }

    if (result.status === "left-pending") {
      const entry = snapshot.state.waiting.find(
        (item) => item.id === result.sourceId,
      );
      if (entry !== undefined)
        deferredIds.set(result.sourceId, entryContent(entry));
      const intention: SourceReviewIntention = {
        kind: "leave-pending",
        sourceId: result.sourceId,
        revision: result.revision,
        changeKind: result.changeKind,
        message: result.message,
      };
      recordedIntentions.push(intention);
      return overviewResult(snapshot, copyIntention(intention), result.message);
    }

    const acceptedEntry = snapshot.state.waiting.find(
      (item) => item.id === result.sourceId,
    );
    if (acceptedEntry !== undefined) {
      recordedAcceptIds.set(result.sourceId, entryContent(acceptedEntry));
    }
    deferredIds.delete(result.sourceId);
    const intention: SourceReviewIntention = {
      kind: "accept-source",
      sourceId: result.sourceId,
      revision: result.revision,
      changeKind: result.changeKind,
      proposedState: structuredClone(result.nextState),
      message: result.message,
    };
    recordedIntentions.push(intention);

    const next = nextOutstandingEntry(snapshot.state.waiting);
    if (next !== undefined) {
      return focusedResult(
        snapshot,
        next,
        copyIntention(intention),
        result.message,
      );
    }
    return overviewResult(snapshot, copyIntention(intention), result.message);
  }

  return {
    open,
    submit,
    intentions: () => copyIntentions(recordedIntentions),
  };
}
