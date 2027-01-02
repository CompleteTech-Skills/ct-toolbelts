import type { LoadScoreLevel } from "../../core/src/load-score.ts";
import {
  checkScoreSettings,
  scoreLevelForDisplayedScore,
  type ScoreSettings,
} from "../../core/src/score-settings.ts";
import {
  summarizeWarningUnknownIntervals,
  type WarningUnknownIntervalsSummary,
} from "./warning-unknown-intervals.ts";
import type {
  WarningLevelChangeOptions,
  WarningLevelChangePreview,
} from "./warning-level-change-history.ts";

export type WarningGapTransitionCopy = Readonly<{
  summary: WarningUnknownIntervalsSummary;
  hasUnknowns: boolean;
  gapOpen: boolean;
  transitionObserved: boolean;
  lastKnownLevel: LoadScoreLevel | null;
  currentLevel: LoadScoreLevel | null;
  sameLevelAcrossGap: boolean;
  requiresConfirmation: boolean;
  confirmationText: string;
  visibleText: string;
  announcement: string;
}>;

export type WarningGapTransitionAnnouncementQueue = {
  update(
    viewId: string,
    previewSequence: readonly WarningLevelChangePreview[],
    options?: WarningLevelChangeOptions,
  ): WarningGapTransitionCopy;
  markRendered(viewId: string): void;
  abandon(viewId: string): void;
};

type QueuedAnnouncement = {
  key: string;
  text: string;
};

type ViewQueue = {
  rendered: boolean;
  pending: QueuedAnnouncement | null;
  lastDeliveredKey: string | null;
};

function normalizePreview(
  preview: WarningLevelChangePreview,
): WarningLevelChangePreview {
  const checked = checkScoreSettings(preview.settings);
  if (!checked.ok || preview.score.level === null) {
    return preview;
  }
  const level = scoreLevelForDisplayedScore(
    preview.score.display,
    checked.settings,
  );
  if (level === preview.score.level) {
    return preview;
  }
  return {
    ...preview,
    score: {
      ...preview.score,
      level,
    },
  };
}

function confirmationNote(confirm: "none" | "click" | "waiting"): string {
  if (confirm === "click") {
    return "A person must confirm before loading.";
  }
  if (confirm === "waiting") {
    return "Waiting for a person to confirm before loading.";
  }
  return "No confirmation click is required.";
}

function thresholdNote(
  level: LoadScoreLevel | null,
  settings: ScoreSettings | undefined,
): string | null {
  if (level === null || settings === undefined) return null;
  switch (level) {
    case "good":
    case "warning":
      return `Warning starts at ${settings.warning}.`;
    case "slow-down":
      return `Slow down starts at ${settings.slowDown}.`;
    case "strong-warning":
      return `Strong warning starts at ${settings.strongWarning}.`;
  }
}

/**
 * Build accessible, read-only transition copy summarizing warning intervals
 * and unknown-context gaps. Does not confirm or approve any load.
 */
export function buildWarningGapTransitionCopy(
  previewSequence: readonly WarningLevelChangePreview[],
  options: WarningLevelChangeOptions = {},
): WarningGapTransitionCopy {
  const normalized = previewSequence.map(normalizePreview);
  const summary = summarizeWarningUnknownIntervals(normalized, options);

  const lastInterval =
    summary.intervals.length > 0
      ? summary.intervals[summary.intervals.length - 1]
      : null;

  const latest = summary.latest;
  const currentLevel = latest?.level ?? null;
  const gapOpen =
    summary.hasUnknowns &&
    lastInterval !== null &&
    (lastInterval.kind === "trailing" || lastInterval.kind === "all-unknown");

  let lastKnownLevel: LoadScoreLevel | null = null;
  if (summary.hasUnknowns && lastInterval !== null) {
    lastKnownLevel = lastInterval.before?.level ?? null;
  } else if (summary.previews.length >= 2) {
    lastKnownLevel = summary.previews[summary.previews.length - 2].level;
  } else if (summary.previews.length === 1) {
    lastKnownLevel = summary.previews[0].level;
  }

  const transitionObserved = !summary.hasUnknowns;
  const sameLevelAcrossGap =
    summary.hasUnknowns &&
    lastInterval !== null &&
    lastInterval.kind === "middle" &&
    lastInterval.before !== null &&
    lastInterval.after !== null &&
    lastInterval.before.level === lastInterval.after.level;

  const confirm = latest?.confirm ?? "none";
  const requiresConfirmation = confirm !== "none";
  const confirmationText =
    latest === null
      ? "No confirmation click is required."
      : confirmationNote(confirm);

  let text = summary.visibleText;
  if (normalized.length > 0 && currentLevel !== null) {
    const latestChecked = checkScoreSettings(
      normalized[normalized.length - 1].settings,
    );
    if (latestChecked.ok) {
      const note = thresholdNote(currentLevel, latestChecked.settings);
      if (note !== null && !text.includes(note)) {
        text = `${text} ${note}`;
      }
    }
  }

  return Object.freeze({
    summary,
    hasUnknowns: summary.hasUnknowns,
    gapOpen,
    transitionObserved,
    lastKnownLevel,
    currentLevel,
    sameLevelAcrossGap,
    requiresConfirmation,
    confirmationText,
    visibleText: text,
    announcement: text,
  });
}

/**
 * Connect warning-unknown-intervals copy to a per-view announcement queue so
 * only the latest rendered view speaks and abandoning a view cancels pending
 * gap text. Does not approve any load.
 */
export function createWarningGapTransitionAnnouncementQueue(
  deliver: (viewId: string, text: string) => void,
): WarningGapTransitionAnnouncementQueue {
  const views = new Map<string, ViewQueue>();

  function deliverIfChanged(viewId: string, view: ViewQueue): void {
    const announcement = view.pending;
    if (announcement === null) return;
    if (announcement.key !== view.lastDeliveredKey) {
      deliver(viewId, announcement.text);
      view.lastDeliveredKey = announcement.key;
    }
    view.pending = null;
  }

  return {
    update(viewId, previewSequence, options = {}) {
      let view = views.get(viewId);
      if (view === undefined) {
        view = { rendered: false, pending: null, lastDeliveredKey: null };
        views.set(viewId, view);
      }

      const copy = buildWarningGapTransitionCopy(previewSequence, options);
      const confirm = copy.summary.latest?.confirm ?? "none";
      const announcement: QueuedAnnouncement = {
        key: JSON.stringify([copy.announcement, confirm]),
        text: copy.announcement,
      };
      if (
        view.pending?.key === announcement.key ||
        (view.pending === null && view.lastDeliveredKey === announcement.key)
      ) {
        return copy;
      }
      view.pending = announcement;
      if (view.rendered) {
        deliverIfChanged(viewId, view);
      }
      return copy;
    },

    markRendered(viewId) {
      let view = views.get(viewId);
      if (view === undefined) {
        view = { rendered: true, pending: null, lastDeliveredKey: null };
        views.set(viewId, view);
        return;
      }
      view.rendered = true;
      deliverIfChanged(viewId, view);
    },

    abandon(viewId) {
      views.delete(viewId);
    },
  };
}
