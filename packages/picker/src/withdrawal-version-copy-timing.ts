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
import type { WithdrawalVersionSnapshot } from "./withdrawal-version-scope-review.ts";

type Copy = Readonly<
  Pick<LibraryEntry, "id" | "origin" | "name" | "version">
> & {
  readonly storedAt?: string | null;
};

export type WithdrawalVersionCopyTimingInput = {
  readonly belt: string;
  readonly currentVersion: string;
  readonly availableVersions: readonly string[];
  readonly entries: readonly Copy[];
  readonly saved: WithdrawalVersionSnapshot | null;
  readonly now: Date;
  readonly maxAgeMs: number;
};

export type WithdrawalVersionCopyTimingCopy = Copy & {
  readonly storedAt: string | null;
  readonly timing: "earlier" | "later" | "indeterminate";
};

export type WithdrawalVersionCopyTimingRow = {
  readonly version: string;
  readonly current: boolean;
  readonly noticeCheck: NoticeCheck;
  readonly matchingNotices: readonly ConcurrentNoticeEntry[];
  readonly copies: readonly WithdrawalVersionCopyTimingCopy[];
};

export type WithdrawalVersionCopyTiming = {
  readonly rows: readonly WithdrawalVersionCopyTimingRow[];
  readonly lastChecked: string | null;
  readonly stale: boolean;
  readonly view: PickerView;
};

function compareStorageTime(
  value: string | null | undefined,
  lastChecked: string | null,
): Pick<WithdrawalVersionCopyTimingCopy, "storedAt" | "timing"> {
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

function noticeCell(row: WithdrawalVersionCopyTimingRow): ViewElement {
  if (row.noticeCheck.status !== "warn") {
    return el(
      "td",
      {},
      row.noticeCheck.status === "unknown"
        ? "Unknown; not clear"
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

function copyText(copy: WithdrawalVersionCopyTimingCopy): string {
  const origin = copy.origin === "saved" ? "Saved" : "Imported";
  if (copy.storedAt === null)
    return `${origin} copy ${copy.id}: storage date unknown; order unknown.`;
  if (copy.timing === "indeterminate") {
    return `${origin} copy ${copy.id}: stored ${copy.storedAt}; order unknown.`;
  }
  return `${origin} copy ${copy.id}: stored ${copy.storedAt}, ${copy.timing} than the last check.`;
}

function versionRow(row: WithdrawalVersionCopyTimingRow): ViewElement {
  const date = row.noticeCheck.lastChecked ?? "Unavailable";
  return el(
    "tr",
    {},
    el(
      "th",
      { scope: "row" },
      `${row.current ? "Current" : "Version"} ${safeBeltNoticeText(row.version)}`,
    ),
    noticeCell(row),
    el(
      "td",
      {},
      row.noticeCheck.stale ? `${date} (saved list is out of date)` : date,
    ),
    el(
      "td",
      {},
      ...(row.copies.length === 0
        ? ["No saved or imported local copy."]
        : row.copies.map((copy) =>
            el("p", {}, safeBeltNoticeText(copyText(copy))),
          )),
    ),
  );
}

/** Show version notices and local copy timing against one offline snapshot. */
export function withdrawalVersionCopyTiming({
  belt,
  currentVersion,
  availableVersions,
  entries,
  saved,
  now,
  maxAgeMs,
}: WithdrawalVersionCopyTimingInput): WithdrawalVersionCopyTiming {
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) throw new TypeError("Duplicate library entry ID");
    ids.add(entry.id);
  }

  const versions = new Set([currentVersion, ...availableVersions]);
  const rows = Array.from(
    versions,
    (version): WithdrawalVersionCopyTimingRow => {
      const { noticeCheck, matchingNotices } =
        reviewWithdrawalConcurrentReasons({
          belt,
          version,
          saved,
          now,
          maxAgeMs,
        });
      const copies = entries
        .filter((entry) => entry.name === belt && entry.version === version)
        .map((entry): WithdrawalVersionCopyTimingCopy => ({
          ...entry,
          ...compareStorageTime(entry.storedAt, noticeCheck.lastChecked),
        }));
      return {
        version,
        current: version === currentVersion,
        noticeCheck,
        matchingNotices,
        copies,
      };
    },
  );

  const firstCheck = rows[0]?.noticeCheck;
  const lastChecked = firstCheck?.lastChecked ?? null;
  const stale = firstCheck?.stale ?? true;
  const checkedText =
    saved === null
      ? "No saved check is available."
      : lastChecked === null
        ? "The last check date is unavailable."
        : `Last checked on ${safeBeltNoticeText(lastChecked)}${stale ? "; the saved list is out of date." : "."}`;
  const title = `Withdrawal notices and local copies for ${safeBeltNoticeText(belt)} by version`;
  const view: PickerView = {
    title,
    announcement: `${checkedText} Each version shows its applicable notices and local copies. A newer copy is not cleared by an older saved list. You decide whether to use each copy.`,
    body: [
      el("p", {}, checkedText),
      el(
        "p",
        {},
        "A newer local copy does not make an older saved notice list current or clear the copy. Unknown dates leave storage order unknown. You decide whether to use each copy.",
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
            el("th", { scope: "col" }, "Version"),
            el("th", { scope: "col" }, "Notice and reason"),
            el("th", { scope: "col" }, "Last checked"),
            el("th", { scope: "col" }, "Saved and imported copies"),
          ),
        ),
        el("tbody", {}, ...rows.map(versionRow)),
      ),
    ],
  };
  return { rows, lastChecked, stale, view };
}
