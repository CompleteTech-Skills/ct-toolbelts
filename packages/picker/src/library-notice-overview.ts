import {
  checkBeltNotice,
  needsRefresh,
  readBeltNotices,
  safeBeltNoticeText,
  type BeltNoticeList,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";
import type { BeltViewInput } from "./belt-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  withdrawalReviewScreen,
  type WithdrawalReviewInput,
  type WithdrawalReviewScreen,
} from "./withdrawal-review-screen.ts";

export type LibraryBeltSource = "saved" | "imported";

export type LibraryBeltEntry = {
  id: string;
  source: LibraryBeltSource;
  beltName: string;
  version: string;
  belt: BeltViewInput;
};

export type NoticeSnapshot = {
  list: BeltNoticeList;
  checkedAt: string;
};

export type LibraryNoticeOverviewInput = {
  entries: readonly LibraryBeltEntry[];
  saved: NoticeSnapshot | null;
  now: Date;
  maxAgeMs: number;
};

export type LibraryNoticeRow = {
  readonly id: string;
  readonly source: LibraryBeltSource;
  readonly beltName: string;
  readonly version: string;
  readonly noticeCheck: NoticeCheck;
  readonly reviewInput: WithdrawalReviewInput;
};

export type LibraryNoticeOverview = {
  readonly stage: "overview";
  readonly evaluatedAt: string;
  readonly lastChecked: string | null;
  readonly stale: boolean;
  readonly snapshotStatus: "current" | "stale" | "missing";
  readonly counts: {
    readonly total: number;
    readonly warn: number;
    readonly unknown: number;
    readonly clear: number;
  };
  readonly rows: readonly LibraryNoticeRow[];
  readonly view: PickerView;
  readonly body: readonly ViewNode[];
};

export type LibraryNoticeReview = {
  readonly stage: "notice-review";
  readonly entryId: string;
  readonly review: WithdrawalReviewScreen;
  readonly view: PickerView;
  readonly body: readonly ViewNode[];
};

export type LibraryNoticeScreen = LibraryNoticeOverview | LibraryNoticeReview;

const OPEN_REVIEW_ACTION = "open-notice-review";
const BACK_TO_OVERVIEW_ACTION = "back-to-overview";

function assertNow(now: Date): Date {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("now must be a valid Date");
  }
  return new Date(now.getTime());
}

function assertMaxAge(maxAgeMs: number): void {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    throw new TypeError("maxAgeMs must be positive and finite");
  }
}

function isValidDateString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

function singleValue(values: ActionValues, key: string): string | null {
  const list = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(list) && list.length === 1 ? list[0] : null;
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

function validateEntries(
  entries: readonly LibraryBeltEntry[],
): LibraryBeltEntry[] {
  if (!Array.isArray(entries)) {
    throw new TypeError("entries must be an array");
  }
  const seenIds = new Set<string>();
  return entries.map((entry) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new TypeError("Library belt entry must be an object");
    }
    if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
      throw new TypeError("Library belt entry id must be a non-empty string");
    }
    if (seenIds.has(entry.id)) {
      throw new TypeError(`Duplicate library belt entry id: ${entry.id}`);
    }
    seenIds.add(entry.id);
    if (entry.source !== "saved" && entry.source !== "imported") {
      throw new TypeError("Library belt source must be 'saved' or 'imported'");
    }
    if (
      typeof entry.beltName !== "string" ||
      entry.beltName.trim().length === 0
    ) {
      throw new TypeError("Library belt name must be a non-empty string");
    }
    if (
      typeof entry.version !== "string" ||
      entry.version.trim().length === 0
    ) {
      throw new TypeError("Library belt version must be a non-empty string");
    }
    return entry;
  });
}

function sourceLabel(source: LibraryBeltSource): string {
  return source === "saved" ? "Saved" : "Imported";
}

function statusLabel(check: NoticeCheck): string {
  if (check.status === "warn") {
    const state = check.notice?.state === "withdrawn" ? "withdrawn" : "on hold";
    return check.stale
      ? `Warning: ${state} (saved list is stale)`
      : `Warning: ${state}`;
  }
  if (check.status === "unknown") {
    return check.lastChecked === null
      ? "Unknown (not clear: no saved check)"
      : "Unknown (not clear: saved list is stale)";
  }
  return "Clear";
}

function renderRow(row: LibraryNoticeRow): ViewNode {
  const beltName = safeBeltNoticeText(row.beltName);
  const version = safeBeltNoticeText(row.version);
  const source = sourceLabel(row.source);
  const status = statusLabel(row.noticeCheck);
  const details: ViewNode[] = [
    el("strong", {}, `${beltName} (${version})`),
    ` — ${source} — ${status}`,
  ];

  if (row.noticeCheck.status === "warn" && row.noticeCheck.notice !== null) {
    const scope =
      row.noticeCheck.notice.version === null
        ? "Applies to all versions"
        : `Applies to version ${safeBeltNoticeText(row.noticeCheck.notice.version)}`;
    details.push(
      el(
        "p",
        {},
        `${safeBeltNoticeText(row.noticeCheck.notice.reason)} (${scope})`,
      ),
      actionForm(
        OPEN_REVIEW_ACTION,
        { entry: row.id },
        el(
          "button",
          { type: "submit" },
          `Review warning for ${beltName} (${version})`,
        ),
      ),
    );
  } else if (row.noticeCheck.status === "unknown") {
    details.push(el("p", {}, safeBeltNoticeText(row.noticeCheck.text)));
  } else {
    details.push(el("p", {}, safeBeltNoticeText(row.noticeCheck.text)));
  }

  return el("li", {}, ...details);
}

/**
 * Build a read-only notice overview for saved and imported belts checked
 * against one supplied notice snapshot and one supplied timestamp.
 */
export function libraryNoticeOverview(
  input: LibraryNoticeOverviewInput,
): LibraryNoticeOverview {
  const evaluatedDate = assertNow(input.now);
  assertMaxAge(input.maxAgeMs);
  const evaluatedAt = evaluatedDate.toISOString();
  const snapshot = copySnapshot(input.saved);
  const entries = validateEntries(input.entries);

  const stale = needsRefresh(snapshot, evaluatedDate, input.maxAgeMs);
  const lastChecked =
    snapshot !== null && isValidDateString(snapshot.checkedAt)
      ? snapshot.checkedAt
      : null;
  const snapshotStatus: "current" | "stale" | "missing" =
    snapshot === null ? "missing" : stale ? "stale" : "current";

  const rows: LibraryNoticeRow[] = entries.map((entry) => {
    const noticeCheck = checkBeltNotice({
      belt: entry.beltName,
      version: entry.version,
      saved: snapshot,
      now: evaluatedDate,
      maxAgeMs: input.maxAgeMs,
    });
    return {
      id: entry.id,
      source: entry.source,
      beltName: entry.beltName,
      version: entry.version,
      noticeCheck,
      reviewInput: {
        belt: entry.belt,
        beltName: entry.beltName,
        version: entry.version,
        noticeCheck,
      },
    };
  });

  let warn = 0;
  let unknown = 0;
  let clear = 0;
  for (const row of rows) {
    if (row.noticeCheck.status === "warn") warn += 1;
    else if (row.noticeCheck.status === "unknown") unknown += 1;
    else clear += 1;
  }
  const counts = { total: rows.length, warn, unknown, clear };

  const snapshotMessage =
    snapshotStatus === "missing"
      ? "No saved notice snapshot is available. Last checked: never. Unchecked belts are unknown, not clear."
      : snapshotStatus === "stale"
        ? lastChecked !== null
          ? `Last checked: ${safeBeltNoticeText(lastChecked)} (saved snapshot is out of date). Belts without a matching notice are unknown, not clear.`
          : "Last checked: unavailable (saved snapshot is out of date). Belts without a matching notice are unknown, not clear."
        : `Last checked: ${safeBeltNoticeText(lastChecked ?? "")}. Saved snapshot is current.`;

  const summarySection = el(
    "section",
    { "aria-label": "Notice snapshot status" },
    el("p", {}, snapshotMessage),
    el("p", {}, `Checked as of: ${evaluatedAt}`),
    el(
      "p",
      {},
      `Summary: ${counts.total} total, ${counts.warn} warned, ${counts.unknown} unknown, ${counts.clear} clear.`,
    ),
    el(
      "p",
      {},
      "This overview is read-only. Opening a warning does not load or approve any belt.",
    ),
  );

  const listSection: ViewNode =
    rows.length === 0
      ? el("p", {}, "No saved or imported belts are in this library.")
      : el("ul", {}, ...rows.map(renderRow));

  const body: ViewNode[] = [summarySection, listSection];
  const announcement = `${counts.warn} warned, ${counts.unknown} unknown, ${counts.clear} clear. ${snapshotMessage}`;
  const view: PickerView = {
    title: "Belt notice overview",
    body,
    announcement,
  };

  return {
    stage: "overview",
    evaluatedAt,
    lastChecked,
    stale,
    snapshotStatus,
    counts,
    rows,
    view,
    body,
  };
}

/**
 * Resolve navigation between the read-only overview and the existing
 * withdrawal review screen for a named warning. Never loads or approves.
 */
export function readLibraryNoticeOverviewAction(
  values: ActionValues,
  input: LibraryNoticeOverviewInput,
): LibraryNoticeScreen {
  const overview = libraryNoticeOverview(input);
  const action = singleValue(values, "action");
  if (action === BACK_TO_OVERVIEW_ACTION) {
    return overview;
  }
  if (action !== OPEN_REVIEW_ACTION) {
    return overview;
  }
  const entryId = singleValue(values, "entry");
  if (entryId === null) {
    return overview;
  }
  const row = overview.rows.find((candidate) => candidate.id === entryId);
  if (row === undefined || !row.noticeCheck.needsPerson) {
    return overview;
  }
  const review = withdrawalReviewScreen({
    ...row.reviewInput,
    showActions: false,
  });
  const body: ViewNode[] = [
    ...review.body,
    actionForm(
      BACK_TO_OVERVIEW_ACTION,
      {},
      el("button", { type: "submit" }, "Back to notice overview"),
    ),
  ];
  return {
    stage: "notice-review",
    entryId: row.id,
    review,
    view: {
      ...review.view,
      body,
    },
    body,
  };
}
