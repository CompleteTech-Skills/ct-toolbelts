/**
 * Offline return-position wrapper around createSourceReviewInbox. Remembers
 * the selected pending source and its neighboring entries when someone enters
 * a review screen, then restores an appropriate remaining control against the
 * latest injected snapshot on return. Emits provisional intentions only; never
 * fetches updates, persists settings, or activates sources.
 */

import type {
  SourceEntry,
  SourceState,
} from "../../connectors/src/source-list.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import { enabledLabel } from "./source-entry-labels.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceEntryDigest,
  type SourceReviewChangeKind,
  type SourceReviewRejectionReason,
} from "./source-review-actions.ts";
import {
  createSourceReviewInbox,
  NEXT_SOURCE_REVIEW_ACTION,
  OVERVIEW_SOURCE_REVIEW_ACTION,
  type SourceReviewInbox,
  type SourceReviewInboxOptions,
  type SourceReviewInboxStepResult,
  type SourceReviewIntention,
  type SourceReviewSnapshot,
} from "./source-review-inbox.ts";

export const OPEN_SOURCE_REVIEW_ENTRY_ACTION = "review-source-entry";
export const RETURN_TO_SOURCE_REVIEW_INBOX_ACTION =
  "return-source-review-inbox";

export type SourceReviewReturnReason =
  | "none"
  | "same-entry"
  | "proposal-changed"
  | "revision-changed"
  | "selected-resolved"
  | "empty-inbox";

export type RememberedSourcePlace = {
  readonly sourceId: string;
  readonly sourceName: string;
  readonly revision: number;
  readonly entryDigest: string;
  readonly changeKind: SourceReviewChangeKind;
  readonly index: number;
  /** Preceding pending source IDs, ordered nearest-first. */
  readonly beforeIds: readonly string[];
  /** Following pending source IDs, ordered nearest-first. */
  readonly afterIds: readonly string[];
  /** Full pending source ID order when the entry was selected. */
  readonly snapshotWaitingIds: readonly string[];
};

export type SourceReviewReturnPositionOptions = SourceReviewInboxOptions;

export type SourceReviewReturnPositionStepResult =
  SourceReviewInboxStepResult & {
    readonly place: RememberedSourcePlace | null;
    readonly returnTargetSourceId: string | null;
    readonly returnReason: SourceReviewReturnReason;
    readonly resolvedSourceIds: readonly string[];
    readonly addedSourceIds: readonly string[];
    readonly proposalChanged: boolean;
    readonly revisionChanged: boolean;
    readonly requiresReviewBeforeIntention: boolean;
  };

export type SourceReviewReturnPosition = {
  open(): SourceReviewReturnPositionStepResult;
  openEntry(sourceId: string): SourceReviewReturnPositionStepResult;
  returnToInbox(): SourceReviewReturnPositionStepResult;
  submit(values: ActionValues): SourceReviewReturnPositionStepResult;
  intentions(): readonly SourceReviewIntention[];
  place(): RememberedSourcePlace | null;
};

type ReturnResolution = {
  readonly returnTargetSourceId: string | null;
  readonly returnReason: SourceReviewReturnReason;
  readonly resolvedSourceIds: readonly string[];
  readonly addedSourceIds: readonly string[];
  readonly proposalChanged: boolean;
  readonly revisionChanged: boolean;
  readonly requiresReviewBeforeIntention: boolean;
  readonly changedEntry: SourceEntry | null;
  readonly changedActiveEntry: SourceEntry | undefined;
  readonly message: string | null;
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

function changeKindFor(
  state: SourceState,
  entryId: string,
): SourceReviewChangeKind {
  return state.list.sources.some((source) => source.id === entryId)
    ? "address-changed"
    : "new-source";
}

function safeDomId(prefix: string, raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "-");
  return `${prefix}-${cleaned}`;
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function copyPlace(
  place: RememberedSourcePlace | null,
): RememberedSourcePlace | null {
  if (place === null) return null;
  return {
    ...place,
    beforeIds: [...place.beforeIds],
    afterIds: [...place.afterIds],
    snapshotWaitingIds: [...place.snapshotWaitingIds],
  };
}

function capturePlace(
  snapshot: SourceReviewSnapshot,
  entry: SourceEntry,
): RememberedSourcePlace {
  const waiting = snapshot.state.waiting;
  const index = waiting.findIndex((item) => item.id === entry.id);
  const safeIndex = index >= 0 ? index : 0;
  const beforeIds = waiting
    .slice(0, safeIndex)
    .reverse()
    .map((item) => item.id);
  const afterIds = waiting.slice(safeIndex + 1).map((item) => item.id);
  return {
    sourceId: entry.id,
    sourceName: entry.name,
    revision: snapshot.state.list.revision,
    entryDigest: sourceEntryDigest(entry),
    changeKind: changeKindFor(snapshot.state, entry.id),
    index: safeIndex,
    beforeIds,
    afterIds,
    snapshotWaitingIds: waiting.map((item) => item.id),
  };
}

function resolvePlaceOnReturn(
  snapshot: SourceReviewSnapshot,
  remembered: RememberedSourcePlace,
): ReturnResolution {
  const waiting = snapshot.state.waiting;
  const currentRevision = snapshot.state.list.revision;
  const waitingById = new Map(waiting.map((entry) => [entry.id, entry]));
  const rememberedSet = new Set(remembered.snapshotWaitingIds);
  const revisionChanged = currentRevision !== remembered.revision;

  const resolvedSourceIds = remembered.snapshotWaitingIds.filter(
    (id) => !waitingById.has(id),
  );
  const addedSourceIds = waiting
    .map((entry) => entry.id)
    .filter((id) => !rememberedSet.has(id));

  const resolvedNote =
    resolvedSourceIds.length > 0
      ? `Resolved since you left: ${resolvedSourceIds.join(", ")}.`
      : null;
  const addedNote =
    addedSourceIds.length > 0
      ? `Newly added: ${addedSourceIds.join(", ")}.`
      : null;
  const revisionNote = revisionChanged
    ? `Source list revision changed from ${remembered.revision} to ${currentRevision}.`
    : null;

  if (waiting.length === 0) {
    const parts = [
      revisionNote,
      resolvedNote,
      "No pending sources remain to review.",
    ].filter((part): part is string => part !== null);
    return {
      returnTargetSourceId: null,
      returnReason: "empty-inbox",
      resolvedSourceIds,
      addedSourceIds,
      proposalChanged: false,
      revisionChanged,
      requiresReviewBeforeIntention: false,
      changedEntry: null,
      changedActiveEntry: undefined,
      message: parts.join(" "),
    };
  }

  const currentSelected = waitingById.get(remembered.sourceId);
  if (currentSelected !== undefined) {
    const currentDigest = sourceEntryDigest(currentSelected);
    const currentKind = changeKindFor(snapshot.state, currentSelected.id);
    const entryModified =
      currentDigest !== remembered.entryDigest ||
      currentKind !== remembered.changeKind;

    if (entryModified || revisionChanged) {
      const parts = [
        revisionNote,
        `The proposal for ${currentSelected.name} (${currentSelected.id}) changed since you selected it. Review the new details below before recording any new intention.`,
        resolvedNote,
        addedNote,
      ].filter((part): part is string => part !== null);
      return {
        returnTargetSourceId: currentSelected.id,
        returnReason: entryModified ? "proposal-changed" : "revision-changed",
        resolvedSourceIds,
        addedSourceIds,
        proposalChanged: entryModified || revisionChanged,
        revisionChanged,
        requiresReviewBeforeIntention: true,
        changedEntry: currentSelected,
        changedActiveEntry: snapshot.state.list.sources.find(
          (source) => source.id === currentSelected.id,
        ),
        message: parts.join(" "),
      };
    }

    const parts = [
      `Returned to ${currentSelected.name} (${currentSelected.id}) at revision ${currentRevision}.`,
      resolvedNote,
      addedNote,
    ].filter((part): part is string => part !== null);
    return {
      returnTargetSourceId: currentSelected.id,
      returnReason: "same-entry",
      resolvedSourceIds,
      addedSourceIds,
      proposalChanged: false,
      revisionChanged: false,
      requiresReviewBeforeIntention: false,
      changedEntry: null,
      changedActiveEntry: undefined,
      message: parts.join(" "),
    };
  }

  // Selected source was removed/resolved: choose nearest following neighbor,
  // then nearest preceding neighbor, then first remaining entry.
  const nextNeighborId = remembered.afterIds.find((id) => waitingById.has(id));
  const prevNeighborId = remembered.beforeIds.find((id) => waitingById.has(id));
  const targetId = nextNeighborId ?? prevNeighborId ?? waiting[0].id;
  const targetEntry = waitingById.get(targetId)!;
  const parts = [
    revisionNote,
    `${remembered.sourceName} (${remembered.sourceId}) is no longer pending.`,
    resolvedNote,
    addedNote,
    `Returned to ${targetEntry.name} (${targetEntry.id}).`,
  ].filter((part): part is string => part !== null);

  return {
    returnTargetSourceId: targetId,
    returnReason: revisionChanged ? "revision-changed" : "selected-resolved",
    resolvedSourceIds,
    addedSourceIds,
    proposalChanged: false,
    revisionChanged,
    requiresReviewBeforeIntention: false,
    changedEntry: null,
    changedActiveEntry: undefined,
    message: parts.join(" "),
  };
}

function renderChangedProposalSection(
  entry: SourceEntry,
  active: SourceEntry | undefined,
  revision: number,
  optIns: ReadonlySet<string>,
): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Revision"),
    el("dd", {}, String(revision)),
    el("dt", {}, "Change type"),
    el(
      "dd",
      {},
      active === undefined
        ? "New site (not currently active)"
        : active.connector !== entry.connector
          ? "Changed address or connector (replaces active entry)"
          : "Changed address (replaces active entry)",
    ),
  ];
  if (active !== undefined) {
    details.push(
      el("dt", {}, "Current active address"),
      el("dd", {}, el("code", {}, active.baseUrl)),
    );
  }
  details.push(
    el("dt", {}, "Updated proposed address"),
    el("dd", {}, el("code", {}, entry.baseUrl)),
    el("dt", {}, "Connector"),
    el("dd", {}, el("code", {}, entry.connector)),
    el("dt", {}, "Status when accepted"),
    el("dd", {}, enabledLabel(entry, optIns)),
    el("dt", {}, "Save results"),
    el("dd", {}, entry.saveResults ? "Yes" : "No"),
  );
  if (entry.dailyLimit !== undefined) {
    details.push(
      el("dt", {}, "Daily limit"),
      el("dd", {}, String(entry.dailyLimit)),
    );
  }
  return el(
    "section",
    { "aria-label": "Updated proposal details" },
    el("h2", {}, `Updated proposal: ${entry.name} (${entry.id})`),
    el(
      "p",
      {},
      "Review these updated details before recording any new provisional intention.",
    ),
    el("dl", {}, ...details),
  );
}

function renderPendingDirectorySection(
  snapshot: SourceReviewSnapshot,
  returnTargetSourceId: string | null,
  resolvedSourceIds: readonly string[],
  proposalChanged: boolean,
): ViewNode {
  const waiting = snapshot.state.waiting;
  const revision = snapshot.state.list.revision;
  const children: ViewNode[] = [el("h2", {}, "Pending source order")];

  if (resolvedSourceIds.length > 0) {
    children.push(
      el(
        "p",
        {},
        `Resolved entries removed from pending: ${resolvedSourceIds.join(", ")}.`,
      ),
    );
  }

  if (waiting.length === 0) {
    children.push(el("p", {}, "No pending sources remain."));
    return el("section", { "aria-label": "Pending source order" }, ...children);
  }

  children.push(
    el(
      "p",
      {},
      `Revision ${revision}: ${countPhrase(waiting.length, "pending entry", "pending entries")}. Choices remain provisional until confirmed.`,
    ),
  );

  const items = waiting.map((entry, idx) => {
    const isTarget = returnTargetSourceId === entry.id;
    const changeKind = changeKindFor(snapshot.state, entry.id);
    const kindLabel =
      changeKind === "new-source" ? "New site" : "Changed address";
    const buttonLabel =
      isTarget && proposalChanged
        ? `Review updated ${entry.name} (${entry.id})`
        : isTarget
          ? `Resume ${entry.name} (${entry.id})`
          : `Review ${entry.name} (${entry.id})`;
    const buttonAttrs: Record<string, string | true> = {
      type: "submit",
      id: safeDomId("review-entry", entry.id),
      ...(isTarget
        ? { "aria-current": "true", "data-return-target": "true" }
        : {}),
    };
    const metaParts = [
      `${idx + 1} of ${waiting.length}`,
      kindLabel,
      ...(isTarget
        ? [proposalChanged ? "Updated proposal" : "Return target"]
        : []),
    ];
    return el(
      "li",
      {},
      el("strong", {}, entry.name),
      " (",
      el("code", {}, entry.id),
      ") — ",
      metaParts.join(" · "),
      actionForm(
        OPEN_SOURCE_REVIEW_ENTRY_ACTION,
        {
          sourceId: entry.id,
          revision: String(revision),
          entryDigest: sourceEntryDigest(entry),
        },
        el("button", buttonAttrs, buttonLabel),
      ),
    );
  });

  children.push(el("ol", {}, ...items));
  return el("section", { "aria-label": "Pending source order" }, ...children);
}

function renderFocusedBanner(
  snapshot: SourceReviewSnapshot,
  entry: SourceEntry,
  noticeMessage: string | null,
): ViewNode {
  const waiting = snapshot.state.waiting;
  const revision = snapshot.state.list.revision;
  const index = waiting.findIndex((item) => item.id === entry.id);
  const position = index >= 0 ? index + 1 : 1;
  const prev = index > 0 ? waiting[index - 1] : undefined;
  const next =
    index >= 0 && index < waiting.length - 1 ? waiting[index + 1] : undefined;

  const neighborParts: string[] = [];
  if (prev !== undefined) neighborParts.push(`Previous: ${prev.name}`);
  if (next !== undefined) neighborParts.push(`Next: ${next.name}`);
  if (neighborParts.length === 0) {
    neighborParts.push("Only pending entry");
  } else if (prev === undefined) {
    neighborParts.unshift("First pending entry");
  } else if (next === undefined) {
    neighborParts.push("Last pending entry");
  }

  const children: ViewNode[] = [];
  if (noticeMessage !== null) {
    children.push(el("p", {}, noticeMessage));
  }
  children.push(
    el(
      "p",
      {},
      `Entry ${position} of ${waiting.length} pending at revision ${revision}. ${neighborParts.join(". ")}.`,
    ),
    actionForm(
      RETURN_TO_SOURCE_REVIEW_INBOX_ACTION,
      {
        revision: String(revision),
        sourceId: entry.id,
        entryDigest: sourceEntryDigest(entry),
      },
      el(
        "button",
        { type: "submit", id: "return-to-source-review-inbox" },
        "Return to inbox",
      ),
    ),
  );
  return el("section", { "aria-label": "Return navigation" }, ...children);
}

function replaceNoticeBanner(
  body: readonly ViewNode[],
  message: string | null,
): ViewNode[] {
  const filtered = body.filter(
    (node) =>
      !(
        typeof node === "object" &&
        node.tag === "section" &&
        node.attrs["aria-label"] === "Review status"
      ),
  );
  if (message === null) return filtered;
  return [
    el("section", { "aria-label": "Review status" }, el("p", {}, message)),
    ...filtered,
  ];
}

function stripInboxNavigation(body: readonly ViewNode[]): ViewNode[] {
  return body.filter(
    (node) =>
      !(
        typeof node === "object" &&
        node.tag === "section" &&
        node.attrs["aria-label"] === "Entry navigation"
      ),
  );
}

function buildOverviewView(
  baseView: PickerView,
  snapshot: SourceReviewSnapshot,
  resolution: ReturnResolution,
): PickerView {
  const optIns = snapshot.optIns ?? new Set<string>();
  const baseBody = replaceNoticeBanner(baseView.body, null);

  const prefix: ViewNode[] = [];
  if (resolution.message !== null) {
    prefix.push(
      el(
        "section",
        { "aria-label": "Review status" },
        el("p", {}, resolution.message),
      ),
    );
  }
  if (resolution.changedEntry !== null) {
    prefix.push(
      renderChangedProposalSection(
        resolution.changedEntry,
        resolution.changedActiveEntry,
        snapshot.state.list.revision,
        optIns,
      ),
    );
  }

  const directory = renderPendingDirectorySection(
    snapshot,
    resolution.returnTargetSourceId,
    resolution.resolvedSourceIds,
    resolution.proposalChanged,
  );

  // Place directory immediately after the active source list section when present.
  const activeIndex = baseBody.findIndex(
    (node) =>
      typeof node === "object" &&
      node.tag === "section" &&
      node.attrs["aria-label"] === "Active source list",
  );
  const body =
    activeIndex >= 0
      ? [
          ...prefix,
          ...baseBody.slice(0, activeIndex + 1),
          directory,
          ...baseBody.slice(activeIndex + 1),
        ]
      : [...prefix, directory, ...baseBody];

  return {
    title: baseView.title,
    body,
    announcement: resolution.message ?? baseView.announcement,
  };
}

function buildFocusedView(
  snapshot: SourceReviewSnapshot,
  baseView: PickerView,
  entry: SourceEntry,
  noticeMessage: string | null,
): PickerView {
  const withoutOldNav = stripInboxNavigation(
    replaceNoticeBanner(baseView.body, null),
  );
  const nav = renderFocusedBanner(snapshot, entry, noticeMessage);
  const activeIndex = withoutOldNav.findIndex(
    (node) =>
      typeof node === "object" &&
      node.tag === "section" &&
      node.attrs["aria-label"] === "Active source list",
  );
  const body =
    activeIndex >= 0
      ? [
          ...withoutOldNav.slice(0, activeIndex + 1),
          nav,
          ...withoutOldNav.slice(activeIndex + 1),
        ]
      : [nav, ...withoutOldNav];

  const revision = snapshot.state.list.revision;
  const index = snapshot.state.waiting.findIndex(
    (item) => item.id === entry.id,
  );
  const position = index >= 0 ? index + 1 : 1;
  return {
    title: baseView.title,
    body,
    announcement:
      noticeMessage ??
      `Reviewing ${entry.name} (${position} of ${snapshot.state.waiting.length}) at revision ${revision}.`,
  };
}

/**
 * Wrap createSourceReviewInbox with a return-position flow that remembers the
 * selected pending source and neighboring entries across returns to the inbox.
 */
export function createSourceReviewReturnPosition(
  options: SourceReviewReturnPositionOptions,
): SourceReviewReturnPosition {
  let operationSnapshot: SourceReviewSnapshot | null = null;
  const readSnapshot = (): SourceReviewSnapshot =>
    cloneSnapshot(operationSnapshot ?? options.readSnapshot());
  const inbox: SourceReviewInbox = createSourceReviewInbox({
    readSnapshot,
  });

  function withPinnedSnapshot<T>(operation: () => T): T {
    const previousSnapshot = operationSnapshot;
    operationSnapshot = cloneSnapshot(options.readSnapshot());
    try {
      return operation();
    } finally {
      operationSnapshot = previousSnapshot;
    }
  }

  let rememberedPlace: RememberedSourcePlace | null = null;
  let pendingProposalReview = false;
  let pendingProposalSourceId: string | null = null;
  let pendingProposalDigest: string | null = null;
  let pendingProposalRevision: number | null = null;

  function clearProposalGate(): void {
    pendingProposalReview = false;
    pendingProposalSourceId = null;
    pendingProposalDigest = null;
    pendingProposalRevision = null;
  }

  function setProposalGate(entry: SourceEntry, revision: number): void {
    pendingProposalReview = true;
    pendingProposalSourceId = entry.id;
    pendingProposalDigest = sourceEntryDigest(entry);
    pendingProposalRevision = revision;
  }

  function emptyResolution(message: string | null = null): ReturnResolution {
    return {
      returnTargetSourceId: null,
      returnReason: "none",
      resolvedSourceIds: [],
      addedSourceIds: [],
      proposalChanged: false,
      revisionChanged: false,
      requiresReviewBeforeIntention: false,
      changedEntry: null,
      changedActiveEntry: undefined,
      message,
    };
  }

  function wrapResult(
    base: SourceReviewInboxStepResult,
    resolution: ReturnResolution,
    view: PickerView,
  ): SourceReviewReturnPositionStepResult {
    return {
      ...base,
      view,
      place: copyPlace(rememberedPlace),
      returnTargetSourceId: resolution.returnTargetSourceId,
      returnReason: resolution.returnReason,
      resolvedSourceIds: [...resolution.resolvedSourceIds],
      addedSourceIds: [...resolution.addedSourceIds],
      proposalChanged: resolution.proposalChanged,
      revisionChanged: resolution.revisionChanged,
      requiresReviewBeforeIntention: resolution.requiresReviewBeforeIntention,
    };
  }

  function openEntryInternal(
    sourceId: string,
    expectedRevision?: number,
    expectedDigest?: string,
  ): SourceReviewReturnPositionStepResult {
    const snapshot = readSnapshot();
    const currentRevision = snapshot.state.list.revision;
    const baseOverview = inbox.open();

    if (
      expectedRevision !== undefined &&
      expectedRevision !== currentRevision
    ) {
      const resolution =
        rememberedPlace !== null
          ? resolvePlaceOnReturn(snapshot, rememberedPlace)
          : {
              ...emptyResolution(
                `A newer source list (revision ${currentRevision}) superseded revision ${expectedRevision}. Review the updated list below.`,
              ),
              revisionChanged: true,
              returnReason: "revision-changed" as const,
            };
      if (resolution.changedEntry !== null) {
        setProposalGate(resolution.changedEntry, currentRevision);
      }
      const superseded: SourceReviewInboxStepResult = {
        status: "superseded",
        revision: currentRevision,
        outstandingCount: snapshot.state.waiting.length,
        focusedSourceId: null,
        intention: null,
        intentions: inbox.intentions(),
        message:
          resolution.message ??
          `A newer source list (revision ${currentRevision}) superseded revision ${expectedRevision}.`,
        view: baseOverview.view,
      };
      return wrapResult(
        superseded,
        resolution,
        buildOverviewView(baseOverview.view, snapshot, resolution),
      );
    }

    const entry = snapshot.state.waiting.find((item) => item.id === sourceId);
    if (entry === undefined) {
      const resolution =
        rememberedPlace !== null
          ? resolvePlaceOnReturn(snapshot, rememberedPlace)
          : {
              ...emptyResolution(
                `Pending source ${sourceId} is no longer waiting for review.`,
              ),
              returnReason:
                snapshot.state.waiting.length === 0
                  ? ("empty-inbox" as const)
                  : ("selected-resolved" as const),
              returnTargetSourceId: snapshot.state.waiting[0]?.id ?? null,
              resolvedSourceIds: [sourceId],
            };
      const rejected: SourceReviewInboxStepResult = {
        status: "rejected",
        reason: "source-removed",
        revision: currentRevision,
        outstandingCount: snapshot.state.waiting.length,
        focusedSourceId: null,
        intention: null,
        intentions: inbox.intentions(),
        message:
          resolution.message ??
          `Pending source ${sourceId} is no longer waiting for review.`,
        view: baseOverview.view,
      };
      return wrapResult(
        rejected,
        resolution,
        buildOverviewView(baseOverview.view, snapshot, resolution),
      );
    }

    if (
      expectedDigest !== undefined &&
      sourceEntryDigest(entry) !== expectedDigest
    ) {
      setProposalGate(entry, currentRevision);
      const resolution: ReturnResolution = {
        returnTargetSourceId: entry.id,
        returnReason: "proposal-changed",
        resolvedSourceIds: [],
        addedSourceIds: [],
        proposalChanged: true,
        revisionChanged: false,
        requiresReviewBeforeIntention: true,
        changedEntry: entry,
        changedActiveEntry: snapshot.state.list.sources.find(
          (source) => source.id === entry.id,
        ),
        message: `The proposal for ${entry.name} (${entry.id}) changed since this view was displayed. Review the new details below before recording any new intention.`,
      };
      const rejected: SourceReviewInboxStepResult = {
        status: "rejected",
        reason: "entry-changed",
        revision: currentRevision,
        outstandingCount: snapshot.state.waiting.length,
        focusedSourceId: null,
        intention: null,
        intentions: inbox.intentions(),
        message: resolution.message!,
        view: baseOverview.view,
      };
      return wrapResult(
        rejected,
        resolution,
        buildOverviewView(baseOverview.view, snapshot, resolution),
      );
    }

    // Build a focused view using the wrapped inbox over a single-entry snapshot
    // while keeping the full active list and position metadata from snapshot.
    const focusedInbox = createSourceReviewInbox({
      readSnapshot: () => ({
        state: {
          ...structuredClone(snapshot.state),
          waiting: [structuredClone(entry)],
        },
        notices: structuredClone(
          snapshot.notices.filter(
            (notice) =>
              notice.kind === "update-failed" ||
              (notice.id !== undefined && notice.id === entry.id),
          ),
        ),
        ...(snapshot.optIns !== undefined
          ? { optIns: new Set(snapshot.optIns) }
          : {}),
      }),
    });
    const focusedStep = focusedInbox.submit({
      action: [NEXT_SOURCE_REVIEW_ACTION],
      revision: [String(currentRevision)],
    });

    rememberedPlace = capturePlace(snapshot, entry);
    clearProposalGate();

    const reviewingResult: SourceReviewInboxStepResult = {
      status: "reviewing",
      revision: currentRevision,
      outstandingCount: snapshot.state.waiting.length,
      focusedSourceId: entry.id,
      intention: null,
      intentions: inbox.intentions(),
      view: focusedStep.view,
    };

    return wrapResult(
      reviewingResult,
      emptyResolution(),
      buildFocusedView(snapshot, focusedStep.view, entry, null),
    );
  }

  function returnToInboxInternal(
    overrideMessage?: string | null,
  ): SourceReviewReturnPositionStepResult {
    const snapshot = readSnapshot();
    const baseOverview = inbox.open();

    if (rememberedPlace === null) {
      const resolution =
        snapshot.state.waiting.length === 0
          ? {
              ...emptyResolution(
                overrideMessage ?? "No pending sources require review.",
              ),
              returnReason: "empty-inbox" as const,
            }
          : emptyResolution(overrideMessage ?? null);
      return wrapResult(
        baseOverview,
        resolution,
        buildOverviewView(baseOverview.view, snapshot, resolution),
      );
    }

    const resolution = resolvePlaceOnReturn(snapshot, rememberedPlace);
    if (resolution.changedEntry !== null) {
      setProposalGate(resolution.changedEntry, snapshot.state.list.revision);
    } else {
      clearProposalGate();
    }

    const finalResolution: ReturnResolution =
      overrideMessage !== undefined && overrideMessage !== null
        ? {
            ...resolution,
            message:
              resolution.message !== null
                ? `${overrideMessage} ${resolution.message}`
                : overrideMessage,
          }
        : resolution;

    return wrapResult(
      baseOverview,
      finalResolution,
      buildOverviewView(baseOverview.view, snapshot, finalResolution),
    );
  }

  function open(): SourceReviewReturnPositionStepResult {
    return withPinnedSnapshot(() => openInternal());
  }

  function openInternal(): SourceReviewReturnPositionStepResult {
    const snapshot = readSnapshot();
    const baseOverview = inbox.open();
    if (rememberedPlace !== null) {
      const resolution = resolvePlaceOnReturn(snapshot, rememberedPlace);
      if (resolution.changedEntry !== null) {
        setProposalGate(resolution.changedEntry, snapshot.state.list.revision);
      }
      return wrapResult(
        baseOverview,
        resolution,
        buildOverviewView(baseOverview.view, snapshot, resolution),
      );
    }
    const resolution =
      snapshot.state.waiting.length === 0
        ? {
            ...emptyResolution("No pending sources require review."),
            returnReason: "empty-inbox" as const,
          }
        : emptyResolution(null);
    return wrapResult(
      baseOverview,
      resolution,
      buildOverviewView(baseOverview.view, snapshot, resolution),
    );
  }

  function openEntry(sourceId: string): SourceReviewReturnPositionStepResult {
    return withPinnedSnapshot(() => openEntryInternal(sourceId));
  }

  function returnToInbox(): SourceReviewReturnPositionStepResult {
    return withPinnedSnapshot(() => returnToInboxInternal());
  }

  function submit(values: ActionValues): SourceReviewReturnPositionStepResult {
    return withPinnedSnapshot(() => submitInternal(values));
  }

  function submitInternal(
    values: ActionValues,
  ): SourceReviewReturnPositionStepResult {
    const action = singleValue(values, "action");

    if (action === OPEN_SOURCE_REVIEW_ENTRY_ACTION) {
      const sourceId = singleValue(values, "sourceId");
      const rawRevision = singleValue(values, "revision");
      const entryDigest = singleValue(values, "entryDigest");
      const revision =
        rawRevision === undefined ? undefined : parseRevision(rawRevision);
      if (sourceId === undefined || sourceId.length === 0) {
        const snapshot = readSnapshot();
        const base = inbox.open();
        const resolution = emptyResolution(
          "The submitted entry selection is missing a valid source ID.",
        );
        const rejected: SourceReviewInboxStepResult = {
          status: "rejected",
          reason: "invalid-selection" as SourceReviewRejectionReason,
          revision: snapshot.state.list.revision,
          outstandingCount: snapshot.state.waiting.length,
          focusedSourceId: null,
          intention: null,
          intentions: inbox.intentions(),
          message: resolution.message!,
          view: base.view,
        };
        return wrapResult(
          rejected,
          resolution,
          buildOverviewView(base.view, snapshot, resolution),
        );
      }
      return openEntryInternal(sourceId, revision, entryDigest);
    }

    if (
      action === RETURN_TO_SOURCE_REVIEW_INBOX_ACTION ||
      action === OVERVIEW_SOURCE_REVIEW_ACTION
    ) {
      const rawRevision = singleValue(values, "revision");
      if (
        rawRevision !== undefined &&
        parseRevision(rawRevision) === undefined
      ) {
        const snapshot = readSnapshot();
        const base = inbox.open();
        const resolution = emptyResolution(
          "The submitted return request is missing a valid revision.",
        );
        const rejected: SourceReviewInboxStepResult = {
          status: "rejected",
          reason: "invalid-selection",
          revision: snapshot.state.list.revision,
          outstandingCount: snapshot.state.waiting.length,
          focusedSourceId: null,
          intention: null,
          intentions: inbox.intentions(),
          message: resolution.message!,
          view: base.view,
        };
        return wrapResult(
          rejected,
          resolution,
          buildOverviewView(base.view, snapshot, resolution),
        );
      }
      return returnToInboxInternal();
    }

    // Gate stale or unreviewed intentions when a changed proposal has not been
    // re-opened / acknowledged against the current digest and revision.
    if (
      (action === ACCEPT_SOURCE_ACTION ||
        action === LEAVE_SOURCE_PENDING_ACTION) &&
      pendingProposalReview
    ) {
      const sourceId = singleValue(values, "sourceId");
      const entryDigest = singleValue(values, "entryDigest");
      const rawRevision = singleValue(values, "revision");
      const submittedRevision =
        rawRevision === undefined ? undefined : parseRevision(rawRevision);
      const snapshot = readSnapshot();
      const currentEntry = snapshot.state.waiting.find(
        (item) => item.id === pendingProposalSourceId,
      );
      if (
        currentEntry !== undefined &&
        sourceId === pendingProposalSourceId &&
        (entryDigest !== pendingProposalDigest ||
          submittedRevision !== pendingProposalRevision)
      ) {
        setProposalGate(currentEntry, snapshot.state.list.revision);
        const base = inbox.open();
        const resolution: ReturnResolution = {
          returnTargetSourceId: currentEntry.id,
          returnReason: "proposal-changed",
          resolvedSourceIds: [],
          addedSourceIds: [],
          proposalChanged: true,
          revisionChanged: submittedRevision !== snapshot.state.list.revision,
          requiresReviewBeforeIntention: true,
          changedEntry: currentEntry,
          changedActiveEntry: snapshot.state.list.sources.find(
            (source) => source.id === currentEntry.id,
          ),
          message: `The proposal for ${currentEntry.name} (${currentEntry.id}) changed. Review the new details below before recording any new intention.`,
        };
        const rejected: SourceReviewInboxStepResult = {
          status: "rejected",
          reason: "entry-changed",
          revision: snapshot.state.list.revision,
          outstandingCount: snapshot.state.waiting.length,
          focusedSourceId: null,
          intention: null,
          intentions: inbox.intentions(),
          message: resolution.message!,
          view: base.view,
        };
        return wrapResult(
          rejected,
          resolution,
          buildOverviewView(base.view, snapshot, resolution),
        );
      }
      if (
        sourceId === pendingProposalSourceId &&
        entryDigest === pendingProposalDigest &&
        submittedRevision === pendingProposalRevision
      ) {
        clearProposalGate();
      }
    }

    const baseResult = inbox.submit(values);
    const afterSnapshot = readSnapshot();

    if (baseResult.status === "reviewing") {
      const entry = afterSnapshot.state.waiting.find(
        (item) => item.id === baseResult.focusedSourceId,
      );
      if (entry !== undefined) {
        rememberedPlace = capturePlace(afterSnapshot, entry);
        clearProposalGate();
        const message =
          baseResult.intention !== null ? baseResult.intention.message : null;
        return wrapResult(
          baseResult,
          emptyResolution(message),
          buildFocusedView(afterSnapshot, baseResult.view, entry, message),
        );
      }
    }

    if (baseResult.status === "cancelled") {
      const resolution =
        rememberedPlace !== null
          ? resolvePlaceOnReturn(afterSnapshot, rememberedPlace)
          : {
              ...emptyResolution(baseResult.intention.message),
              returnTargetSourceId: afterSnapshot.state.waiting[0]?.id ?? null,
              returnReason:
                afterSnapshot.state.waiting.length === 0
                  ? ("empty-inbox" as const)
                  : ("none" as const),
            };
      const combinedMessage =
        resolution.message !== null &&
        resolution.message !== baseResult.intention.message
          ? `${baseResult.intention.message} ${resolution.message}`
          : baseResult.intention.message;
      const finalResolution = { ...resolution, message: combinedMessage };
      return wrapResult(
        baseResult,
        finalResolution,
        buildOverviewView(baseResult.view, afterSnapshot, finalResolution),
      );
    }

    if (
      baseResult.status === "rejected" &&
      baseResult.reason === "entry-changed"
    ) {
      const sourceId = singleValue(values, "sourceId");
      const entry =
        sourceId !== undefined
          ? afterSnapshot.state.waiting.find((item) => item.id === sourceId)
          : undefined;
      if (entry !== undefined) {
        setProposalGate(entry, afterSnapshot.state.list.revision);
        const resolution: ReturnResolution = {
          returnTargetSourceId: entry.id,
          returnReason: "proposal-changed",
          resolvedSourceIds: [],
          addedSourceIds: [],
          proposalChanged: true,
          revisionChanged: false,
          requiresReviewBeforeIntention: true,
          changedEntry: entry,
          changedActiveEntry: afterSnapshot.state.list.sources.find(
            (source) => source.id === entry.id,
          ),
          message: `${baseResult.message} Review the new details below before recording any new intention.`,
        };
        return wrapResult(
          baseResult,
          resolution,
          buildOverviewView(baseResult.view, afterSnapshot, resolution),
        );
      }
    }

    if (baseResult.status === "superseded") {
      const resolution =
        rememberedPlace !== null
          ? resolvePlaceOnReturn(afterSnapshot, rememberedPlace)
          : {
              ...emptyResolution(baseResult.message),
              revisionChanged: true,
              returnReason: "revision-changed" as const,
            };
      if (resolution.changedEntry !== null) {
        setProposalGate(
          resolution.changedEntry,
          afterSnapshot.state.list.revision,
        );
      }
      const combinedMessage =
        resolution.message !== null && resolution.message !== baseResult.message
          ? `${baseResult.message} ${resolution.message}`
          : baseResult.message;
      const finalResolution = { ...resolution, message: combinedMessage };
      return wrapResult(
        baseResult,
        finalResolution,
        buildOverviewView(baseResult.view, afterSnapshot, finalResolution),
      );
    }

    // Overview after leave-pending, accept-last, next-when-done, or other rejection.
    if (
      baseResult.intention !== null &&
      baseResult.intention.kind !== "cancel-review" &&
      rememberedPlace?.sourceId === baseResult.intention.sourceId &&
      (action === LEAVE_SOURCE_PENDING_ACTION ||
        action === ACCEPT_SOURCE_ACTION)
    ) {
      const sourceId = baseResult.intention.sourceId;
      const entry = afterSnapshot.state.waiting.find(
        (item) => item.id === sourceId,
      );
      if (entry !== undefined) {
        rememberedPlace = capturePlace(afterSnapshot, entry);
      }
    }

    const resolution =
      rememberedPlace !== null &&
      (action === LEAVE_SOURCE_PENDING_ACTION ||
        action === ACCEPT_SOURCE_ACTION ||
        action === NEXT_SOURCE_REVIEW_ACTION)
        ? resolvePlaceOnReturn(afterSnapshot, rememberedPlace)
        : emptyResolution(
            baseResult.intention?.message ??
              (baseResult.status === "rejected" ? baseResult.message : null),
          );
    const noticeMsg =
      baseResult.intention?.message ??
      (baseResult.status === "rejected"
        ? baseResult.message
        : action === NEXT_SOURCE_REVIEW_ACTION
          ? baseResult.view.announcement
          : null);
    const finalResolution: ReturnResolution =
      noticeMsg !== null
        ? {
            ...resolution,
            message:
              resolution.message !== null && resolution.message !== noticeMsg
                ? `${noticeMsg} ${resolution.message}`
                : noticeMsg,
          }
        : resolution;

    return wrapResult(
      baseResult,
      finalResolution,
      buildOverviewView(baseResult.view, afterSnapshot, finalResolution),
    );
  }

  return {
    open,
    openEntry,
    returnToInbox,
    submit,
    intentions: () => inbox.intentions(),
    place: () => copyPlace(rememberedPlace),
  };
}
