/**
 * Standalone offline picker page for reviewing source list updates.
 * Composes createSourceReviewInbox, sourceReviewRevisionCatchupView, and
 * buildSharedDestinationReport over supplied active and proposed snapshots.
 * Records review intentions to an in-memory recorder only. Never fetches
 * updates, activates sources, or persists configuration.
 *
 * HOLD pending #71.
 */

import type {
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { validateSource } from "../../connectors/src/source-list.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { activeEnabledLabel } from "./source-entry-labels.ts";
import { renderSourceInboxLimitDetails } from "./source-inbox-limit-details.ts";
import { type SourceReviewRejectionReason } from "./source-review-actions.ts";
import {
  createSourceReviewInbox,
  NEXT_SOURCE_REVIEW_ACTION,
  type SourceReviewInboxStepResult,
  type SourceReviewIntention,
  type SourceReviewSnapshot,
} from "./source-review-inbox.ts";
import { sourceReviewRevisionCatchupView } from "./source-review-revision-catchup.ts";
import { buildSharedDestinationReport } from "./source-review-shared-destination.ts";

export const INSPECT_LATEST_CHANGE_ACTION = "inspect-latest-source-change";
export const RETURN_TO_INBOX_ACTION = "return-to-review-inbox";

export type SourceUpdateReviewRecorder = {
  record(intention: SourceReviewIntention): void;
  intentions(): readonly SourceReviewIntention[];
};

export type SourceUpdateReviewPageOptions = {
  /** Baseline active source list currently in use (never mutated). */
  readonly activeSnapshot: SourceReviewSnapshot;
  /** Initial proposed source list to review (never mutated). */
  readonly proposedSnapshot: SourceReviewSnapshot;
  /** Optional pull reader for checking newer proposed snapshots offline. */
  readonly readProposedSnapshot?: () => SourceReviewSnapshot;
  /** Optional intervening snapshots used by the revision catch-up view. */
  readonly history?: readonly SourceReviewSnapshot[];
  /** Optional read-only opt-in source IDs. */
  readonly optIns?: ReadonlySet<string>;
  /** Optional in-memory recorder for emitted review intentions. */
  readonly recorder?: SourceUpdateReviewRecorder;
};

export type SourceUpdateReviewPageStatus =
  SourceReviewInboxStepResult["status"] | "inspecting-change" | "fallback";

export type SourceUpdateReviewPageStep = {
  readonly status: SourceUpdateReviewPageStatus;
  readonly reason?: SourceReviewRejectionReason;
  readonly revision: number;
  readonly outstandingCount: number;
  readonly focusedSourceId: string | null;
  readonly intention: SourceReviewIntention | null;
  readonly intentions: readonly SourceReviewIntention[];
  readonly preservedNotices: readonly SourceNotice[];
  readonly fallbackActive: boolean;
  readonly proposalChangedDuringReview: boolean;
  readonly message: string | null;
  readonly view: PickerView;
};

export type SourceUpdateReviewPage = {
  open(): SourceUpdateReviewPageStep;
  submit(values: ActionValues): SourceUpdateReviewPageStep;
  proposeSnapshot(next: SourceReviewSnapshot): SourceUpdateReviewPageStep;
  reportUnreadableUpdate(message?: string): SourceUpdateReviewPageStep;
  intentions(): readonly SourceReviewIntention[];
};

function copyIntention(item: SourceReviewIntention): SourceReviewIntention {
  return item.kind === "accept-source"
    ? { ...item, proposedState: structuredClone(item.proposedState) }
    : { ...item };
}

function copyIntentions(
  items: readonly SourceReviewIntention[],
): readonly SourceReviewIntention[] {
  return items.map(copyIntention);
}

/**
 * Create a simple in-memory recorder for source review intentions.
 */
export function createInMemoryReviewRecorder(): SourceUpdateReviewRecorder {
  const recorded: SourceReviewIntention[] = [];
  return {
    record(intention: SourceReviewIntention): void {
      recorded.push(copyIntention(intention));
    },
    intentions(): readonly SourceReviewIntention[] {
      return copyIntentions(recorded);
    },
  };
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

function isValidEntry(value: unknown): value is SourceEntry {
  try {
    validateSource(value);
    return true;
  } catch {
    return false;
  }
}

function isValidNotice(value: unknown): value is SourceNotice {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const notice = value as Record<string, unknown>;
  return (
    typeof notice.kind === "string" &&
    typeof notice.message === "string" &&
    (notice.id === undefined || typeof notice.id === "string")
  );
}

function validateSnapshot(value: unknown): SourceReviewSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Snapshot must be an object");
  }
  const candidate = value as Record<string, unknown>;
  const state = candidate.state;
  if (!state || typeof state !== "object" || Array.isArray(state)) {
    throw new Error("Snapshot state is missing or invalid");
  }
  const list = (state as Record<string, unknown>).list;
  if (!list || typeof list !== "object" || Array.isArray(list)) {
    throw new Error("Snapshot source list is missing or invalid");
  }
  const listRecord = list as Record<string, unknown>;
  if (
    listRecord.format !== 1 ||
    typeof listRecord.revision !== "number" ||
    !Number.isSafeInteger(listRecord.revision) ||
    listRecord.revision < 0 ||
    !Array.isArray(listRecord.sources) ||
    !listRecord.sources.every(isValidEntry)
  ) {
    throw new Error("Snapshot source list is unreadable");
  }
  const waiting = (state as Record<string, unknown>).waiting;
  if (!Array.isArray(waiting) || !waiting.every(isValidEntry)) {
    throw new Error("Snapshot waiting list is unreadable");
  }
  const notices = candidate.notices;
  if (!Array.isArray(notices) || !notices.every(isValidNotice)) {
    throw new Error("Snapshot notices are unreadable");
  }
  return cloneSnapshot(value as SourceReviewSnapshot);
}

function snapshotFingerprint(snapshot: SourceReviewSnapshot): string {
  return JSON.stringify({
    revision: snapshot.state.list.revision,
    sources: snapshot.state.list.sources,
    waiting: snapshot.state.waiting,
  });
}

function singleValue(values: ActionValues, key: string): string | undefined {
  const list = Object.hasOwn(values, key) ? values[key] : undefined;
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return typeof list[0] === "string" ? list[0] : undefined;
}

function mergedOptIns(
  snapshot: SourceReviewSnapshot,
  explicitOptIns: ReadonlySet<string> | undefined,
): ReadonlySet<string> {
  return new Set(explicitOptIns ?? snapshot.optIns ?? []);
}

function mergeNotices(
  baseNotices: readonly SourceNotice[],
  fallbackNotice: SourceNotice | null,
): SourceNotice[] {
  const merged = structuredClone([...baseNotices]);
  if (fallbackNotice !== null) {
    const alreadyPresent = merged.some(
      (notice) =>
        notice.kind === fallbackNotice.kind &&
        notice.message === fallbackNotice.message,
    );
    if (!alreadyPresent) {
      merged.push(fallbackNotice);
    }
  }
  return merged;
}

function renderCurrentlyUsedDestinations(activeState: SourceState): ViewNode {
  const sources = activeState.list.sources;
  const revision = activeState.list.revision;
  return el(
    "section",
    { "aria-label": "Currently used destinations" },
    el("h2", {}, `Currently used destinations (active revision ${revision})`),
    el(
      "p",
      {},
      "These destinations are currently in use. Reviewing proposed updates only records an intention in memory.",
    ),
    ...(sources.length > 0
      ? [
          el(
            "ul",
            {},
            ...sources.map((entry) =>
              el(
                "li",
                {},
                el("strong", {}, entry.name),
                " (",
                el("code", {}, entry.id),
                ") — ",
                el("code", {}, entry.baseUrl),
                ` (${entry.connector}, ${activeEnabledLabel(entry)})`,
              ),
            ),
          ),
        ]
      : [el("p", {}, "No active destinations are currently configured.")]),
  );
}

function renderSharedDestinationNotice(
  state: SourceState,
  optIns: ReadonlySet<string>,
): ViewNode[] {
  const report = buildSharedDestinationReport(state, { optIns });
  if (report.sharedGroups.length === 0) return [];
  return [
    el(
      "section",
      { "aria-label": "Shared destinations" },
      el("h2", {}, "Shared destinations"),
      el("p", {}, report.independentReviewNotice),
      el(
        "ul",
        {},
        ...report.sharedGroups.map((group) =>
          el(
            "li",
            {},
            el("code", {}, group.baseUrl),
            ": ",
            ...group.entries.flatMap((entry, index) => [
              ...(index > 0 ? [", "] : []),
              el("strong", {}, entry.name),
              " (",
              el("code", {}, entry.id),
              `, ${entry.scope})`,
            ]),
          ),
        ),
      ),
    ),
  ];
}

function renderProposalChangedBanner(
  currentRevision: number,
  previousRevision: number | null,
): ViewNode {
  const detail =
    previousRevision !== null && previousRevision !== currentRevision
      ? `Proposal changed during review from revision ${previousRevision} to revision ${currentRevision}. Review the currently used destination below before deciding.`
      : `Proposal changed during review at revision ${currentRevision}. Review the currently used destination below before deciding.`;
  return el(
    "section",
    { "aria-label": "Proposal changed during review" },
    el("h2", {}, "Proposal changed during review"),
    el("p", {}, detail),
    actionForm(
      INSPECT_LATEST_CHANGE_ACTION,
      { revision: String(currentRevision) },
      el("button", { type: "submit" }, "Inspect latest change"),
    ),
  );
}

function renderFallbackBanner(
  revision: number,
  message: string,
  preservedNotices: readonly SourceNotice[],
): ViewNode {
  return el(
    "section",
    { "aria-label": "Update fallback notice" },
    el("h2", {}, `Fallback to previous good snapshot (revision ${revision})`),
    el("p", {}, message),
    ...(preservedNotices.length > 0
      ? [
          el("h3", {}, "Preserved pending notices"),
          el(
            "ul",
            {},
            ...preservedNotices.map((notice) =>
              el(
                "li",
                {},
                notice.id !== undefined
                  ? `${notice.message} (${notice.id})`
                  : notice.message,
              ),
            ),
          ),
        ]
      : []),
  );
}

function effectiveSnapshot(
  base: SourceReviewSnapshot,
  optIns: ReadonlySet<string> | undefined,
  fallbackNotice: SourceNotice | null,
): SourceReviewSnapshot {
  const cloned = cloneSnapshot(base);
  const notices = mergeNotices(cloned.notices, fallbackNotice);
  return {
    state: cloned.state,
    notices,
    optIns: mergedOptIns(cloned, optIns),
  };
}

function withPreservedNoticesView(
  baseView: PickerView,
  options: {
    readonly activeState: SourceState;
    readonly currentState: SourceState;
    readonly optIns: ReadonlySet<string>;
    readonly proposalChanged: boolean;
    readonly currentRevision: number;
    readonly previousRevision: number | null;
    readonly fallbackMessage: string | null;
    readonly preservedNotices: readonly SourceNotice[];
    readonly catchupBody: readonly ViewNode[];
    readonly limitDetailsNode: ViewNode;
  },
): PickerView {
  const body: ViewNode[] = [];
  if (options.fallbackMessage !== null) {
    body.push(
      renderFallbackBanner(
        options.currentRevision,
        options.fallbackMessage,
        options.preservedNotices,
      ),
    );
  }
  if (options.proposalChanged) {
    body.push(
      renderProposalChangedBanner(
        options.currentRevision,
        options.previousRevision,
      ),
    );
  }
  body.push(renderCurrentlyUsedDestinations(options.activeState));
  body.push(
    ...renderSharedDestinationNotice(options.currentState, options.optIns),
  );
  body.push(...options.catchupBody);
  body.push(options.limitDetailsNode);
  body.push(...baseView.body);

  return {
    title: baseView.title,
    body,
    announcement: options.fallbackMessage ?? baseView.announcement,
  };
}

/**
 * Create a standalone offline review page over supplied active and proposed
 * source snapshots.
 */
export function createSourceUpdateReviewPage(
  options: SourceUpdateReviewPageOptions,
): SourceUpdateReviewPage {
  const activeSnapshot = validateSnapshot(options.activeSnapshot);
  let lastGoodSnapshot = validateSnapshot(options.proposedSnapshot);
  let previousGoodSnapshot: SourceReviewSnapshot | null = null;
  let lastGoodFingerprint = snapshotFingerprint(lastGoodSnapshot);
  const changeHistory: SourceReviewSnapshot[] = (options.history ?? []).map(
    validateSnapshot,
  );
  const explicitOptIns =
    options.optIns !== undefined ? new Set(options.optIns) : undefined;
  const recorder = options.recorder ?? createInMemoryReviewRecorder();

  let fallbackNotice: SourceNotice | null = null;
  let proposalChangedDuringReview = false;
  let inspectedSnapshotFingerprint: string | null = null;
  let lastRecordedCount = 0;

  function currentSnapshot(): SourceReviewSnapshot {
    return effectiveSnapshot(lastGoodSnapshot, explicitOptIns, fallbackNotice);
  }

  const inbox = createSourceReviewInbox({
    readSnapshot: () => currentSnapshot(),
  });

  function syncRecorder(): SourceReviewIntention | null {
    const all = inbox.intentions();
    let newest: SourceReviewIntention | null = null;
    while (lastRecordedCount < all.length) {
      newest = all[lastRecordedCount];
      recorder.record(newest);
      lastRecordedCount += 1;
    }
    return newest !== null ? copyIntention(newest) : null;
  }

  function applyCandidateSnapshot(candidate: SourceReviewSnapshot): boolean {
    const nextFingerprint = snapshotFingerprint(candidate);
    fallbackNotice = null;
    if (nextFingerprint === lastGoodFingerprint) {
      lastGoodSnapshot = candidate;
      return false;
    }
    previousGoodSnapshot = cloneSnapshot(lastGoodSnapshot);
    if (
      previousGoodSnapshot.state.list.revision < candidate.state.list.revision
    ) {
      changeHistory.push(cloneSnapshot(previousGoodSnapshot));
    }
    lastGoodSnapshot = candidate;
    lastGoodFingerprint = nextFingerprint;
    proposalChangedDuringReview = true;
    return true;
  }

  function refreshFromReader(): {
    changed: boolean;
    failed: boolean;
    message: string | null;
  } {
    if (options.readProposedSnapshot === undefined) {
      return { changed: false, failed: false, message: null };
    }
    try {
      const candidate = validateSnapshot(options.readProposedSnapshot());
      const changed = applyCandidateSnapshot(candidate);
      return { changed, failed: false, message: null };
    } catch (error) {
      const reason =
        error instanceof Error && error.message.length > 0
          ? error.message
          : "snapshot could not be parsed";
      const message = `Newer source snapshot could not be read (${reason}). Showing the previous good snapshot (revision ${lastGoodSnapshot.state.list.revision}) with pending notices preserved.`;
      fallbackNotice = {
        kind: "update-failed",
        message,
      };
      return { changed: false, failed: true, message };
    }
  }

  function buildCatchupNodes(
    reviewed: SourceReviewSnapshot,
    current: SourceReviewSnapshot,
    optIns: ReadonlySet<string>,
  ): readonly ViewNode[] {
    const catchupView = sourceReviewRevisionCatchupView({
      reviewed,
      current,
      history: changeHistory,
      optIns,
    });
    return catchupView.body.slice(0, 1);
  }

  function wrapInboxResult(
    result: SourceReviewInboxStepResult,
    optionsOverride?: { readonly fallbackMessage?: string | null },
  ): SourceUpdateReviewPageStep {
    syncRecorder();
    const snapshot = currentSnapshot();
    const optIns = mergedOptIns(snapshot, explicitOptIns);
    const fallbackMessage =
      optionsOverride?.fallbackMessage ?? fallbackNotice?.message ?? null;
    const comparedFrom = previousGoodSnapshot ?? activeSnapshot;
    const catchupBody = buildCatchupNodes(activeSnapshot, snapshot, optIns);
    const limitDetailsNode = renderSourceInboxLimitDetails({
      activeState: activeSnapshot.state,
      previousState: comparedFrom.state,
      proposedState: snapshot.state,
      optIns,
    });
    const view = withPreservedNoticesView(result.view, {
      activeState: activeSnapshot.state,
      currentState: snapshot.state,
      optIns,
      proposalChanged: proposalChangedDuringReview,
      currentRevision: snapshot.state.list.revision,
      previousRevision: previousGoodSnapshot?.state.list.revision ?? null,
      fallbackMessage,
      preservedNotices: snapshot.notices,
      catchupBody,
      limitDetailsNode,
    });

    return {
      status: result.status,
      ...(result.status === "rejected" ? { reason: result.reason } : {}),
      revision: result.revision,
      outstandingCount: result.outstandingCount,
      focusedSourceId: result.focusedSourceId,
      intention: result.intention,
      intentions: copyIntentions(recorder.intentions()),
      preservedNotices: structuredClone([...snapshot.notices]),
      fallbackActive: fallbackMessage !== null,
      proposalChangedDuringReview,
      message:
        fallbackMessage ??
        (result.status === "superseded" || result.status === "rejected"
          ? result.message
          : (result.intention?.message ?? null)),
      view,
    };
  }

  function buildFallbackStep(message: string): SourceUpdateReviewPageStep {
    const overview = inbox.open();
    const snapshot = currentSnapshot();
    const optIns = mergedOptIns(snapshot, explicitOptIns);
    const comparedFrom = previousGoodSnapshot ?? activeSnapshot;
    const catchupBody = buildCatchupNodes(activeSnapshot, snapshot, optIns);
    const limitDetailsNode = renderSourceInboxLimitDetails({
      activeState: activeSnapshot.state,
      previousState: comparedFrom.state,
      proposedState: snapshot.state,
      optIns,
    });
    const view = withPreservedNoticesView(overview.view, {
      activeState: activeSnapshot.state,
      currentState: snapshot.state,
      optIns,
      proposalChanged: proposalChangedDuringReview,
      currentRevision: snapshot.state.list.revision,
      previousRevision: previousGoodSnapshot?.state.list.revision ?? null,
      fallbackMessage: message,
      preservedNotices: snapshot.notices,
      catchupBody,
      limitDetailsNode,
    });
    return {
      status: "fallback",
      revision: snapshot.state.list.revision,
      outstandingCount: snapshot.state.waiting.length,
      focusedSourceId: null,
      intention: null,
      intentions: copyIntentions(recorder.intentions()),
      preservedNotices: structuredClone([...snapshot.notices]),
      fallbackActive: true,
      proposalChangedDuringReview,
      message,
      view,
    };
  }

  function buildInspectChangeStep(): SourceUpdateReviewPageStep {
    const snapshot = currentSnapshot();
    inspectedSnapshotFingerprint = snapshotFingerprint(lastGoodSnapshot);
    const optIns = mergedOptIns(snapshot, explicitOptIns);
    const comparedFrom = previousGoodSnapshot ?? activeSnapshot;
    const catchupView = sourceReviewRevisionCatchupView({
      reviewed: comparedFrom,
      current: snapshot,
      history: changeHistory,
      optIns,
    });
    const limitDetailsNode = renderSourceInboxLimitDetails({
      activeState: activeSnapshot.state,
      previousState: comparedFrom.state,
      proposedState: snapshot.state,
      optIns,
    });
    const revision = snapshot.state.list.revision;
    const body: ViewNode[] = [
      renderCurrentlyUsedDestinations(activeSnapshot.state),
      ...renderSharedDestinationNotice(snapshot.state, optIns),
      ...(proposalChangedDuringReview
        ? [
            el(
              "p",
              { role: "status" },
              "Proposal changed during review. Inspect the latest change before returning to the remaining inbox.",
            ),
          ]
        : []),
      ...catchupView.body.slice(0, 1),
      limitDetailsNode,
      el(
        "section",
        { "aria-label": "Return to inbox" },
        actionForm(
          RETURN_TO_INBOX_ACTION,
          { revision: String(revision) },
          el("button", { type: "submit" }, "Return to remaining inbox"),
        ),
      ),
    ];
    return {
      status: "inspecting-change",
      revision,
      outstandingCount: snapshot.state.waiting.length,
      focusedSourceId: null,
      intention: null,
      intentions: copyIntentions(recorder.intentions()),
      preservedNotices: structuredClone([...snapshot.notices]),
      fallbackActive: fallbackNotice !== null,
      proposalChangedDuringReview,
      message: `Inspecting latest change at revision ${revision} before returning to the remaining inbox.`,
      view: {
        title: `Inspect latest source change (revision ${revision})`,
        body,
        announcement: `Inspecting latest source change at revision ${revision}.`,
      },
    };
  }

  function open(): SourceUpdateReviewPageStep {
    const refresh = refreshFromReader();
    if (refresh.failed && refresh.message !== null) {
      return buildFallbackStep(refresh.message);
    }
    return wrapInboxResult(inbox.open());
  }

  function submit(values: ActionValues): SourceUpdateReviewPageStep {
    const refresh = refreshFromReader();
    const action = singleValue(values, "action");

    if (action === INSPECT_LATEST_CHANGE_ACTION) {
      if (refresh.failed && refresh.message !== null) {
        return buildFallbackStep(refresh.message);
      }
      return buildInspectChangeStep();
    }

    if (action === RETURN_TO_INBOX_ACTION) {
      if (refresh.failed && refresh.message !== null) {
        return buildFallbackStep(refresh.message);
      }
      const submittedRevision = singleValue(values, "revision");
      if (
        refresh.changed ||
        submittedRevision !== String(lastGoodSnapshot.state.list.revision) ||
        inspectedSnapshotFingerprint !== lastGoodFingerprint
      ) {
        proposalChangedDuringReview = true;
        return buildInspectChangeStep();
      }
      proposalChangedDuringReview = false;
      const revision = String(lastGoodSnapshot.state.list.revision);
      return wrapInboxResult(
        inbox.submit({
          action: [NEXT_SOURCE_REVIEW_ACTION],
          revision: [revision],
        }),
      );
    }

    if (refresh.failed && refresh.message !== null) {
      return buildFallbackStep(refresh.message);
    }

    return wrapInboxResult(inbox.submit(values));
  }

  function proposeSnapshot(
    next: SourceReviewSnapshot,
  ): SourceUpdateReviewPageStep {
    try {
      const candidate = validateSnapshot(next);
      applyCandidateSnapshot(candidate);
      return wrapInboxResult(inbox.open());
    } catch (error) {
      const reason =
        error instanceof Error && error.message.length > 0
          ? error.message
          : "snapshot could not be parsed";
      return reportUnreadableUpdate(
        `Newer source snapshot could not be read (${reason}). Showing the previous good snapshot (revision ${lastGoodSnapshot.state.list.revision}) with pending notices preserved.`,
      );
    }
  }

  function reportUnreadableUpdate(
    message?: string,
  ): SourceUpdateReviewPageStep {
    const fallbackMessage =
      message && message.length > 0
        ? message
        : `Newer source snapshot could not be read. Showing the previous good snapshot (revision ${lastGoodSnapshot.state.list.revision}) with pending notices preserved.`;
    fallbackNotice = {
      kind: "update-failed",
      message: fallbackMessage,
    };
    return buildFallbackStep(fallbackMessage);
  }

  return {
    open,
    submit,
    proposeSnapshot,
    reportUnreadableUpdate,
    intentions: () => copyIntentions(recorder.intentions()),
  };
}
