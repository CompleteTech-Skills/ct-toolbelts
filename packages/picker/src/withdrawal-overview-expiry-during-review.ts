import {
  readBeltNotices,
  safeBeltNoticeText,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";
import {
  libraryNoticeOverview,
  readLibraryNoticeOverviewAction,
  type LibraryBeltEntry,
  type LibraryNoticeOverview,
  type LibraryNoticeRow,
  type LibraryNoticeScreen,
  type NoticeSnapshot,
} from "./library-notice-overview.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type WithdrawalOverviewClock = () => Date;

export type WithdrawalOverviewExpiryInput = {
  entries: readonly LibraryBeltEntry[];
  saved: NoticeSnapshot | null;
  maxAgeMs: number;
  clock: WithdrawalOverviewClock;
};

export type WithdrawalOverviewCancelledScreen = {
  readonly stage: "cancelled";
  readonly entryId: string;
  readonly evaluatedAt: string;
  readonly lastChecked: string | null;
  readonly stale: boolean;
  readonly view: PickerView;
  readonly body: readonly ViewNode[];
};

export type WithdrawalOverviewExpiryScreen =
  LibraryNoticeScreen | WithdrawalOverviewCancelledScreen;

export type WithdrawalOverviewExpiryState = {
  readonly entries: readonly LibraryBeltEntry[];
  readonly saved: NoticeSnapshot | null;
  readonly maxAgeMs: number;
  readonly previousOverview: LibraryNoticeOverview;
  readonly screen: WithdrawalOverviewExpiryScreen;
  readonly becameStale: boolean;
  readonly staleEntryIds: readonly string[];
  readonly announcement: string;
  readonly view: PickerView;
  readonly body: readonly ViewNode[];
};

const OPEN_REVIEW_ACTION = "open-notice-review";
const BACK_TO_OVERVIEW_ACTION = "back-to-overview";
const CANCEL_NOTICE_ACTION = "cancel-notice";

function assertClock(clock: WithdrawalOverviewClock): WithdrawalOverviewClock {
  if (typeof clock !== "function") {
    throw new TypeError("clock must be a function returning a Date");
  }
  return clock;
}

function copySnapshot(saved: NoticeSnapshot | null): NoticeSnapshot | null {
  if (saved === null) return null;
  if (typeof saved !== "object" || Array.isArray(saved)) {
    throw new TypeError("saved notice snapshot must be an object or null");
  }
  return {
    list: readBeltNotices(saved.list),
    checkedAt: saved.checkedAt,
  };
}

function singleValue(values: ActionValues, key: string): string | null {
  const list = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(list) && list.length === 1 ? list[0] : null;
}

function lastCheckedText(lastChecked: string | null): string {
  return lastChecked === null
    ? "Last checked: never."
    : `Last checked: ${safeBeltNoticeText(lastChecked)}.`;
}

function findRow(
  overview: LibraryNoticeOverview,
  entryId: string,
): LibraryNoticeRow | undefined {
  return overview.rows.find((row) => row.id === entryId);
}

function detectStaleEntryIds(
  previous: LibraryNoticeOverview,
  current: LibraryNoticeOverview,
): string[] {
  const changed: string[] = [];
  for (const row of current.rows) {
    const prevRow = findRow(previous, row.id);
    if (
      prevRow !== undefined &&
      !prevRow.noticeCheck.stale &&
      row.noticeCheck.stale
    ) {
      changed.push(row.id);
    }
  }
  return changed;
}

function rowRetainedReason(check: NoticeCheck): string | null {
  if (check.status !== "warn" || check.notice === null) return null;
  return safeBeltNoticeText(check.notice.reason);
}

function sameSnapshot(
  left: NoticeSnapshot | null,
  right: NoticeSnapshot | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.checkedAt === right.checkedAt &&
    JSON.stringify(left.list) === JSON.stringify(right.list)
  );
}

function expiryExplanation(
  previous: LibraryNoticeOverview,
  current: LibraryNoticeOverview,
  previousSaved: NoticeSnapshot | null,
  currentSaved: NoticeSnapshot | null,
  maxAgeMs: number,
): string {
  const checkedMs = previousSaved
    ? Date.parse(previousSaved.checkedAt)
    : Number.NaN;
  const nowMs = Date.parse(current.evaluatedAt);
  const actuallyExpired =
    previous.snapshotStatus === "current" &&
    current.snapshotStatus === "stale" &&
    sameSnapshot(previousSaved, currentSaved) &&
    Number.isFinite(checkedMs) &&
    nowMs - checkedMs > maxAgeMs;
  if (actuallyExpired) {
    return "The saved notice list aged past the freshness limit without a new list arriving.";
  }
  if (current.snapshotStatus === "missing") {
    return "The saved notice list is no longer available.";
  }
  return "The current saved notice list is out of date.";
}

function buildStaleAnnouncement(
  previous: LibraryNoticeOverview,
  current: LibraryNoticeOverview,
  staleEntryIds: readonly string[],
  previousSaved: NoticeSnapshot | null,
  currentSaved: NoticeSnapshot | null,
  maxAgeMs: number,
  selectedRow?: LibraryNoticeRow,
): { becameStale: boolean; prefix: string } {
  const snapshotBecameStale = !previous.stale && current.stale;
  const becameStale = snapshotBecameStale || staleEntryIds.length > 0;
  if (!becameStale) return { becameStale: false, prefix: "" };

  const checked = lastCheckedText(current.lastChecked);
  const explanation = expiryExplanation(
    previous,
    current,
    previousSaved,
    currentSaved,
    maxAgeMs,
  );
  if (selectedRow !== undefined) {
    const beltName = safeBeltNoticeText(selectedRow.beltName);
    const version = safeBeltNoticeText(selectedRow.version);
    const reason = rowRetainedReason(selectedRow.noticeCheck);
    const reasonPart =
      reason !== null ? ` Original reason retained: ${reason}` : "";
    return {
      becameStale: true,
      prefix: `Previous assessment became stale for ${beltName} (${version}). ${explanation} ${checked}${reasonPart}`,
    };
  }

  return {
    becameStale: true,
    prefix: `Previous assessment became stale. ${explanation} ${checked}`,
  };
}

function renderStaleBanner(
  prefix: string,
  lastChecked: string | null,
): ViewNode {
  return el(
    "section",
    { "aria-label": "Freshness status changed" },
    el("p", {}, el("strong", {}, prefix)),
    el("p", {}, lastCheckedText(lastChecked)),
  );
}

function buildOverviewState(
  entries: readonly LibraryBeltEntry[],
  saved: NoticeSnapshot | null,
  maxAgeMs: number,
  previousOverview: LibraryNoticeOverview,
  currentOverview: LibraryNoticeOverview,
  previousSaved: NoticeSnapshot | null,
): WithdrawalOverviewExpiryState {
  const staleEntryIds = detectStaleEntryIds(previousOverview, currentOverview);
  const { becameStale, prefix } = buildStaleAnnouncement(
    previousOverview,
    currentOverview,
    staleEntryIds,
    previousSaved,
    saved,
    maxAgeMs,
  );
  const body: ViewNode[] = becameStale
    ? [
        renderStaleBanner(prefix, currentOverview.lastChecked),
        ...currentOverview.body,
      ]
    : [...currentOverview.body];
  const announcement = becameStale
    ? `${prefix} ${currentOverview.view.announcement ?? ""}`.trim()
    : (currentOverview.view.announcement ?? "");
  const view: PickerView = {
    ...currentOverview.view,
    body,
    announcement,
  };
  const screen: LibraryNoticeOverview = {
    ...currentOverview,
    body,
    view,
  };

  return {
    entries,
    saved,
    maxAgeMs,
    previousOverview: currentOverview,
    screen,
    becameStale,
    staleEntryIds,
    announcement,
    view,
    body,
  };
}

function buildReviewState(
  entries: readonly LibraryBeltEntry[],
  saved: NoticeSnapshot | null,
  maxAgeMs: number,
  previousOverview: LibraryNoticeOverview,
  currentOverview: LibraryNoticeOverview,
  previousSaved: NoticeSnapshot | null,
  reviewScreen: Extract<LibraryNoticeScreen, { stage: "notice-review" }>,
  row: LibraryNoticeRow,
): WithdrawalOverviewExpiryState {
  const staleEntryIds = detectStaleEntryIds(previousOverview, currentOverview);
  const { becameStale, prefix } = buildStaleAnnouncement(
    previousOverview,
    currentOverview,
    staleEntryIds,
    previousSaved,
    saved,
    maxAgeMs,
    row,
  );
  const extra: ViewNode[] = [];
  if (becameStale) {
    extra.push(renderStaleBanner(prefix, currentOverview.lastChecked));
  }
  const body: ViewNode[] = [
    ...extra,
    ...reviewScreen.review.body,
    actionForm(
      CANCEL_NOTICE_ACTION,
      { entry: row.id },
      el("button", { type: "submit" }, "Cancel review"),
    ),
    actionForm(
      BACK_TO_OVERVIEW_ACTION,
      {},
      el("button", { type: "submit" }, "Back to notice overview"),
    ),
  ];
  const announcement = becameStale
    ? `${prefix} ${reviewScreen.view.announcement ?? ""}`.trim()
    : (reviewScreen.view.announcement ?? "");
  const view: PickerView = {
    ...reviewScreen.view,
    body,
    announcement,
  };
  const screen: Extract<LibraryNoticeScreen, { stage: "notice-review" }> = {
    ...reviewScreen,
    body,
    view,
  };

  return {
    entries,
    saved,
    maxAgeMs,
    previousOverview: currentOverview,
    screen,
    becameStale,
    staleEntryIds,
    announcement,
    view,
    body,
  };
}

function buildCancelledState(
  entries: readonly LibraryBeltEntry[],
  saved: NoticeSnapshot | null,
  maxAgeMs: number,
  previousOverview: LibraryNoticeOverview,
  currentOverview: LibraryNoticeOverview,
  previousSaved: NoticeSnapshot | null,
  entryId: string,
  row: LibraryNoticeRow | undefined,
): WithdrawalOverviewExpiryState {
  const staleEntryIds = detectStaleEntryIds(previousOverview, currentOverview);
  const { becameStale, prefix } = buildStaleAnnouncement(
    previousOverview,
    currentOverview,
    staleEntryIds,
    previousSaved,
    saved,
    maxAgeMs,
    row,
  );
  const body: ViewNode[] = [];
  if (becameStale) {
    body.push(renderStaleBanner(prefix, currentOverview.lastChecked));
  }
  body.push(
    el(
      "section",
      { "aria-label": "Review cancelled" },
      el("p", {}, "Cancelled. No belt was loaded or approved."),
      el("p", {}, lastCheckedText(currentOverview.lastChecked)),
      actionForm(
        BACK_TO_OVERVIEW_ACTION,
        {},
        el("button", { type: "submit" }, "Back to notice overview"),
      ),
    ),
  );
  const baseAnnouncement = `Review cancelled. No belt was loaded or approved. ${lastCheckedText(currentOverview.lastChecked)}`;
  const announcement = becameStale
    ? `${prefix} ${baseAnnouncement}`
    : baseAnnouncement;
  const view: PickerView = {
    title: "Belt review cancelled",
    body,
    announcement,
  };
  const screen: WithdrawalOverviewCancelledScreen = {
    stage: "cancelled",
    entryId,
    evaluatedAt: currentOverview.evaluatedAt,
    lastChecked: currentOverview.lastChecked,
    stale: currentOverview.stale,
    view,
    body,
  };

  return {
    entries,
    saved,
    maxAgeMs,
    previousOverview: currentOverview,
    screen,
    becameStale,
    staleEntryIds,
    announcement,
    view,
    body,
  };
}

/**
 * Open a read-only withdrawal notice overview evaluated at the caller-supplied
 * clock time. No timers, network calls, loading, or approval occur.
 */
export function openWithdrawalOverview(
  input: WithdrawalOverviewExpiryInput,
): WithdrawalOverviewExpiryState {
  const clock = assertClock(input.clock);
  const entries = [...input.entries];
  const saved = copySnapshot(input.saved);
  const now = clock();
  const overview = libraryNoticeOverview({
    entries,
    saved,
    now,
    maxAgeMs: input.maxAgeMs,
  });

  return {
    entries,
    saved,
    maxAgeMs: input.maxAgeMs,
    previousOverview: overview,
    screen: overview,
    becameStale: false,
    staleEntryIds: [],
    announcement: overview.view.announcement ?? "",
    view: overview.view,
    body: overview.body,
  };
}

/**
 * Handle navigation actions (enter details, cancel review, return to overview)
 * while recomputing freshness against the caller-supplied clock. Announces when
 * a previously fresh assessment becomes stale without a new list arriving.
 */
export function transitionWithdrawalOverview(
  state: WithdrawalOverviewExpiryState,
  values: ActionValues,
  clock: WithdrawalOverviewClock,
): WithdrawalOverviewExpiryState {
  const readClock = assertClock(clock);
  const now = readClock();
  const overviewInput = {
    entries: state.entries,
    saved: state.saved,
    now,
    maxAgeMs: state.maxAgeMs,
  };
  const currentOverview = libraryNoticeOverview(overviewInput);
  const action = singleValue(values, "action");

  if (action === BACK_TO_OVERVIEW_ACTION) {
    return buildOverviewState(
      state.entries,
      state.saved,
      state.maxAgeMs,
      state.previousOverview,
      currentOverview,
      state.saved,
    );
  }

  if (action === OPEN_REVIEW_ACTION) {
    const entryId = singleValue(values, "entry");
    if (entryId === null) {
      return buildOverviewState(
        state.entries,
        state.saved,
        state.maxAgeMs,
        state.previousOverview,
        currentOverview,
        state.saved,
      );
    }
    const nextScreen = readLibraryNoticeOverviewAction(values, overviewInput);
    if (nextScreen.stage !== "notice-review") {
      return buildOverviewState(
        state.entries,
        state.saved,
        state.maxAgeMs,
        state.previousOverview,
        currentOverview,
        state.saved,
      );
    }
    const row = findRow(currentOverview, nextScreen.entryId);
    if (row === undefined) {
      return buildOverviewState(
        state.entries,
        state.saved,
        state.maxAgeMs,
        state.previousOverview,
        currentOverview,
        state.saved,
      );
    }
    return buildReviewState(
      state.entries,
      state.saved,
      state.maxAgeMs,
      state.previousOverview,
      currentOverview,
      state.saved,
      nextScreen,
      row,
    );
  }

  if (
    action === CANCEL_NOTICE_ACTION &&
    state.screen.stage === "notice-review"
  ) {
    const entryId = singleValue(values, "entry");
    if (entryId === null || entryId !== state.screen.entryId) {
      return buildOverviewState(
        state.entries,
        state.saved,
        state.maxAgeMs,
        state.previousOverview,
        currentOverview,
        state.saved,
      );
    }
    const row = findRow(currentOverview, entryId);
    return buildCancelledState(
      state.entries,
      state.saved,
      state.maxAgeMs,
      state.previousOverview,
      currentOverview,
      state.saved,
      entryId,
      row,
    );
  }

  return buildOverviewState(
    state.entries,
    state.saved,
    state.maxAgeMs,
    state.previousOverview,
    currentOverview,
    state.saved,
  );
}

/**
 * Replace the cached snapshot with a caller-supplied list (for example after a
 * later fresh check arrives) and recompute the overview at the supplied clock.
 */
export function applyWithdrawalOverviewSnapshot(
  state: WithdrawalOverviewExpiryState,
  saved: NoticeSnapshot | null,
  clock: WithdrawalOverviewClock,
): WithdrawalOverviewExpiryState {
  const readClock = assertClock(clock);
  const nextSaved = copySnapshot(saved);
  const now = readClock();
  const currentOverview = libraryNoticeOverview({
    entries: state.entries,
    saved: nextSaved,
    now,
    maxAgeMs: state.maxAgeMs,
  });

  return buildOverviewState(
    state.entries,
    nextSaved,
    state.maxAgeMs,
    state.previousOverview,
    currentOverview,
    state.saved,
  );
}
