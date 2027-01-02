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

function indexPublicListEntries(
  entries: WithdrawalPublicListSnapshot["entries"],
): Map<string, Set<string>> {
  const versionsByName = new Map<string, Set<string>>();
  for (const entry of entries) {
    const { name, version } = entry;
    let versions = versionsByName.get(name);
    if (versions === undefined) {
      versions = new Set<string>();
      versionsByName.set(name, versions);
    }
    versions.add(version);
  }
  return versionsByName;
}

function publicStatusFromIndex(
  copy: WithdrawalLibraryCopy,
  versionsByName: ReadonlyMap<string, ReadonlySet<string>> | null,
): WithdrawalPublicListRow["publicStatus"] {
  if (versionsByName === null) return "unavailable";
  const versions = versionsByName.get(copy.name);
  if (versions === undefined) return "absent";
  return versions.has(copy.version)
    ? "present"
    : "reappeared-different-version";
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

  const versionsByName =
    o.publicList.refreshFailed || o.library.length === 0
      ? null
      : indexPublicListEntries(o.publicList.entries);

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
      publicStatus: publicStatusFromIndex(copy, versionsByName),
      noticeCheck,
      reason: noticeCheck.notice?.reason ?? null,
      lastChecked: noticeCheck.lastChecked,
    };
  });
  return { rows };
}
