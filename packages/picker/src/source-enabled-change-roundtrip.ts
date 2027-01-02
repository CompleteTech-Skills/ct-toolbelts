/**
 * Offline roundtrip connecting source-review-return-position and
 * source-review-enabled-changes over supplied snapshots. Makes the enabled
 * status comparison reachable from the pending source review inbox and
 * distinguishes changed enabled states from label changes, withdrawn
 * proposals, and unrelated new entries on return. Keeps review actions
 * attached to exact source IDs even when display names repeat. Emits
 * provisional intentions only; never downloads updates, writes settings,
 * or activates sources.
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
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  ACCEPT_SOURCE_ACTION,
  CANCEL_SOURCE_REVIEW_ACTION,
  LEAVE_SOURCE_PENDING_ACTION,
  sourceEntryDigest,
} from "./source-review-actions.ts";
import { sourceReviewEnabledChangesView } from "./source-review-enabled-changes.ts";
import {
  NEXT_SOURCE_REVIEW_ACTION,
  OVERVIEW_SOURCE_REVIEW_ACTION,
  type SourceReviewIntention,
  type SourceReviewSnapshot,
} from "./source-review-inbox.ts";
import {
  createSourceReviewReturnPosition,
  OPEN_SOURCE_REVIEW_ENTRY_ACTION,
  RETURN_TO_SOURCE_REVIEW_INBOX_ACTION,
  type RememberedSourcePlace,
  type SourceReviewReturnPosition,
  type SourceReviewReturnPositionStepResult,
} from "./source-review-return-position.ts";

export const COMPARE_ENABLED_CHANGES_ACTION = "compare-source-enabled-changes";
export const RETURN_FROM_ENABLED_CHANGES_ACTION =
  "return-from-source-enabled-changes";

export type SourceEnabledChangeKind =
  | "enabled-state-changed"
  | "availability-changed"
  | "label-changed"
  | "proposal-withdrawn"
  | "unrelated-new-entry"
  | "proposal-changed";

export type EnabledStateChangeItem = {
  readonly sourceId: string;
  readonly beforeName: string;
  readonly afterName: string;
  readonly beforeEnabled: boolean;
  readonly afterEnabled: boolean;
  readonly direction: "became-enabled" | "became-disabled";
  readonly nameChanged: boolean;
};

export type AvailabilityChangeItem = {
  readonly sourceId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly availableAgain: true;
};

export type LabelChangeItem = {
  readonly sourceId: string;
  readonly scope: "active" | "waiting";
  readonly beforeName: string;
  readonly afterName: string;
  readonly enabled: boolean;
};

export type WithdrawnProposalItem = {
  readonly sourceId: string;
  readonly name: string;
  readonly wasInspected: boolean;
};

export type UnrelatedNewEntryItem = {
  readonly sourceId: string;
  readonly name: string;
  readonly scope: "active" | "waiting";
};

export type SourceRoundtripChangeSummary = {
  readonly kinds: readonly SourceEnabledChangeKind[];
  readonly enabledChanges: readonly EnabledStateChangeItem[];
  readonly availabilityChanges: readonly AvailabilityChangeItem[];
  readonly labelChanges: readonly LabelChangeItem[];
  readonly withdrawnProposals: readonly WithdrawnProposalItem[];
  readonly unrelatedNewEntries: readonly UnrelatedNewEntryItem[];
  readonly inspectedProposalChanged: boolean;
  readonly refreshFailed: boolean;
  readonly fallbackRetained: boolean;
  readonly hasEnabledChange: boolean;
  readonly summaryText: string;
};

export type SourceEnabledChangeRoundtripMode =
  "inbox" | "reviewing" | "enabled-changes";

export type SourceEnabledChangeRoundtripOptions = {
  /** Supplies the current read-only snapshot. Never mutated or fetched over the network. */
  readonly readSnapshot: () => SourceReviewSnapshot;
  /** Optional baseline snapshot to compare against when opening the enabled changes view. */
  readonly readBaselineSnapshot?: () => SourceReviewSnapshot;
};

export type SourceEnabledChangeRoundtripStepResult =
  SourceReviewReturnPositionStepResult & {
    readonly mode: SourceEnabledChangeRoundtripMode;
    readonly nextReviewSourceId: string | null;
    readonly changeSummary: SourceRoundtripChangeSummary;
  };

export type SourceEnabledChangeRoundtrip = {
  open(): SourceEnabledChangeRoundtripStepResult;
  openEntry(sourceId: string): SourceEnabledChangeRoundtripStepResult;
  compareEnabledChanges(): SourceEnabledChangeRoundtripStepResult;
  returnToInbox(): SourceEnabledChangeRoundtripStepResult;
  submit(values: ActionValues): SourceEnabledChangeRoundtripStepResult;
  intentions(): readonly SourceReviewIntention[];
  place(): RememberedSourcePlace | null;
};

const INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/;

function singleValue(values: ActionValues, key: string): string | undefined {
  const list = Object.hasOwn(values, key) ? values[key] : undefined;
  if (!Array.isArray(list) || list.length !== 1) return undefined;
  return typeof list[0] === "string" ? list[0] : undefined;
}

function hasField(values: ActionValues, key: string): boolean {
  return Object.hasOwn(values, key);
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

function isAvailable(entry: SourceEntry, state: SourceState): boolean {
  return entry.connector === "lobehub"
    ? (state.lobehubAvailability?.[entry.id] ?? entry.enabled)
    : entry.enabled;
}

function sameActiveEnabledSet(
  before: SourceState,
  after: SourceState,
): boolean {
  if (before.list.revision !== after.list.revision) return false;
  if (before.list.sources.length !== after.list.sources.length) return false;
  const beforeById = new Map(
    before.list.sources.map((entry) => [entry.id, entry]),
  );
  return after.list.sources.every((entry) => {
    const prev = beforeById.get(entry.id);
    return prev !== undefined && prev.enabled === entry.enabled;
  });
}

function hasRepeatedDisplayNames(entries: readonly SourceEntry[]): boolean {
  const seen = new Set<string>();
  for (const entry of entries) {
    if (seen.has(entry.name)) return true;
    seen.add(entry.name);
  }
  return false;
}

function classifyChanges(
  before: SourceReviewSnapshot,
  after: SourceReviewSnapshot,
  inspectedSourceId: string | null,
): SourceRoundtripChangeSummary {
  const beforeActiveById = new Map(
    before.state.list.sources.map((entry) => [entry.id, entry]),
  );
  const afterActiveById = new Map(
    after.state.list.sources.map((entry) => [entry.id, entry]),
  );
  const beforeWaitingById = new Map(
    before.state.waiting.map((entry) => [entry.id, entry]),
  );
  const afterWaitingById = new Map(
    after.state.waiting.map((entry) => [entry.id, entry]),
  );

  const enabledChanges: EnabledStateChangeItem[] = [];
  const availabilityChanges: AvailabilityChangeItem[] = [];
  const labelChanges: LabelChangeItem[] = [];
  const withdrawnProposals: WithdrawnProposalItem[] = [];
  const unrelatedNewEntries: UnrelatedNewEntryItem[] = [];

  for (const afterEntry of after.state.list.sources) {
    const beforeEntry = beforeActiveById.get(afterEntry.id);
    if (beforeEntry === undefined) {
      if (afterEntry.id !== inspectedSourceId) {
        unrelatedNewEntries.push({
          sourceId: afterEntry.id,
          name: afterEntry.name,
          scope: "active",
        });
      }
      continue;
    }

    const nameChanged = beforeEntry.name !== afterEntry.name;
    if (beforeEntry.enabled !== afterEntry.enabled) {
      enabledChanges.push({
        sourceId: afterEntry.id,
        beforeName: beforeEntry.name,
        afterName: afterEntry.name,
        beforeEnabled: beforeEntry.enabled,
        afterEnabled: afterEntry.enabled,
        direction: afterEntry.enabled ? "became-enabled" : "became-disabled",
        nameChanged,
      });
    } else if (nameChanged) {
      labelChanges.push({
        sourceId: afterEntry.id,
        scope: "active",
        beforeName: beforeEntry.name,
        afterName: afterEntry.name,
        enabled: afterEntry.enabled,
      });
    }

    if (
      afterEntry.connector === "lobehub" &&
      !isAvailable(beforeEntry, before.state) &&
      isAvailable(afterEntry, after.state)
    ) {
      availabilityChanges.push({
        sourceId: afterEntry.id,
        name: afterEntry.name,
        enabled: afterEntry.enabled,
        availableAgain: true,
      });
    }
  }

  let inspectedProposalChanged = false;
  for (const beforeWaiting of before.state.waiting) {
    const afterWaiting = afterWaitingById.get(beforeWaiting.id);
    if (afterWaiting === undefined) {
      withdrawnProposals.push({
        sourceId: beforeWaiting.id,
        name: beforeWaiting.name,
        wasInspected: beforeWaiting.id === inspectedSourceId,
      });
      continue;
    }

    const sameDigest =
      sourceEntryDigest(beforeWaiting) === sourceEntryDigest(afterWaiting);
    if (!sameDigest && beforeWaiting.id === inspectedSourceId) {
      inspectedProposalChanged = true;
    }

    const onlyLabelChanged =
      beforeWaiting.name !== afterWaiting.name &&
      beforeWaiting.enabled === afterWaiting.enabled &&
      beforeWaiting.baseUrl === afterWaiting.baseUrl &&
      beforeWaiting.connector === afterWaiting.connector &&
      beforeWaiting.saveResults === afterWaiting.saveResults &&
      beforeWaiting.dailyLimit === afterWaiting.dailyLimit;

    if (onlyLabelChanged) {
      labelChanges.push({
        sourceId: afterWaiting.id,
        scope: "waiting",
        beforeName: beforeWaiting.name,
        afterName: afterWaiting.name,
        enabled: afterWaiting.enabled,
      });
    }
  }

  for (const afterWaiting of after.state.waiting) {
    if (
      !beforeWaitingById.has(afterWaiting.id) &&
      !beforeActiveById.has(afterWaiting.id) &&
      !afterActiveById.has(afterWaiting.id) &&
      afterWaiting.id !== inspectedSourceId
    ) {
      unrelatedNewEntries.push({
        sourceId: afterWaiting.id,
        name: afterWaiting.name,
        scope: "waiting",
      });
    }
  }

  const refreshFailed = after.notices.some(
    (notice) => notice.kind === "update-failed",
  );
  const fallbackRetained =
    refreshFailed && sameActiveEnabledSet(before.state, after.state);

  const kinds: SourceEnabledChangeKind[] = [];
  if (enabledChanges.length > 0) kinds.push("enabled-state-changed");
  if (availabilityChanges.length > 0) kinds.push("availability-changed");
  if (labelChanges.length > 0) kinds.push("label-changed");
  if (withdrawnProposals.length > 0) kinds.push("proposal-withdrawn");
  if (unrelatedNewEntries.length > 0) kinds.push("unrelated-new-entry");
  if (inspectedProposalChanged) kinds.push("proposal-changed");

  const parts: string[] = [];
  if (enabledChanges.length > 0) {
    parts.push(
      `${enabledChanges.length} enabled status ${enabledChanges.length === 1 ? "change" : "changes"} (${enabledChanges.map((item) => `${item.sourceId}: ${item.direction === "became-enabled" ? "enabled" : "disabled"}`).join(", ")})`,
    );
  } else {
    parts.push("No enabled status changes");
  }
  if (availabilityChanges.length > 0) {
    parts.push(
      `${availabilityChanges.length} remote availability ${availabilityChanges.length === 1 ? "recovery" : "recoveries"} (${availabilityChanges.map((item) => item.sourceId).join(", ")})`,
    );
  }
  if (labelChanges.length > 0) {
    parts.push(
      `${labelChanges.length} label-only ${labelChanges.length === 1 ? "change" : "changes"} (${labelChanges.map((item) => `${item.sourceId}: ${item.beforeName} -> ${item.afterName}`).join(", ")})`,
    );
  }
  if (withdrawnProposals.length > 0) {
    parts.push(
      `${withdrawnProposals.length} withdrawn ${withdrawnProposals.length === 1 ? "proposal" : "proposals"} (${withdrawnProposals.map((item) => item.sourceId).join(", ")})`,
    );
  }
  if (unrelatedNewEntries.length > 0) {
    parts.push(
      `${unrelatedNewEntries.length} unrelated new ${unrelatedNewEntries.length === 1 ? "entry" : "entries"} (${unrelatedNewEntries.map((item) => item.sourceId).join(", ")})`,
    );
  }
  if (inspectedProposalChanged) {
    parts.push(`inspected proposal ${inspectedSourceId} changed while open`);
  }
  if (fallbackRetained) {
    parts.push("refresh failed; last good active set retained");
  } else if (refreshFailed) {
    parts.push("refresh failed");
  }

  return {
    kinds,
    enabledChanges,
    availabilityChanges,
    labelChanges,
    withdrawnProposals,
    unrelatedNewEntries,
    inspectedProposalChanged,
    refreshFailed,
    fallbackRetained,
    hasEnabledChange: enabledChanges.length > 0,
    summaryText: parts.join(". ") + ".",
  };
}

function renderSummarySection(summary: SourceRoundtripChangeSummary): ViewNode {
  const items: ViewNode[] = [];

  if (summary.enabledChanges.length > 0) {
    for (const item of summary.enabledChanges) {
      items.push(
        el(
          "li",
          {},
          "Enabled state changed: ",
          el("strong", {}, item.afterName),
          " (",
          el("code", {}, item.sourceId),
          `) — previously ${item.beforeEnabled ? "enabled" : "disabled"}; now ${item.afterEnabled ? "enabled" : "disabled"}.`,
        ),
      );
    }
  } else {
    items.push(
      el("li", {}, "Enabled state changes: none since the previous snapshot."),
    );
  }

  for (const item of summary.availabilityChanges) {
    items.push(
      el(
        "li",
        {},
        "Remote availability recovered (not an enabled-state change): ",
        el("strong", {}, item.name),
        " (",
        el("code", {}, item.sourceId),
        `) — ${item.enabled ? "enabled" : "still disabled locally"}.`,
      ),
    );
  }

  for (const item of summary.labelChanges) {
    items.push(
      el(
        "li",
        {},
        "Label change only (not an enabled-state change): ",
        el("code", {}, item.sourceId),
        ` (${item.scope}) renamed from "${item.beforeName}" to "${item.afterName}".`,
      ),
    );
  }

  for (const item of summary.withdrawnProposals) {
    items.push(
      el(
        "li",
        {},
        "Withdrawn proposal (not an enabled-state change): ",
        el("strong", {}, item.name),
        " (",
        el("code", {}, item.sourceId),
        `)${item.wasInspected ? " — the entry you were inspecting is no longer pending." : "."}`,
      ),
    );
  }

  for (const item of summary.unrelatedNewEntries) {
    items.push(
      el(
        "li",
        {},
        "Unrelated new entry (not an enabled-state change): ",
        el("strong", {}, item.name),
        " (",
        el("code", {}, item.sourceId),
        `) added to ${item.scope === "waiting" ? "pending proposals" : "active list"}.`,
      ),
    );
  }

  if (summary.fallbackRetained) {
    items.push(
      el(
        "li",
        {},
        "Refresh failed; falling back to the last good copy. No enabled states were changed.",
      ),
    );
  } else if (summary.refreshFailed) {
    items.push(
      el(
        "li",
        {},
        "Refresh failed. Showing proposed changes only; no settings were written.",
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Changes since opening entry" },
    el("h2", {}, "Changes since opening entry"),
    el("p", {}, summary.summaryText),
    el("ul", {}, ...items),
  );
}

function renderCompareControl(
  revision: number,
  sourceId: string | null,
): ViewNode {
  const hidden: Record<string, string> = {
    revision: String(revision),
    ...(sourceId !== null ? { sourceId } : {}),
  };
  return el(
    "section",
    { "aria-label": "Enabled status comparison" },
    el(
      "p",
      {},
      "Compare enabled status across snapshots. Proposed changes only; no downloads, settings writes, or source activation.",
    ),
    actionForm(
      COMPARE_ENABLED_CHANGES_ACTION,
      hidden,
      el(
        "button",
        {
          type: "submit",
          id: "compare-source-enabled-changes",
          ...(sourceId !== null ? { "data-source-id": sourceId } : {}),
        },
        "Compare enabled status changes",
      ),
    ),
  );
}

function findHiddenValue(form: ViewElement, name: string): string | undefined {
  for (const child of form.children) {
    if (
      typeof child === "object" &&
      child.tag === "input" &&
      child.attrs.type === "hidden" &&
      child.attrs.name === name &&
      typeof child.attrs.value === "string"
    ) {
      return child.attrs.value;
    }
  }
  return undefined;
}

function decorateFormNode(
  node: ViewNode,
  nextEntry: SourceEntry | undefined,
  revision: number,
  repeatedNames: boolean,
): ViewNode {
  if (typeof node === "string") return node;

  if (node.tag === "form") {
    const action = findHiddenValue(node, "action");
    if (action === NEXT_SOURCE_REVIEW_ACTION && nextEntry !== undefined) {
      const digest = sourceEntryDigest(nextEntry);
      const nextLabel = repeatedNames
        ? `Review next outstanding entry: ${nextEntry.name} (${nextEntry.id})`
        : `Review next outstanding entry (${nextEntry.id})`;
      return actionForm(
        NEXT_SOURCE_REVIEW_ACTION,
        {
          revision: String(revision),
          sourceId: nextEntry.id,
          entryDigest: digest,
        },
        el(
          "button",
          {
            type: "submit",
            id: "review-next-source",
            "data-source-id": nextEntry.id,
          },
          nextLabel,
        ),
      );
    }

    if (action === OPEN_SOURCE_REVIEW_ENTRY_ACTION) {
      const sourceId = findHiddenValue(node, "sourceId");
      if (sourceId !== undefined) {
        return {
          ...node,
          children: node.children.map((child) =>
            typeof child === "object" && child.tag === "button"
              ? {
                  ...child,
                  attrs: { ...child.attrs, "data-source-id": sourceId },
                }
              : child,
          ),
        };
      }
    }

    return node;
  }

  return {
    ...node,
    children: node.children.map((child) =>
      decorateFormNode(child, nextEntry, revision, repeatedNames),
    ),
  };
}

function resolveNextReviewEntry(
  snapshot: SourceReviewSnapshot,
  returnTargetSourceId: string | null,
): SourceEntry | undefined {
  const waiting = snapshot.state.waiting;
  if (waiting.length === 0) return undefined;
  if (returnTargetSourceId !== null) {
    const matched = waiting.find((item) => item.id === returnTargetSourceId);
    if (matched !== undefined) return matched;
  }
  return waiting[0];
}

function decorateInboxOrFocusedView(
  baseView: PickerView,
  snapshot: SourceReviewSnapshot,
  nextEntry: SourceEntry | undefined,
  summary: SourceRoundtripChangeSummary,
  showSummary: boolean,
  mode: "inbox" | "reviewing",
  currentSourceId: string | null,
): PickerView {
  const repeatedNames = hasRepeatedDisplayNames(snapshot.state.waiting);
  const decoratedBody = baseView.body.map((node) =>
    decorateFormNode(
      node,
      nextEntry,
      snapshot.state.list.revision,
      repeatedNames,
    ),
  );
  const compareSection = renderCompareControl(
    snapshot.state.list.revision,
    mode === "reviewing" ? currentSourceId : (nextEntry?.id ?? null),
  );
  const extraSections: ViewNode[] = [
    ...(showSummary ? [renderSummarySection(summary)] : []),
    compareSection,
  ];

  const statusIndex = decoratedBody.findIndex(
    (node) =>
      typeof node === "object" &&
      node.tag === "section" &&
      node.attrs["aria-label"] === "Review status",
  );
  const body =
    statusIndex >= 0
      ? [
          ...decoratedBody.slice(0, statusIndex + 1),
          ...extraSections,
          ...decoratedBody.slice(statusIndex + 1),
        ]
      : [...extraSections, ...decoratedBody];

  const baseAnnouncement = baseView.announcement ?? "";
  const announcement = showSummary
    ? [baseAnnouncement, summary.summaryText].filter(Boolean).join(" ")
    : baseView.announcement;

  return {
    title: baseView.title,
    body,
    announcement,
  };
}

function buildEnabledChangesView(
  before: SourceReviewSnapshot,
  after: SourceReviewSnapshot,
  summary: SourceRoundtripChangeSummary,
  targetSourceId: string | null,
): PickerView {
  const comparisonView = sourceReviewEnabledChangesView({
    before: before.state,
    after: after.state,
    notices: after.notices,
  });

  const returnHidden: Record<string, string> = {
    revision: String(after.state.list.revision),
    ...(targetSourceId !== null ? { sourceId: targetSourceId } : {}),
  };

  const body: ViewNode[] = [
    el(
      "section",
      { "aria-label": "Enabled status comparison controls" },
      el(
        "p",
        {},
        "Proposed changes only. Comparing snapshots never downloads updates, writes settings, or activates sources.",
      ),
      actionForm(
        RETURN_FROM_ENABLED_CHANGES_ACTION,
        returnHidden,
        el(
          "button",
          {
            type: "submit",
            id: "return-from-enabled-changes",
            ...(targetSourceId !== null
              ? { "data-source-id": targetSourceId }
              : {}),
          },
          "Return to pending review inbox",
        ),
      ),
    ),
    renderSummarySection(summary),
    ...comparisonView.body,
  ];

  const announcement = [comparisonView.announcement, summary.summaryText]
    .filter(Boolean)
    .join(" ");

  return {
    title: comparisonView.title,
    body,
    announcement,
  };
}

/**
 * Create an offline roundtrip controller composing source-review-return-position
 * and source-review-enabled-changes around supplied snapshots.
 */
export function createSourceEnabledChangeRoundtrip(
  options: SourceEnabledChangeRoundtripOptions,
): SourceEnabledChangeRoundtrip {
  let operationSnapshot: SourceReviewSnapshot | null = null;
  let capturedBaseline: SourceReviewSnapshot | null = null;
  let inspectedSnapshot: SourceReviewSnapshot | null = null;
  let inspectedSourceId: string | null = null;
  let lastComparisonBase: SourceReviewSnapshot | null = null;

  const readCurrentSnapshot = (): SourceReviewSnapshot => {
    const snap = cloneSnapshot(operationSnapshot ?? options.readSnapshot());
    if (capturedBaseline === null) {
      capturedBaseline = cloneSnapshot(snap);
    }
    return snap;
  };

  const readBaseline = (
    fallbackCurrent: SourceReviewSnapshot,
  ): SourceReviewSnapshot => {
    if (options.readBaselineSnapshot !== undefined) {
      return cloneSnapshot(options.readBaselineSnapshot());
    }
    if (capturedBaseline !== null) {
      return cloneSnapshot(capturedBaseline);
    }
    capturedBaseline = cloneSnapshot(fallbackCurrent);
    return cloneSnapshot(capturedBaseline);
  };

  const returnPosition: SourceReviewReturnPosition =
    createSourceReviewReturnPosition({
      readSnapshot: readCurrentSnapshot,
    });

  function withPinnedSnapshot<T>(operation: () => T): T {
    const previous = operationSnapshot;
    operationSnapshot = cloneSnapshot(options.readSnapshot());
    if (capturedBaseline === null) {
      capturedBaseline = cloneSnapshot(operationSnapshot);
    }
    try {
      return operation();
    } finally {
      operationSnapshot = previous;
    }
  }

  function wrapStep(
    base: SourceReviewReturnPositionStepResult,
    snapshot: SourceReviewSnapshot,
    mode: SourceEnabledChangeRoundtripMode,
    showSummary: boolean,
    customView?: PickerView,
    summaryOverride?: SourceRoundtripChangeSummary,
  ): SourceEnabledChangeRoundtripStepResult {
    const compareBefore =
      mode === "enabled-changes"
        ? readBaseline(snapshot)
        : (inspectedSnapshot ?? readBaseline(snapshot));
    const summary =
      summaryOverride ??
      classifyChanges(
        compareBefore,
        snapshot,
        inspectedSourceId ?? base.place?.sourceId ?? null,
      );
    const nextEntry = resolveNextReviewEntry(
      snapshot,
      base.returnTargetSourceId,
    );
    const view =
      customView ??
      decorateInboxOrFocusedView(
        base.view,
        snapshot,
        nextEntry,
        summary,
        showSummary,
        mode === "reviewing" ? "reviewing" : "inbox",
        base.focusedSourceId,
      );

    return {
      ...base,
      view,
      mode,
      nextReviewSourceId: nextEntry?.id ?? null,
      changeSummary: summary,
    };
  }

  function open(): SourceEnabledChangeRoundtripStepResult {
    return withPinnedSnapshot(() => {
      const snapshot = readCurrentSnapshot();
      const base = returnPosition.open();
      const hadInspection = inspectedSnapshot !== null;
      return wrapStep(base, snapshot, "inbox", hadInspection);
    });
  }

  function openEntry(sourceId: string): SourceEnabledChangeRoundtripStepResult {
    return withPinnedSnapshot(() => {
      const snapshot = readCurrentSnapshot();
      const base = returnPosition.openEntry(sourceId);
      if (base.status === "reviewing") {
        inspectedSnapshot = cloneSnapshot(snapshot);
        inspectedSourceId = base.focusedSourceId;
        lastComparisonBase = cloneSnapshot(snapshot);
        return wrapStep(base, snapshot, "reviewing", false);
      }
      return wrapStep(base, snapshot, "inbox", inspectedSnapshot !== null);
    });
  }

  function compareEnabledChanges(): SourceEnabledChangeRoundtripStepResult {
    return withPinnedSnapshot(() => {
      const snapshot = readCurrentSnapshot();
      const base = returnPosition.open();
      const before = readBaseline(snapshot);
      const summaryBase =
        inspectedSnapshot !== null && options.readBaselineSnapshot === undefined
          ? inspectedSnapshot
          : before;
      const summary = classifyChanges(
        summaryBase,
        snapshot,
        inspectedSourceId ?? base.place?.sourceId ?? null,
      );
      lastComparisonBase = cloneSnapshot(before);
      const targetId =
        base.returnTargetSourceId ??
        base.place?.sourceId ??
        snapshot.state.waiting[0]?.id ??
        null;
      const customView = buildEnabledChangesView(
        before,
        snapshot,
        summary,
        targetId,
      );
      return wrapStep(
        base,
        snapshot,
        "enabled-changes",
        true,
        customView,
        summary,
      );
    });
  }

  function returnToInbox(): SourceEnabledChangeRoundtripStepResult {
    return withPinnedSnapshot(() => {
      const snapshot = readCurrentSnapshot();
      const base = returnPosition.returnToInbox();
      const showSummary =
        inspectedSnapshot !== null || lastComparisonBase !== null;
      return wrapStep(base, snapshot, "inbox", showSummary);
    });
  }

  function rejectInvalidSelection(
    snapshot: SourceReviewSnapshot,
    message: string,
  ): SourceEnabledChangeRoundtripStepResult {
    const base = returnPosition.open();
    const rejected: SourceReviewReturnPositionStepResult = {
      ...base,
      status: "rejected",
      reason: "invalid-selection",
      focusedSourceId: null,
      intention: null,
      message,
    };
    return wrapStep(
      rejected,
      snapshot,
      "inbox",
      inspectedSnapshot !== null || lastComparisonBase !== null,
    );
  }

  function submit(
    values: ActionValues,
  ): SourceEnabledChangeRoundtripStepResult {
    return withPinnedSnapshot(() => {
      const snapshot = readCurrentSnapshot();
      const action = singleValue(values, "action");

      if (action === COMPARE_ENABLED_CHANGES_ACTION) {
        if (hasField(values, "revision")) {
          const rawRevision = singleValue(values, "revision");
          if (
            rawRevision === undefined ||
            parseRevision(rawRevision) === undefined
          ) {
            return rejectInvalidSelection(
              snapshot,
              "The enabled status comparison request is missing a valid revision.",
            );
          }
        }
        return compareEnabledChanges();
      }

      if (action === RETURN_FROM_ENABLED_CHANGES_ACTION) {
        if (hasField(values, "revision")) {
          const rawRevision = singleValue(values, "revision");
          if (
            rawRevision === undefined ||
            parseRevision(rawRevision) === undefined
          ) {
            return rejectInvalidSelection(
              snapshot,
              "The return request from enabled status comparison is missing a valid revision.",
            );
          }
        }
        return returnToInbox();
      }

      if (
        action === NEXT_SOURCE_REVIEW_ACTION &&
        hasField(values, "sourceId")
      ) {
        const sourceId = singleValue(values, "sourceId");
        if (sourceId === undefined || sourceId.length === 0) {
          return rejectInvalidSelection(
            snapshot,
            "The next review request is missing a valid source ID.",
          );
        }
        const rawRevision = singleValue(values, "revision");
        const entryDigest = singleValue(values, "entryDigest");
        const routedValues: ActionValues = {
          action: [OPEN_SOURCE_REVIEW_ENTRY_ACTION],
          sourceId: [sourceId],
          ...(rawRevision !== undefined ? { revision: [rawRevision] } : {}),
          ...(entryDigest !== undefined ? { entryDigest: [entryDigest] } : {}),
        };
        const base = returnPosition.submit(routedValues);
        if (base.status === "reviewing") {
          inspectedSnapshot = cloneSnapshot(snapshot);
          inspectedSourceId = base.focusedSourceId;
          lastComparisonBase = cloneSnapshot(snapshot);
          return wrapStep(base, snapshot, "reviewing", false);
        }
        return wrapStep(base, snapshot, "inbox", inspectedSnapshot !== null);
      }

      const base = returnPosition.submit(values);
      if (base.status === "reviewing") {
        inspectedSnapshot = cloneSnapshot(snapshot);
        inspectedSourceId = base.focusedSourceId;
        lastComparisonBase = cloneSnapshot(snapshot);
        return wrapStep(base, snapshot, "reviewing", false);
      }

      const showSummary =
        inspectedSnapshot !== null &&
        (action === RETURN_TO_SOURCE_REVIEW_INBOX_ACTION ||
          action === OVERVIEW_SOURCE_REVIEW_ACTION ||
          action === CANCEL_SOURCE_REVIEW_ACTION ||
          action === LEAVE_SOURCE_PENDING_ACTION ||
          action === ACCEPT_SOURCE_ACTION ||
          base.status === "rejected" ||
          base.status === "superseded");

      return wrapStep(base, snapshot, "inbox", showSummary);
    });
  }

  return {
    open,
    openEntry,
    compareEnabledChanges,
    returnToInbox,
    submit,
    intentions: () => returnPosition.intentions(),
    place: () => returnPosition.place(),
  };
}
