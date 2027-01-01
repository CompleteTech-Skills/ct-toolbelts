import {
  checkBeltNotice,
  type BeltNoticeList,
  type NoticeCheck,
} from "./belt-notices.ts";

export type WithdrawalLibraryCopy = {
  id: string;
  origin: "saved" | "imported";
  name: string;
  version: string;
};

export type WithdrawalPublicListSnapshot = {
  entries: readonly { name: string; version: string }[];
  refreshFailed: boolean;
};

export type WithdrawalNoticeSnapshot = {
  list: BeltNoticeList;
  checkedAt: string;
};

export type WithdrawalPublicListRow = {
  id: string;
  origin: "saved" | "imported";
  name: string;
  version: string;
  publicStatus:
    "present" | "absent" | "unavailable" | "reappeared-different-version";
  noticeCheck: NoticeCheck;
  reason: string | null;
  lastChecked: string | null;
};

function publicStatus(
  copy: WithdrawalLibraryCopy,
  snapshot: WithdrawalPublicListSnapshot,
): WithdrawalPublicListRow["publicStatus"] {
  if (snapshot.refreshFailed) return "unavailable";
  if (
    snapshot.entries.some(
      (entry) => entry.name === copy.name && entry.version === copy.version,
    )
  ) {
    return "present";
  }
  if (snapshot.entries.some((entry) => entry.name === copy.name)) {
    return "reappeared-different-version";
  }
  return "absent";
}

/** Reconcile library copies with public presence while leaving withdrawal decisions to the notice checker. */
export function reconcileWithdrawalPublicList(o: {
  library: readonly WithdrawalLibraryCopy[];
  publicList: WithdrawalPublicListSnapshot;
  notices: WithdrawalNoticeSnapshot | null;
  now: Date;
  maxAgeMs: number;
}): { rows: WithdrawalPublicListRow[] } {
  if (!Array.isArray(o.library)) throw new TypeError("library must be a list");
  if (
    !o.publicList ||
    !Array.isArray(o.publicList.entries) ||
    typeof o.publicList.refreshFailed !== "boolean"
  ) {
    throw new TypeError("publicList must be a public list snapshot");
  }

  const rows = o.library.map((copy): WithdrawalPublicListRow => {
    if (
      !copy ||
      typeof copy.id !== "string" ||
      (copy.origin !== "saved" && copy.origin !== "imported") ||
      typeof copy.name !== "string" ||
      typeof copy.version !== "string"
    ) {
      throw new TypeError("library contains an invalid belt copy");
    }
    const noticeCheck = checkBeltNotice({
      belt: copy.name,
      version: copy.version,
      saved: o.notices,
      now: o.now,
      maxAgeMs: o.maxAgeMs,
    });
    return {
      id: copy.id,
      origin: copy.origin,
      name: copy.name,
      version: copy.version,
      publicStatus: publicStatus(copy, o.publicList),
      noticeCheck,
      reason: noticeCheck.notice?.reason ?? null,
      lastChecked: noticeCheck.lastChecked,
    };
  });
  return { rows };
}
