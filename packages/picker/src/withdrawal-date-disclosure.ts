import {
  safeBeltNoticeText,
  type BeltNotice,
  type BeltNoticeList,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";

export type WithdrawalDateMeaning =
  "notice-issued" | "list-generated" | "last-checked";

export type WithdrawalDateEntry = {
  readonly meaning: WithdrawalDateMeaning;
  readonly label: string;
  readonly date: string | null;
  readonly text: string;
};

export type WithdrawalDateChronologyInput = {
  readonly notice: BeltNotice;
  readonly sourceList: BeltNoticeList;
  readonly noticeCheck: NoticeCheck;
};

const meaningOrder: Record<WithdrawalDateMeaning, number> = {
  "notice-issued": 0,
  "list-generated": 1,
  "last-checked": 2,
};

const meaningLabels: Record<WithdrawalDateMeaning, string> = {
  "notice-issued": "Notice issued",
  "list-generated": "List generated",
  "last-checked": "Last checked",
};

function validDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

/** Label withdrawal dates by meaning and order known dates by their instant. */
export function withdrawalDateChronology(
  input: WithdrawalDateChronologyInput,
): WithdrawalDateEntry[] {
  const entries: Array<WithdrawalDateEntry & { timestamp: number }> = [
    {
      meaning: "notice-issued",
      label: meaningLabels["notice-issued"],
      date: input.notice.at,
      text: safeBeltNoticeText(input.notice.at),
      timestamp: Date.parse(input.notice.at),
    },
    {
      meaning: "list-generated",
      label: meaningLabels["list-generated"],
      date: input.sourceList.generated_at,
      text: safeBeltNoticeText(input.sourceList.generated_at),
      timestamp: Date.parse(input.sourceList.generated_at),
    },
  ];

  const lastChecked = input.noticeCheck.lastChecked;
  if (validDate(lastChecked)) {
    entries.push({
      meaning: "last-checked",
      label: meaningLabels["last-checked"],
      date: lastChecked,
      text: safeBeltNoticeText(lastChecked),
      timestamp: Date.parse(lastChecked),
    });
  }

  entries.sort(
    (left, right) =>
      left.timestamp - right.timestamp ||
      meaningOrder[left.meaning] - meaningOrder[right.meaning],
  );

  const result: WithdrawalDateEntry[] = entries.map(
    ({ timestamp: _timestamp, ...entry }) => entry,
  );
  if (!validDate(lastChecked)) {
    result.push({
      meaning: "last-checked",
      label: meaningLabels["last-checked"],
      date: null,
      text: "Unknown",
    });
  }
  return result;
}
