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

export type WithdrawalVersionTransitionInput = {
  readonly belt: string;
  readonly currentVersion: string;
  readonly availableVersions: readonly string[];
  readonly saved: WithdrawalVersionSnapshot | null;
  readonly now: Date;
  readonly maxAgeMs: number;
};

export type WithdrawalVersionTransitionRow = {
  readonly version: string;
  readonly current: boolean;
  readonly noticeCheck: NoticeCheck;
  readonly matchingNotices: readonly ConcurrentNoticeEntry[];
};

function noticeCell(row: WithdrawalVersionTransitionRow): ViewElement {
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
    ...row.matchingNotices.map(({ notice, scope }) => {
      const state = notice.state === "withdrawn" ? "Withdrawn" : "On hold";
      const appliesTo = scope === "belt-wide" ? "all versions" : "this version";
      return el(
        "p",
        {},
        el("strong", {}, state),
        ` (${appliesTo}) — `,
        safeBeltNoticeText(notice.reason),
      );
    }),
  );
}

function versionRow(row: WithdrawalVersionTransitionRow): ViewElement {
  const { lastChecked, stale } = row.noticeCheck;
  const date =
    lastChecked === null ? "Unavailable" : safeBeltNoticeText(lastChecked);
  return el(
    "tr",
    {},
    el(
      "th",
      { scope: "row" },
      row.current ? "Current " : "Alternative ",
      safeBeltNoticeText(row.version),
    ),
    noticeCell(row),
    el("td", {}, stale ? `${date} (stale)` : date),
  );
}

/** Show the current revision first, then each distinct alternative in supplied order. */
export function withdrawalVersionTransitionTable({
  belt,
  currentVersion,
  availableVersions,
  saved,
  now,
  maxAgeMs,
}: WithdrawalVersionTransitionInput): {
  readonly rows: readonly WithdrawalVersionTransitionRow[];
  readonly view: PickerView;
} {
  const versions = new Set([currentVersion, ...availableVersions]);
  const rows = Array.from(
    versions,
    (version): WithdrawalVersionTransitionRow => {
      // This calls checkBeltNotice once and retains any overlapping reasons.
      const { noticeCheck, matchingNotices } =
        reviewWithdrawalConcurrentReasons({
          belt,
          version,
          saved,
          now,
          maxAgeMs,
        });
      return {
        version,
        current: version === currentVersion,
        noticeCheck,
        matchingNotices,
      };
    },
  );
  const title = `Withdrawal notices for ${safeBeltNoticeText(belt)} by version`;
  const table = el(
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
      ),
    ),
    el("tbody", {}, ...rows.map(versionRow)),
  );
  return { rows, view: { title, body: [table], announcement: null } };
}
