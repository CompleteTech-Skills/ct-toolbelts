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
  reviewWithdrawalVersionScope,
  type WithdrawalVersionEntry,
  type WithdrawalVersionSnapshot,
} from "./withdrawal-version-scope-review.ts";

export type WithdrawalCopyVersionHandoffInput = {
  readonly beltName: string;
  readonly savedCopy: Omit<WithdrawalVersionEntry, "beltName">;
  readonly replacementVersion: string;
  readonly otherCopies: readonly Omit<WithdrawalVersionEntry, "beltName">[];
  readonly snapshot: WithdrawalVersionSnapshot | null;
  readonly now: Date;
  readonly maxAgeMs: number;
};

export type WithdrawalCopyVersionHandoffRow = {
  readonly id: string;
  readonly source: WithdrawalVersionEntry["source"];
  readonly role: "previous" | "replacement" | "other-copy";
  readonly version: string;
  readonly noticeCheck: NoticeCheck;
  readonly status: NoticeCheck["status"];
  readonly stale: boolean;
  readonly lastChecked: string | null;
  readonly matchingNotices: readonly ConcurrentNoticeEntry[];
};

export type WithdrawalCopyVersionHandoff = {
  readonly rows: readonly WithdrawalCopyVersionHandoffRow[];
  readonly view: PickerView;
};

function noticeText(entries: readonly ConcurrentNoticeEntry[]): ViewElement[] {
  return entries.map(({ notice, scope }) =>
    el(
      "p",
      {},
      `${notice.state === "withdrawn" ? "Withdrawn" : "On hold"} (${scope === "belt-wide" ? "whole belt" : "this version"}): `,
      safeBeltNoticeText(notice.reason),
    ),
  );
}

function rowView(row: WithdrawalCopyVersionHandoffRow): ViewElement {
  const label =
    row.role === "replacement"
      ? "Replacement version"
      : row.role === "previous"
        ? "Previous version"
        : row.source === "imported"
          ? "Imported copy"
          : "Other saved copy";
  const checked =
    row.lastChecked === null
      ? "Unavailable"
      : safeBeltNoticeText(row.lastChecked);
  return el(
    "tr",
    {},
    el("th", { scope: "row" }, `${label} ${safeBeltNoticeText(row.version)}`),
    el(
      "td",
      {},
      ...(row.status === "unknown"
        ? ["Status is unknown in the saved notice snapshot."]
        : row.matchingNotices.length === 0
          ? ["No matching notice in the saved snapshot."]
          : noticeText(row.matchingNotices)),
    ),
    el("td", {}, `${checked}${row.stale ? " (stale)" : ""}`),
  );
}

/** Compare a saved copy version handoff against one supplied offline notice snapshot. */
export function withdrawalCopyVersionHandoff(
  input: WithdrawalCopyVersionHandoffInput,
): WithdrawalCopyVersionHandoff {
  const entries: {
    readonly entry: WithdrawalVersionEntry;
    readonly role: WithdrawalCopyVersionHandoffRow["role"];
  }[] = [
    {
      entry: {
        ...input.savedCopy,
        beltName: input.beltName,
      },
      role: "previous",
    },
    {
      entry: {
        ...input.savedCopy,
        beltName: input.beltName,
        version: input.replacementVersion,
      },
      role: "replacement",
    },
    ...input.otherCopies.map((copy) => ({
      entry: { ...copy, beltName: input.beltName },
      role: "other-copy" as const,
    })),
  ];
  const reviewed = reviewWithdrawalVersionScope({
    entries: entries.map(({ entry }, index) => ({
      ...entry,
      id: `handoff-${index}`,
    })),
    saved: input.snapshot,
    now: input.now,
    maxAgeMs: input.maxAgeMs,
  });
  const rows = reviewed.rows.map((scopeRow, index) => {
    const { entry, role } = entries[index]!;
    const concurrent = reviewWithdrawalConcurrentReasons({
      belt: entry.beltName,
      version: entry.version,
      saved: input.snapshot,
      now: input.now,
      maxAgeMs: input.maxAgeMs,
    });
    return {
      id: entry.id,
      source: entry.source,
      role,
      version: entry.version,
      noticeCheck: scopeRow.noticeCheck,
      status: scopeRow.noticeCheck.status,
      stale: scopeRow.noticeCheck.stale,
      lastChecked: scopeRow.noticeCheck.lastChecked,
      matchingNotices: concurrent.matchingNotices,
    } satisfies WithdrawalCopyVersionHandoffRow;
  });

  const previous = rows[0]!;
  const replacement = rows[1]!;
  const replacementNoticeKeys = new Set(
    replacement.matchingNotices.map(({ notice }) =>
      JSON.stringify([
        notice.belt,
        notice.version,
        notice.state,
        notice.reason,
        notice.at,
      ]),
    ),
  );
  const priorReasons = previous.matchingNotices.filter(
    ({ notice, scope }) =>
      scope === "exact-version" &&
      !replacementNoticeKeys.has(
        JSON.stringify([
          notice.belt,
          notice.version,
          notice.state,
          notice.reason,
          notice.at,
        ]),
      ),
  );

  const body = [
    el(
      "p",
      {},
      "Both versions were evaluated against the same saved notice snapshot and review time. This read-only comparison does not load the belt or decide what to do.",
    ),
    el(
      "table",
      {
        "aria-label": `Withdrawal status by saved copy version for ${safeBeltNoticeText(input.beltName)}`,
      },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          el("th", { scope: "col" }, "Copy and version"),
          el("th", { scope: "col" }, "Applicable notices"),
          el("th", { scope: "col" }, "Last checked"),
        ),
      ),
      el("tbody", {}, ...rows.map(rowView)),
    ),
  ];
  if (priorReasons.length > 0) {
    body.push(
      el(
        "section",
        { "aria-label": "Earlier version reason" },
        el("h2", {}, "Earlier version reason"),
        ...noticeText(priorReasons),
        el(
          "p",
          {},
          replacement.status === "unknown"
            ? "The replacement status is unknown. We cannot confirm that the earlier notice was lifted while offline."
            : "This reason does not match the replacement version. The version change does not establish that the earlier notice was lifted.",
        ),
      ),
    );
  }
  return {
    rows,
    view: {
      title: `Withdrawal copy version handoff for ${safeBeltNoticeText(input.beltName)}`,
      body,
      announcement:
        "Read-only withdrawal status comparison by saved copy version.",
    },
  };
}
