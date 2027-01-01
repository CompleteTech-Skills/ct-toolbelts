/**
 * Offline informational picker view showing which source list is actually in
 * effect after an offline update failure. Composes existing source-list
 * outcomes and source review data without fetching updates, accepting entries,
 * changing local settings, or inventing connector types.
 */

import {
  BUILT_IN_SOURCES,
  type SourceEntry,
  type SourceNotice,
  type SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  sourceChangeView,
  summarizeSourceChanges,
  type SourceChangeSummary,
} from "./source-change-view.ts";
import { activeEnabledLabel } from "./source-entry-labels.ts";

export type SourceListOutcome = {
  readonly state: SourceState;
  readonly notices: readonly SourceNotice[];
  readonly optIns?: ReadonlySet<string>;
};

export type SourceFallbackReviewInput = {
  /** Current source-list outcome (never mutated). */
  readonly current: SourceListOutcome;
  /** Whether the caller supplied a fetch operation for this load. */
  readonly refreshAttempted?: boolean;
  /** Optional prior outcome used to explain whether a later refresh changed the active revision. */
  readonly previous?: SourceListOutcome;
  /** Optional precomputed source review summary; derived from current.state when omitted. */
  readonly reviewSummary?: SourceChangeSummary;
  /** Optional read-only opt-in IDs for labeling pending entries. */
  readonly optIns?: ReadonlySet<string>;
};

export type EffectiveListOrigin =
  | "built-in-initial"
  | "built-in-fallback"
  | "retained-last-good"
  | "updated"
  | "active-current";

export type RefreshTransitionKind =
  | "initial"
  | "not-attempted"
  | "unknown"
  | "failed-retained"
  | "failed-built-in"
  | "refreshed-changed"
  | "refreshed-unchanged"
  | "reverted";

export type RefreshTransition = {
  readonly kind: RefreshTransitionKind;
  readonly previousRevision: number | null;
  readonly currentRevision: number;
  readonly revisionChanged: boolean;
  readonly summary: string;
};

export type SourceFallbackSummary = {
  readonly origin: EffectiveListOrigin;
  readonly originLabel: string;
  readonly revision: number;
  readonly activeSources: readonly SourceEntry[];
  readonly pendingNewSources: readonly SourceEntry[];
  readonly pendingChangedSources: readonly SourceEntry[];
  readonly updateFailureCount: number;
  readonly savedReadFailed: boolean;
  readonly refreshAttempted: boolean | null;
  readonly refreshTransition: RefreshTransition;
};

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function sameBuiltInEntry(left: SourceEntry, right: SourceEntry): boolean {
  const enabledMatches =
    right.connector === "lobehub" ? true : left.enabled === right.enabled;
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.connector === right.connector &&
    left.baseUrl === right.baseUrl &&
    enabledMatches &&
    left.saveResults === right.saveResults &&
    left.dailyLimit === right.dailyLimit
  );
}

function isBuiltInList(state: SourceState): boolean {
  const { list } = state;
  if (
    list.revision !== BUILT_IN_SOURCES.revision ||
    list.sources.length !== BUILT_IN_SOURCES.sources.length
  ) {
    return false;
  }
  return list.sources.every((source) =>
    BUILT_IN_SOURCES.sources.some((builtIn) =>
      sameBuiltInEntry(source, builtIn),
    ),
  );
}

type ClassifiedUpdateFailures = {
  readonly updateFailureCount: number;
  readonly savedReadFailed: boolean;
  readonly refreshFailed: boolean;
  readonly pendingReviewNotices: readonly SourceNotice[];
};

function isSavedReadFailureNotice(notice: SourceNotice): boolean {
  if (notice.kind !== "update-failed") return false;
  if (notice.stage === "read-saved") return true;
  if (notice.stage === "refresh") return false;
  // Keep legacy untagged notices working without changing old callers.
  return notice.message.includes("Saved sources could not be read");
}

function classifyUpdateFailures(
  notices: readonly SourceNotice[],
): ClassifiedUpdateFailures {
  let updateFailureCount = 0;
  let savedReadFailed = false;
  let refreshFailed = false;
  const readFailureNotices = new Set<SourceNotice>();

  for (const notice of notices) {
    if (notice.kind !== "update-failed") continue;
    updateFailureCount += 1;
    if (isSavedReadFailureNotice(notice)) {
      savedReadFailed = true;
      readFailureNotices.add(notice);
    } else {
      refreshFailed = true;
    }
  }

  const pendingReviewNotices =
    savedReadFailed && !refreshFailed
      ? notices.filter((notice) => !readFailureNotices.has(notice))
      : notices;

  return {
    updateFailureCount,
    savedReadFailed,
    refreshFailed,
    pendingReviewNotices,
  };
}

function originHeading(origin: EffectiveListOrigin, revision: number): string {
  switch (origin) {
    case "built-in-fallback":
      return `Built-in fallback in effect (revision ${revision})`;
    case "retained-last-good":
      return `Retained last good list in effect (revision ${revision})`;
    case "built-in-initial":
      return `Built-in source list in effect (revision ${revision})`;
    case "updated":
      return `Active source list updated (revision ${revision})`;
    case "active-current":
      return `Active source list in effect (revision ${revision})`;
  }
}

function originExplanation(
  origin: EffectiveListOrigin,
  revision: number,
  readFailed: boolean,
): string {
  switch (origin) {
    case "built-in-fallback":
      return readFailed
        ? `The saved source list could not be read, so the built-in fallback (revision ${revision}) is in effect for this session.`
        : `The update could not be applied and no newer saved revision was available, so the built-in fallback (revision ${revision}) is in effect.`;
    case "retained-last-good":
      return `The update could not be applied, so the retained last good revision (revision ${revision}) remains in effect instead of the built-in fallback.`;
    case "built-in-initial":
      return `The built-in source list (revision ${revision}) is currently in effect.`;
    case "updated":
      return `An updated source list (revision ${revision}) is currently in effect.`;
    case "active-current":
      return `The current source list (revision ${revision}) remains in effect.`;
  }
}

function computeTransition(
  origin: EffectiveListOrigin,
  currentRevision: number,
  previousRevision: number | null,
  hasUpdateFailure: boolean,
): RefreshTransition {
  if (hasUpdateFailure) {
    if (origin === "built-in-fallback") {
      if (previousRevision !== null && currentRevision < previousRevision) {
        return {
          kind: "failed-built-in",
          previousRevision,
          currentRevision,
          revisionChanged: true,
          summary: `The refresh failed and the active list dropped from revision ${previousRevision} to the built-in fallback (revision ${currentRevision}).`,
        };
      }
      return {
        kind: "failed-built-in",
        previousRevision,
        currentRevision,
        revisionChanged:
          previousRevision !== null && currentRevision !== previousRevision,
        summary: `The refresh failed, leaving the built-in fallback (revision ${currentRevision}) in effect.`,
      };
    }
    return {
      kind: "failed-retained",
      previousRevision,
      currentRevision,
      revisionChanged:
        previousRevision !== null && currentRevision !== previousRevision,
      summary:
        previousRevision !== null && previousRevision === currentRevision
          ? `The refresh failed; the active revision remained at ${currentRevision}.`
          : `The refresh failed; the retained last good revision (${currentRevision}) remains active.`,
    };
  }

  if (previousRevision === null) {
    return {
      kind: "initial",
      previousRevision: null,
      currentRevision,
      revisionChanged: false,
      summary:
        origin === "built-in-initial"
          ? `No later refresh was compared. The built-in list (revision ${currentRevision}) is active.`
          : `No later refresh was compared. Revision ${currentRevision} is active.`,
    };
  }

  if (currentRevision > previousRevision) {
    return {
      kind: "refreshed-changed",
      previousRevision,
      currentRevision,
      revisionChanged: true,
      summary: `The refresh succeeded and changed the active revision from ${previousRevision} to ${currentRevision}.`,
    };
  }

  if (currentRevision < previousRevision) {
    return {
      kind: "reverted",
      previousRevision,
      currentRevision,
      revisionChanged: true,
      summary: `The active revision changed from ${previousRevision} to ${currentRevision}.`,
    };
  }

  return {
    kind: "refreshed-unchanged",
    previousRevision,
    currentRevision,
    revisionChanged: false,
    summary: `The refresh succeeded without changing the active revision (still revision ${currentRevision}).`,
  };
}

function buildAnnouncement(summary: SourceFallbackSummary): string {
  const activeCount = countPhrase(
    summary.activeSources.length,
    "active source",
    "active sources",
  );
  const pendingSuffix =
    summary.pendingNewSources.length > 0
      ? `, ${countPhrase(
          summary.pendingNewSources.length,
          "pending addition",
          "pending additions",
        )} not active`
      : "";
  const { refreshTransition } = summary;

  const announcement = (() => {
    switch (refreshTransition.kind) {
      case "failed-built-in":
        return `Update failed. Built-in fallback (revision ${summary.revision}) is in effect with ${activeCount}${pendingSuffix}.`;
      case "failed-retained":
        return `Update failed. Retained last good list (revision ${summary.revision}) is in effect with ${activeCount}${pendingSuffix}.`;
      case "refreshed-changed":
        return `Source list refreshed. Active revision changed from ${refreshTransition.previousRevision} to ${summary.revision} with ${activeCount}${pendingSuffix}.`;
      case "refreshed-unchanged":
        return `Source list refreshed. Active revision stayed at ${summary.revision} with ${activeCount}${pendingSuffix}.`;
      case "reverted":
        return `Active revision changed from ${refreshTransition.previousRevision} to ${summary.revision} (${summary.origin === "built-in-fallback" || summary.origin === "built-in-initial" ? "built-in list" : "active list"}) with ${activeCount}${pendingSuffix}.`;
      case "initial":
        return `${summary.savedReadFailed ? (summary.refreshAttempted ? "Refresh succeeded. " : "No refresh was attempted. ") : ""}Active source list: ${summary.origin === "built-in-initial" || summary.origin === "built-in-fallback" ? "built-in list" : "source list"} (revision ${summary.revision}), ${activeCount}${pendingSuffix}.`;
      case "not-attempted":
        return `No refresh was attempted. Active source list: ${summary.origin === "built-in-initial" || summary.origin === "built-in-fallback" ? "built-in list" : "source list"} (revision ${summary.revision}), ${activeCount}${pendingSuffix}.`;
      case "unknown":
        return `Refresh status is unknown. Active source list: ${summary.origin === "built-in-initial" || summary.origin === "built-in-fallback" ? "built-in list" : "source list"} (revision ${summary.revision}), ${activeCount}${pendingSuffix}.`;
    }
  })();

  return summary.savedReadFailed
    ? `Saved source list could not be read; ${announcement}`
    : announcement;
}

function summarizeWithFailures(
  input: SourceFallbackReviewInput,
  failures: ClassifiedUpdateFailures,
): SourceFallbackSummary {
  const { current, previous } = input;
  const reviewSummary =
    input.reviewSummary ?? summarizeSourceChanges(current.state);
  const revision = current.state.list.revision;
  const previousRevision = previous?.state.list.revision ?? null;
  const {
    updateFailureCount,
    savedReadFailed: readFailed,
    refreshFailed,
  } = failures;
  const refreshAttempted =
    input.refreshAttempted ??
    (readFailed && !refreshFailed ? null : refreshFailed);
  const builtIn = isBuiltInList(current.state);
  const hasUpdateFailure = refreshFailed || (readFailed && builtIn);

  let origin: EffectiveListOrigin;
  if (hasUpdateFailure) {
    origin = readFailed || builtIn ? "built-in-fallback" : "retained-last-good";
  } else if (previousRevision !== null && revision > previousRevision) {
    origin = "updated";
  } else if (previousRevision === null && builtIn) {
    origin = "built-in-initial";
  } else if (previousRevision === null && readFailed && !builtIn) {
    origin = "updated";
  } else {
    origin = "active-current";
  }

  const computedTransition = computeTransition(
    origin,
    revision,
    previousRevision,
    refreshFailed,
  );
  const refreshTransition =
    readFailed && refreshAttempted === false && !refreshFailed
      ? {
          kind: "not-attempted" as const,
          previousRevision,
          currentRevision: revision,
          revisionChanged:
            previousRevision !== null && previousRevision !== revision,
          summary: `No refresh was attempted. The active list (revision ${revision}) remains in effect.`,
        }
      : refreshAttempted === null && readFailed && !refreshFailed
        ? {
            kind: "unknown" as const,
            previousRevision,
            currentRevision: revision,
            revisionChanged:
              previousRevision !== null && previousRevision !== revision,
            summary: `Refresh status is unknown. Revision ${revision} is active.`,
          }
        : refreshAttempted &&
            readFailed &&
            !refreshFailed &&
            previousRevision === null &&
            builtIn
          ? {
              ...computedTransition,
              summary: `The refresh succeeded and confirmed the built-in list (revision ${revision}).`,
            }
          : computedTransition;

  return {
    origin,
    originLabel: originHeading(origin, revision),
    revision,
    activeSources: current.state.list.sources,
    pendingNewSources: reviewSummary.newSources,
    pendingChangedSources: reviewSummary.changedSources.map(
      (item) => item.proposed,
    ),
    updateFailureCount,
    savedReadFailed: readFailed,
    refreshAttempted,
    refreshTransition,
  };
}

/**
 * Derive a read-only summary identifying which source list is in effect,
 * distinguishing a built-in fallback from a retained last good revision, and
 * explaining whether a later refresh changed the active revision.
 */
export function summarizeSourceFallback(
  input: SourceFallbackReviewInput,
): SourceFallbackSummary {
  return summarizeWithFailures(
    input,
    classifyUpdateFailures(input.current.notices),
  );
}

function renderActiveSource(entry: SourceEntry): ViewNode {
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

/**
 * Compose an informational picker view showing the effective source list
 * origin, active sites, refresh transition, and a visually separate pending
 * review section built from sourceChangeView.
 */
export function sourceFallbackReviewView(
  input: SourceFallbackReviewInput,
): PickerView {
  const failures = classifyUpdateFailures(input.current.notices);
  const summary = summarizeWithFailures(input, failures);
  const optIns = input.optIns ?? input.current.optIns;
  const changeView = sourceChangeView({
    state: input.current.state,
    notices: failures.pendingReviewNotices,
    ...(optIns !== undefined ? { optIns } : {}),
  });

  const effectiveSection = el(
    "section",
    { "aria-label": "Effective source list" },
    el("h2", {}, summary.originLabel),
    el(
      "p",
      {},
      originExplanation(
        summary.origin,
        summary.revision,
        summary.savedReadFailed,
      ),
    ),
    el("p", {}, summary.refreshTransition.summary),
  );

  const activeSection = el(
    "section",
    { "aria-label": "Active sources" },
    el("h2", {}, `Active sources (${summary.activeSources.length})`),
    el(
      "p",
      {},
      "These sources are currently usable for searches. Pending additions are listed separately and are not active.",
    ),
    ...(summary.activeSources.length > 0
      ? [el("ul", {}, ...summary.activeSources.map(renderActiveSource))]
      : [el("p", {}, "No active sources are currently in effect.")]),
  );

  const hasPending =
    summary.pendingNewSources.length > 0 ||
    summary.pendingChangedSources.length > 0;
  const pendingChildren: ViewNode[] = [
    el("h2", {}, "Pending review and update notices"),
  ];
  if (hasPending) {
    pendingChildren.push(
      el(
        "p",
        {},
        "Pending additions and proposed changes are separate from active sources and are not usable until approved.",
      ),
    );
  }
  pendingChildren.push(...changeView.body);

  const pendingSection = el(
    "section",
    { "aria-label": "Pending additions and changes" },
    ...pendingChildren,
  );

  return {
    title: "Effective source list",
    body: [effectiveSection, activeSection, pendingSection],
    announcement: buildAnnouncement(summary),
  };
}
