import { el } from "./picker-view.ts";
import type { ViewElement } from "./picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "./retained-items.ts";
import type {
  ItemInSession,
  NewSessionSupport,
  RetainedItem,
} from "./retained-items.ts";
import { composeRetainedBeforeAfterView } from "./retained-session-before-after.ts";
import type {
  RetainedBeforeAfterView,
  RetainedChangeDiff,
} from "./retained-session-before-after.ts";

export type FailedRestartOutcome = {
  readonly started: false;
  readonly reason?: string;
};

export type LatestSnapshot =
  | {
      readonly ok: true;
      readonly items: readonly ItemInSession[];
    }
  | {
      readonly ok: false;
      readonly reason?: string;
    };

export type RetainedReturnAfterFailedRestartOptions = {
  readonly before: readonly RetainedItem[];
  readonly outcome: FailedRestartOutcome;
  readonly latestSnapshot: LatestSnapshot;
  readonly newSession: NewSessionSupport;
};

export type RetainedReturnAfterFailedRestartView = {
  readonly status: "refreshed" | "refresh-failed";
  readonly sessionChanged: false;
  readonly refreshFailed: boolean;
  readonly actionOffered: boolean;
  readonly diff: RetainedChangeDiff | null;
  readonly beforeAfter: RetainedBeforeAfterView | null;
  readonly statusSection: ViewElement;
  readonly changeNote: ViewElement | null;
  readonly retained: ViewElement | null;
  readonly body: readonly ViewElement[];
  readonly announcement: string;
};

function cleanReason(reason: string | undefined): string | null {
  if (reason === undefined) return null;
  const trimmed = reason.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Render a read-only return view when a requested new session did not start.
 * Composes retainedSection and composeRetainedBeforeAfterView with an
 * explicitly unsuccessful outcome and the latest snapshot result. Never starts
 * a session or triggers any action while rendering.
 */
export function composeRetainedReturnAfterFailedRestart(
  options: RetainedReturnAfterFailedRestartOptions,
): RetainedReturnAfterFailedRestartView {
  if (options.outcome.started !== false) {
    throw new TypeError(
      "Failed restart return view requires an unsuccessful outcome (started: false)",
    );
  }

  const outcomeReason = cleanReason(options.outcome.reason);
  const outcomeLines = [
    "The new session did not start. Your session did not change.",
  ];
  if (outcomeReason !== null) {
    outcomeLines.push(outcomeReason);
  }

  if (!options.latestSnapshot.ok) {
    const refreshReason = cleanReason(options.latestSnapshot.reason);
    const refreshLines = [
      "Could not refresh the current session state. Any retained items shown below are old information from before the request and may have changed.",
    ];
    if (refreshReason !== null) {
      refreshLines.push(refreshReason);
    }

    const retained = retainedSection(options.before, options.newSession);
    const actionOffered =
      options.newSession.supported && options.before.length > 0;
    const statusSection = el(
      "section",
      { id: "failed-restart-return" },
      el("h2", {}, "New session did not start"),
      ...outcomeLines.map((line) => el("p", {}, line)),
      ...refreshLines.map((line) => el("p", {}, line)),
    );

    const body: ViewElement[] = [statusSection];
    if (retained !== null) {
      body.push(
        el(
          "section",
          { id: "old-retained-information" },
          el(
            "p",
            {},
            "Old information: these retained items are from before the request.",
          ),
          retained,
        ),
      );
    }

    const priorAnnouncement = retainedAnnouncement(options.before);
    const announcementParts = [...outcomeLines, ...refreshLines];
    if (priorAnnouncement !== null) {
      announcementParts.push(
        `Old information from before the request: ${priorAnnouncement}`,
      );
    }

    return {
      status: "refresh-failed",
      sessionChanged: false,
      refreshFailed: true,
      actionOffered,
      diff: null,
      beforeAfter: null,
      statusSection,
      changeNote: null,
      retained,
      body,
      announcement: announcementParts.join(" "),
    };
  }

  const after = findRetained(options.latestSnapshot.items);
  const beforeAfter = composeRetainedBeforeAfterView({
    before: options.before,
    after,
    currentSnapshot: options.latestSnapshot.items,
    newSession: options.newSession,
  });

  const actionOffered = options.newSession.supported && after.length > 0;
  const { departed } = beforeAfter.diff;
  const extraLines: string[] = [];
  if (departed.some(({ reason }) => reason === "unknown")) {
    extraLines.push(
      "The state of some previously retained items is unknown. They may still use context.",
    );
  }
  if (departed.some(({ reason }) => reason === "reloaded")) {
    extraLines.push(
      "Reloaded items are active again and may still use context.",
    );
  }
  if (after.length === 0) {
    if (departed.length === 0) {
      extraLines.push("No unloaded items remain in context.");
    } else if (departed.every(({ reason }) => reason === "left-context")) {
      extraLines.push(
        "No unloaded items remain in context. A new session is not needed to clear them.",
      );
    }
  }

  const statusSection = el(
    "section",
    { id: "failed-restart-return" },
    el("h2", {}, "New session did not start"),
    ...outcomeLines.map((line) => el("p", {}, line)),
    ...extraLines.map((line) => el("p", {}, line)),
  );

  const body: ViewElement[] = [statusSection, ...beforeAfter.body];
  const announcementParts = [...outcomeLines, ...extraLines];
  if (beforeAfter.announcement !== null) {
    announcementParts.push(beforeAfter.announcement);
  }

  return {
    status: "refreshed",
    sessionChanged: false,
    refreshFailed: false,
    actionOffered,
    diff: beforeAfter.diff,
    beforeAfter,
    statusSection,
    changeNote: beforeAfter.changeNote,
    retained: beforeAfter.retained,
    body,
    announcement: announcementParts.join(" "),
  };
}
