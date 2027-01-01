import {
  needsRefresh,
  readBeltNotices,
  safeBeltNoticeText,
} from "../../core/src/belt-notices.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  reviewWithdrawalVersionScope,
  type WithdrawalVersionEntry,
  type WithdrawalVersionScopeRow,
  type WithdrawalVersionSnapshot,
} from "./withdrawal-version-scope-review.ts";

export type WithdrawalOfflineDateAnnouncementInput = {
  readonly entries: readonly WithdrawalVersionEntry[];
  readonly saved: WithdrawalVersionSnapshot | null;
  readonly now: Date;
  readonly maxAgeMs: number;
};

export type WithdrawalOfflineSnapshotStatus = "current" | "stale" | "missing";

export type WithdrawalOfflineDateAnnouncement = {
  readonly evaluatedAt: string;
  readonly snapshotStatus: WithdrawalOfflineSnapshotStatus;
  readonly lastChecked: string | null;
  readonly stale: boolean;
  readonly counts: {
    readonly total: number;
    readonly affected: number;
    readonly warn: number;
    readonly unknown: number;
    readonly clear: number;
  };
  readonly rows: readonly WithdrawalVersionScopeRow[];
  readonly affectedRows: readonly WithdrawalVersionScopeRow[];
  readonly announcement: string;
  readonly view: PickerView;
  readonly body: readonly ViewNode[];
};

function assertNow(now: Date): Date {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("now must be a valid Date");
  }
  return new Date(now.getTime());
}

function isValidDateString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

function copySnapshot(
  saved: WithdrawalVersionSnapshot | null,
): WithdrawalVersionSnapshot | null {
  if (saved === null) return null;
  if (typeof saved !== "object" || Array.isArray(saved)) {
    throw new TypeError("saved notice snapshot must be an object or null");
  }
  return {
    list: readBeltNotices(saved.list),
    checkedAt: saved.checkedAt,
  };
}

function pluralCopies(count: number): string {
  return count === 1 ? "1 copy" : `${count} copies`;
}

function sourceWord(source: WithdrawalVersionScopeRow["source"]): string {
  return source === "saved" ? "saved" : "imported";
}

function sourceLabel(source: WithdrawalVersionScopeRow["source"]): string {
  return source === "saved" ? "Saved" : "Imported";
}

function stateWord(state: "withdrawn" | "on-hold"): string {
  return state === "withdrawn" ? "withdrawn" : "on hold";
}

function scopeAnnouncementLabel(row: WithdrawalVersionScopeRow): string {
  return row.scope === "whole-belt" ? "whole belt" : "version only";
}

function scopeDisplayLabel(row: WithdrawalVersionScopeRow): string {
  return row.scope === "whole-belt"
    ? "Whole belt (applies to all versions)"
    : `Version ${safeBeltNoticeText(row.version)} only`;
}

function checkDateSentence(
  snapshotStatus: WithdrawalOfflineSnapshotStatus,
  lastChecked: string | null,
): string {
  if (snapshotStatus === "missing") {
    return "No saved check date is available.";
  }
  if (lastChecked === null) {
    return "Saved check date is unavailable (saved list is out of date).";
  }
  const safeDate = safeBeltNoticeText(lastChecked);
  return snapshotStatus === "stale"
    ? `Last checked on ${safeDate} (saved list is out of date).`
    : `Last checked on ${safeDate}.`;
}

function formatAffectedAnnouncement(row: WithdrawalVersionScopeRow): string {
  const notice = row.noticeCheck.notice;
  const state = notice === null ? "withdrawn" : stateWord(notice.state);
  const belt = safeBeltNoticeText(row.beltName);
  const version = safeBeltNoticeText(row.version);
  return `${sourceWord(row.source)} ${belt} ${version} (${state}, ${scopeAnnouncementLabel(row)})`;
}

function buildAnnouncement(input: {
  snapshotStatus: WithdrawalOfflineSnapshotStatus;
  lastChecked: string | null;
  total: number;
  unknown: number;
  clear: number;
  affectedRows: readonly WithdrawalVersionScopeRow[];
}): string {
  const parts: string[] = [
    checkDateSentence(input.snapshotStatus, input.lastChecked),
  ];

  if (input.total === 0) {
    parts.push("No library copies to review.");
    return parts.join(" ");
  }

  if (input.affectedRows.length > 0) {
    const listed = input.affectedRows
      .map(formatAffectedAnnouncement)
      .join(", ");
    parts.push(`Affected copies: ${listed}.`);
    if (input.unknown > 0) {
      parts.push(`${pluralCopies(input.unknown)} unknown, not clear.`);
    }
    if (input.clear > 0) {
      parts.push(`${pluralCopies(input.clear)} clear.`);
    }
    return parts.join(" ");
  }

  if (input.snapshotStatus === "missing") {
    parts.push(
      `No confirmed notices; all ${pluralCopies(input.total)} are unknown, not clear.`,
    );
  } else if (input.snapshotStatus === "stale") {
    parts.push(
      `No matching notices in the saved list; all ${pluralCopies(input.total)} are unknown, not clear.`,
    );
  } else {
    parts.push(
      `No matching notices; all ${pluralCopies(input.total)} are clear.`,
    );
  }
  return parts.join(" ");
}

function renderRow(row: WithdrawalVersionScopeRow): ViewNode {
  const belt = safeBeltNoticeText(row.beltName);
  const version = safeBeltNoticeText(row.version);
  const source = sourceLabel(row.source);
  const check = row.noticeCheck;

  if (check.status === "warn" && check.notice !== null) {
    const state = stateWord(check.notice.state);
    const staleSuffix = check.stale ? " (saved list is out of date)" : "";
    return el(
      "li",
      {},
      el("strong", {}, `${belt} (${version})`),
      ` — ${source} — Warning: ${state}${staleSuffix}`,
      el("p", {}, `Scope: ${scopeDisplayLabel(row)}`),
      el("p", {}, `Reason: ${safeBeltNoticeText(check.notice.reason)}`),
      el("p", {}, `Notice issued: ${safeBeltNoticeText(check.notice.at)}`),
    );
  }

  if (check.status === "unknown") {
    const statusText =
      check.lastChecked === null
        ? "Unknown (not clear: no saved check)"
        : "Unknown (not clear: saved list is out of date)";
    return el(
      "li",
      {},
      el("strong", {}, `${belt} (${version})`),
      ` — ${source} — ${statusText}`,
    );
  }

  return el(
    "li",
    {},
    el("strong", {}, `${belt} (${version})`),
    ` — ${source} — Clear`,
  );
}

/**
 * Compose `reviewWithdrawalVersionScope` with a read-only picker summary that
 * announces the saved check date once and identifies which saved or imported
 * versions still carry a notice. Performs no refresh requests, loading, or
 * automatic holds, and preserves the user's choice.
 */
export function announceWithdrawalOfflineDate(
  input: WithdrawalOfflineDateAnnouncementInput,
): WithdrawalOfflineDateAnnouncement {
  const evaluatedDate = assertNow(input.now);
  const evaluatedAt = evaluatedDate.toISOString();
  const snapshot = copySnapshot(input.saved);

  const stale = needsRefresh(snapshot, evaluatedDate, input.maxAgeMs);
  const lastChecked =
    snapshot !== null && isValidDateString(snapshot.checkedAt)
      ? snapshot.checkedAt
      : null;
  const snapshotStatus: WithdrawalOfflineSnapshotStatus =
    snapshot === null ? "missing" : stale ? "stale" : "current";

  const review = reviewWithdrawalVersionScope({
    entries: input.entries,
    saved: snapshot,
    now: evaluatedDate,
    maxAgeMs: input.maxAgeMs,
  });

  const rows = review.rows;
  const affectedRows = rows.filter(
    (row) =>
      row.noticeCheck.status === "warn" && row.noticeCheck.notice !== null,
  );
  let warn = 0;
  let unknown = 0;
  let clear = 0;
  for (const row of rows) {
    if (row.noticeCheck.status === "warn") warn += 1;
    else if (row.noticeCheck.status === "unknown") unknown += 1;
    else clear += 1;
  }
  const counts = {
    total: rows.length,
    affected: affectedRows.length,
    warn,
    unknown,
    clear,
  };

  const announcement = buildAnnouncement({
    snapshotStatus,
    lastChecked,
    total: counts.total,
    unknown: counts.unknown,
    clear: counts.clear,
    affectedRows,
  });

  const summarySection = el(
    "section",
    { "aria-label": "Offline notice check summary" },
    el("p", {}, checkDateSentence(snapshotStatus, lastChecked)),
    el(
      "p",
      {},
      `Copies reviewed: ${counts.total} total, ${counts.warn} warned, ${counts.unknown} unknown, ${counts.clear} clear.`,
    ),
    el(
      "p",
      {},
      "This summary does not refresh, load, or hold any belt. You can still decide whether to use each copy.",
    ),
  );

  const listSection: ViewNode =
    rows.length === 0
      ? el("p", {}, "No saved or imported library copies to review.")
      : el("ul", {}, ...rows.map(renderRow));

  const body: ViewNode[] = [summarySection, listSection];
  const view: PickerView = {
    title: "Offline withdrawal notice summary",
    body,
    announcement,
  };

  return {
    evaluatedAt,
    snapshotStatus,
    lastChecked,
    stale,
    counts,
    rows,
    affectedRows,
    announcement,
    view,
    body,
  };
}
