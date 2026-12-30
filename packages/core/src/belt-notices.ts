export type BeltNotice = {
  belt: string;
  version: string | null;
  state: "withdrawn" | "on-hold";
  reason: string;
  at: string;
};

export type BeltNoticeList = {
  format_version: 1;
  generated_at: string;
  notices: BeltNotice[];
};

export type NoticeCheck = {
  status: "clear" | "warn" | "unknown";
  notice: BeltNotice | null;
  needsPerson: boolean;
  stale: boolean;
  lastChecked: string | null;
  text: string;
};

const noticeListFields = new Set(["format_version", "generated_at", "notices"]);
const noticeFields = new Set(["belt", "version", "state", "reason", "at"]);
const unsafeTextPattern = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertKnownFields(
  value: Record<string, unknown>,
  fields: Set<string>,
): void {
  if (Object.keys(value).some((field) => !fields.has(field))) {
    throw new TypeError("Unknown field in belt notice list");
  }
}

function isDate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}

function assertMaxAge(maxAgeMs: number): void {
  if (!Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    throw new TypeError("maxAgeMs must be positive and finite");
  }
}

function assertNow(now: Date): number {
  const time = now.getTime();
  if (!Number.isFinite(time)) throw new TypeError("now must be a valid date");
  return time;
}

/** Remove control and formatting characters before showing notice text. */
export function safeBeltNoticeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

/** Validate and copy a public belt notice list without retaining caller-owned objects. */
export function readBeltNotices(value: unknown): BeltNoticeList {
  if (!isRecord(value))
    throw new TypeError("Belt notice list must be an object");
  assertKnownFields(value, noticeListFields);
  if (value.format_version !== 1)
    throw new TypeError("Unsupported belt notice list format");
  if (!isDate(value.generated_at))
    throw new TypeError("Invalid belt notice list date");
  if (!Array.isArray(value.notices) || value.notices.length > 10_000) {
    throw new TypeError("Invalid number of belt notices");
  }

  const notices = value.notices.map((entry): BeltNotice => {
    if (!isRecord(entry)) throw new TypeError("Belt notice must be an object");
    assertKnownFields(entry, noticeFields);
    if (typeof entry.belt !== "string" || entry.belt.trim().length === 0) {
      throw new TypeError("Invalid belt name in notice");
    }
    if (
      entry.version !== null &&
      (typeof entry.version !== "string" || entry.version.length === 0)
    ) {
      throw new TypeError("Invalid belt version in notice");
    }
    if (entry.state !== "withdrawn" && entry.state !== "on-hold") {
      throw new TypeError("Invalid belt notice state");
    }
    if (
      typeof entry.reason !== "string" ||
      entry.reason.trim().length === 0 ||
      entry.reason.length > 500
    ) {
      throw new TypeError("Invalid belt notice reason");
    }
    if (!isDate(entry.at)) throw new TypeError("Invalid belt notice date");
    return {
      belt: entry.belt,
      version: entry.version,
      state: entry.state,
      reason: entry.reason,
      at: entry.at,
    };
  });

  return { format_version: 1, generated_at: value.generated_at, notices };
}

/** Return whether a saved list should be refreshed before it is relied on. */
export function needsRefresh(
  saved: { checkedAt: string } | null,
  now: Date,
  maxAgeMs: number,
): boolean {
  const currentTime = assertNow(now);
  assertMaxAge(maxAgeMs);
  if (saved === null || !isDate(saved.checkedAt)) return true;
  const checkedTime = Date.parse(saved.checkedAt);
  return checkedTime > currentTime || currentTime - checkedTime > maxAgeMs;
}

/** Check one belt version against its saved public notice list. */
export function checkBeltNotice(o: {
  belt: string;
  version: string;
  saved: { list: BeltNoticeList; checkedAt: string } | null;
  now: Date;
  maxAgeMs: number;
}): NoticeCheck {
  assertNow(o.now);
  assertMaxAge(o.maxAgeMs);
  if (typeof o.belt !== "string" || typeof o.version !== "string") {
    throw new TypeError("Belt name and version must be strings");
  }

  const stale = needsRefresh(o.saved, o.now, o.maxAgeMs);
  const checkedAt =
    o.saved && isDate(o.saved.checkedAt) ? o.saved.checkedAt : null;
  if (o.saved === null) {
    return {
      status: "unknown",
      notice: null,
      needsPerson: false,
      stale: true,
      lastChecked: null,
      text: `The public belt notice list was never checked. ${safeBeltNoticeText(o.belt)} has no confirmed notice status.`,
    };
  }

  const list = readBeltNotices(o.saved.list);
  const matches = list.notices.filter(
    (notice) =>
      notice.belt === o.belt &&
      (notice.version === null || notice.version === o.version),
  );
  matches.sort(
    (a, b) => Number(b.state === "withdrawn") - Number(a.state === "withdrawn"),
  );
  const notice = matches[0] ?? null;

  if (notice !== null) {
    const state = notice.state === "withdrawn" ? "withdrawn" : "on hold";
    const issueText = `The notice was issued on ${safeBeltNoticeText(notice.at)}.`;
    const checkedText = checkedAt
      ? `${stale ? "The saved list is out of date. " : ""}The saved list was last checked on ${safeBeltNoticeText(checkedAt)}.`
      : "The saved list is out of date; its last check date is unavailable.";
    return {
      status: "warn",
      notice,
      needsPerson: true,
      stale,
      lastChecked: checkedAt,
      text: `${safeBeltNoticeText(o.belt)} is ${state}: ${safeBeltNoticeText(notice.reason)} ${issueText} ${checkedText} You can still choose to load it.`,
    };
  }

  if (stale) {
    const checkedText = checkedAt
      ? `The list was last checked on ${safeBeltNoticeText(checkedAt)}.`
      : "The list has never been checked.";
    return {
      status: "unknown",
      notice: null,
      needsPerson: false,
      stale: true,
      lastChecked: checkedAt,
      text: `The notice status for ${safeBeltNoticeText(o.belt)} is unknown because the saved list is out of date. ${checkedText}`,
    };
  }

  return {
    status: "clear",
    notice: null,
    needsPerson: false,
    stale: false,
    lastChecked: checkedAt,
    text: `No withdrawn or on-hold notice for ${safeBeltNoticeText(o.belt)} appears in the current saved list.`,
  };
}
