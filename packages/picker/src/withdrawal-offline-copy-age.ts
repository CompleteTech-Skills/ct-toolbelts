import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
  safeBeltNoticeText,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";
import {
  reviewWithdrawalConcurrentReasons,
  type ConcurrentNoticeEntry,
} from "./withdrawal-concurrent-reasons.ts";
import {
  announceWithdrawalOfflineDate,
  type WithdrawalOfflineDateAnnouncementInput,
} from "./withdrawal-offline-date-announcement.ts";

type Copy = Readonly<Pick<LibraryEntry, "id" | "origin" | "name" | "version">>;

export type WithdrawalOfflineCopyAgeInput = Omit<
  WithdrawalOfflineDateAnnouncementInput,
  "entries"
> & {
  readonly entries: readonly (Copy & { readonly storedAt?: string | null })[];
};

export type WithdrawalOfflineCopyAgeRow = Copy & {
  readonly storedAt: string | null;
  readonly timing: "earlier" | "later" | "indeterminate";
  readonly noticeCheck: NoticeCheck;
  readonly matchingNotices: readonly ConcurrentNoticeEntry[];
};

export type WithdrawalOfflineCopyAge = {
  readonly rows: readonly WithdrawalOfflineCopyAgeRow[];
  readonly lastChecked: string | null;
  readonly stale: boolean;
  readonly view: PickerView;
};

function compareStorageTime(
  value: string | null | undefined,
  lastChecked: string | null,
): Pick<WithdrawalOfflineCopyAgeRow, "storedAt" | "timing"> {
  // The library writes canonical ISO timestamps. Reject dates that roll over.
  const stored = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(stored) || new Date(stored).toISOString() !== value) {
    return { storedAt: null, timing: "indeterminate" };
  }
  const checked = lastChecked === null ? NaN : Date.parse(lastChecked);
  return {
    storedAt: value,
    timing:
      stored < checked
        ? "earlier"
        : stored > checked
          ? "later"
          : "indeterminate",
  };
}

function timingText(row: WithdrawalOfflineCopyAgeRow): string {
  if (row.storedAt === null) return "Storage time unavailable. Order unknown.";
  if (row.noticeCheck.lastChecked === null)
    return `${row.storedAt} — order unknown without a check date.`;
  if (row.timing === "indeterminate")
    return `${row.storedAt} — same timestamp as the check. Order unknown.`;
  return `${row.storedAt} — ${row.timing} than the last check.`;
}

function noticeCell(row: WithdrawalOfflineCopyAgeRow): ViewElement {
  if (row.noticeCheck.status !== "warn") {
    return el(
      "td",
      {},
      row.noticeCheck.status === "unknown"
        ? "Unknown"
        : "No matching notice in the saved list",
    );
  }
  return el(
    "td",
    {},
    ...row.matchingNotices.map(({ notice, scope }) =>
      el(
        "p",
        {},
        el(
          "strong",
          {},
          notice.state === "withdrawn" ? "Withdrawn" : "On hold",
        ),
        scope === "belt-wide" ? " (all versions) — " : " (this version) — ",
        safeBeltNoticeText(notice.reason),
        ` Issued ${safeBeltNoticeText(notice.at)}.`,
      ),
    ),
  );
}

function copyRow(row: WithdrawalOfflineCopyAgeRow): ViewElement {
  const origin = row.origin === "saved" ? "Saved" : "Imported";
  return el(
    "tr",
    {},
    el(
      "th",
      { scope: "row" },
      safeBeltNoticeText(`${origin} ${row.name} ${row.version} (${row.id})`),
    ),
    el("td", {}, timingText(row)),
    noticeCell(row),
  );
}

/** Compare local storage times only after checking every copy against the supplied list. */
export function reviewWithdrawalOfflineCopyAge({
  entries,
  saved,
  now,
  maxAgeMs,
}: WithdrawalOfflineCopyAgeInput): WithdrawalOfflineCopyAge {
  if (entries.length === 0) {
    const { lastChecked, stale, view } = announceWithdrawalOfflineDate({
      entries: [],
      saved,
      now,
      maxAgeMs,
    });
    return { rows: [], lastChecked, stale, view };
  }

  const ids = new Set<string>();
  const rows = entries.map(
    ({ id, origin, name, version, storedAt }): WithdrawalOfflineCopyAgeRow => {
      if (ids.has(id)) throw new TypeError("Duplicate library entry ID");
      ids.add(id);
      const { noticeCheck, matchingNotices } =
        reviewWithdrawalConcurrentReasons({
          belt: name,
          version,
          saved,
          now,
          maxAgeMs,
        });
      return {
        id,
        origin,
        name,
        version,
        noticeCheck,
        matchingNotices,
        ...compareStorageTime(storedAt, noticeCheck.lastChecked),
      };
    },
  );

  const { lastChecked, stale } = rows[0].noticeCheck;
  const date =
    saved === null
      ? "No saved check is available."
      : lastChecked === null
        ? "The last check date is unavailable."
        : `Last checked on ${safeBeltNoticeText(lastChecked)}.`;
  const status =
    stale && saved !== null ? `${date} The saved list is out of date.` : date;
  const results = { warn: 0, clear: 0, unknown: 0 };
  const times = { earlier: 0, later: 0, indeterminate: 0 };
  for (const row of rows) {
    results[row.noticeCheck.status]++;
    times[row.timing]++;
  }
  const order =
    times.indeterminate === rows.length
      ? "Storage order is unknown for all copies."
      : `${times.earlier} stored earlier, ${times.later} stored later, ${times.indeterminate} with unknown order.`;
  const summary = `${status} ${results.warn} with warnings, ${results.unknown} unknown, ${results.clear} without a matching notice. ${order}`;
  const title = "Offline withdrawal review by copy";
  const view: PickerView = {
    title,
    announcement: summary,
    body: [
      el("p", {}, summary),
      el(
        "p",
        {},
        "Storage time alone cannot tell you whether a belt was withdrawn. You decide whether to use each copy.",
      ),
      el(
        "table",
        { "aria-label": title },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Library copy"),
            el("th", { scope: "col" }, "Storage time"),
            el("th", { scope: "col" }, "Withdrawal check"),
          ),
        ),
        el("tbody", {}, ...rows.map(copyRow)),
      ),
    ],
  };
  return { rows, lastChecked, stale, view };
}
