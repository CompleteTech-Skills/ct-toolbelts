import {
  checkBeltNotice,
  type BeltNoticeList,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";

export type WithdrawalVersionSource = "saved" | "imported";

export type WithdrawalVersionEntry = {
  readonly id: string;
  readonly source: WithdrawalVersionSource;
  readonly beltName: string;
  readonly version: string;
};

export type WithdrawalVersionSnapshot = {
  readonly list: BeltNoticeList;
  readonly checkedAt: string;
};

export type WithdrawalVersionScopeRow = {
  readonly id: string;
  readonly source: WithdrawalVersionSource;
  readonly beltName: string;
  readonly version: string;
  readonly noticeCheck: NoticeCheck;
  readonly scope: "whole-belt" | "version" | null;
};

export type WithdrawalVersionScopeReview = {
  readonly rows: readonly WithdrawalVersionScopeRow[];
};

/** Check each saved or imported belt revision independently, for display only. */
export function reviewWithdrawalVersionScope(input: {
  readonly entries: readonly WithdrawalVersionEntry[];
  readonly saved: WithdrawalVersionSnapshot | null;
  readonly now: Date;
  readonly maxAgeMs: number;
}): WithdrawalVersionScopeReview {
  const ids = new Set<string>();
  const rows = input.entries.map((entry): WithdrawalVersionScopeRow => {
    if (ids.has(entry.id)) {
      throw new TypeError(`Duplicate library belt entry id: ${entry.id}`);
    }
    ids.add(entry.id);
    const noticeCheck = checkBeltNotice({
      belt: entry.beltName,
      version: entry.version,
      saved: input.saved,
      now: input.now,
      maxAgeMs: input.maxAgeMs,
    });
    const notice = noticeCheck.notice;
    return {
      id: entry.id,
      source: entry.source,
      beltName: entry.beltName,
      version: entry.version,
      noticeCheck,
      scope:
        notice === null
          ? null
          : notice.version === null
            ? "whole-belt"
            : "version",
    };
  });
  return { rows };
}
