import {
  checkBeltNotice,
  readBeltNotices,
  safeBeltNoticeText,
  type BeltNotice,
  type BeltNoticeList,
  type NoticeCheck,
} from "../../core/src/belt-notices.ts";
import {
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type ConcurrentNoticeScope = "belt-wide" | "exact-version";

export type ConcurrentNoticeEntry = {
  readonly notice: BeltNotice;
  readonly scope: ConcurrentNoticeScope;
  readonly primary: boolean;
};

export type WithdrawalConcurrentReasonsInput = {
  readonly belt: string;
  readonly version: string;
  readonly saved: {
    readonly list: BeltNoticeList;
    readonly checkedAt: string;
  } | null;
  readonly now: Date;
  readonly maxAgeMs: number;
};

export type WithdrawalConcurrentReasonsResult = {
  readonly belt: string;
  readonly version: string;
  readonly noticeCheck: NoticeCheck;
  readonly matchingNotices: readonly ConcurrentNoticeEntry[];
  readonly otherNotices: readonly ConcurrentNoticeEntry[];
  readonly section: ViewElement | null;
  readonly view: PickerView;
};

function sameNotice(a: BeltNotice, b: BeltNotice): boolean {
  return (
    a.belt === b.belt &&
    a.version === b.version &&
    a.state === b.state &&
    a.reason === b.reason &&
    a.at === b.at
  );
}

function noticeStateLabel(state: BeltNotice["state"]): string {
  return state === "withdrawn" ? "withdrawn" : "on hold";
}

function scopeLabel(entry: ConcurrentNoticeEntry): string {
  return entry.scope === "belt-wide"
    ? "Belt-wide (all versions)"
    : `Exact version (${safeBeltNoticeText(entry.notice.version ?? "")})`;
}

function buildConcurrentNoticesSection(
  entries: readonly ConcurrentNoticeEntry[],
  noticeCheck: NoticeCheck,
): ViewElement | null {
  if (entries.length <= 1) return null;

  const introParts = [
    "This read-only list shows every matching belt-wide and exact-version notice.",
    "It does not change notice priority, accept a warning, or load the belt.",
  ];
  if (noticeCheck.stale) {
    introParts.push(
      noticeCheck.lastChecked === null
        ? "The saved list is out of date; its last check date is unavailable."
        : `The saved list is out of date (last checked on ${safeBeltNoticeText(noticeCheck.lastChecked)}).`,
    );
  }

  const items = entries.map((entry): ViewElement => {
    const label = entry.primary ? "Primary notice" : "Additional notice";
    const state = noticeStateLabel(entry.notice.state);
    const issued = safeBeltNoticeText(entry.notice.at);
    const reason = safeBeltNoticeText(entry.notice.reason);
    return el(
      "li",
      {},
      el("strong", {}, `${label}: `),
      `${scopeLabel(entry)} — ${state} — ${issued} — ${reason}`,
    );
  });

  return el(
    "section",
    { "aria-label": "All applicable belt notices" },
    el("h3", {}, "All applicable notices"),
    el("p", {}, introParts.join(" ")),
    el("ul", {}, ...items),
  );
}

/**
 * Show every matching belt-wide and exact-version notice for one belt version
 * while keeping `checkBeltNotice` as the authority for the primary warning,
 * staleness, last check date, and whether a person must review it.
 */
export function reviewWithdrawalConcurrentReasons(
  input: WithdrawalConcurrentReasonsInput,
): WithdrawalConcurrentReasonsResult {
  const noticeCheck = checkBeltNotice({
    belt: input.belt,
    version: input.version,
    saved: input.saved,
    now: input.now,
    maxAgeMs: input.maxAgeMs,
  });

  const matchingRaw: BeltNotice[] = [];
  if (input.saved !== null) {
    const list = readBeltNotices(input.saved.list);
    for (const notice of list.notices) {
      if (
        notice.belt === input.belt &&
        (notice.version === null || notice.version === input.version)
      ) {
        matchingRaw.push(notice);
      }
    }
    matchingRaw.sort(
      (a, b) =>
        Number(b.state === "withdrawn") - Number(a.state === "withdrawn"),
    );
  }

  let primaryMarked = false;
  const matchingNotices = matchingRaw.map((notice): ConcurrentNoticeEntry => {
    const isPrimary =
      !primaryMarked &&
      noticeCheck.notice !== null &&
      sameNotice(notice, noticeCheck.notice);
    if (isPrimary) primaryMarked = true;
    return {
      notice,
      scope: notice.version === null ? "belt-wide" : "exact-version",
      primary: isPrimary,
    };
  });

  const otherNotices = matchingNotices.filter((entry) => !entry.primary);
  const section = buildConcurrentNoticesSection(matchingNotices, noticeCheck);

  const beltLabel = safeBeltNoticeText(input.belt);
  const versionLabel = safeBeltNoticeText(input.version);
  const checkedLine =
    noticeCheck.lastChecked === null
      ? "No saved check is available."
      : `Last checked: ${safeBeltNoticeText(noticeCheck.lastChecked)}${noticeCheck.stale ? " (saved result is out of date)" : ""}`;

  const primarySection = el(
    "section",
    { "aria-label": "Primary belt notice" },
    el("h2", {}, `Notice status for ${beltLabel} (${versionLabel})`),
    el("p", {}, safeBeltNoticeText(noticeCheck.text)),
    el("p", {}, checkedLine),
    ...(noticeCheck.needsPerson
      ? [
          el(
            "p",
            {},
            "A person must review this warning before deciding what to do.",
          ),
        ]
      : []),
  );

  const body: ViewNode[] =
    section === null ? [primarySection] : [primarySection, section];
  const announcementParts = [safeBeltNoticeText(noticeCheck.text)];
  if (otherNotices.length > 0) {
    announcementParts.push(
      otherNotices.length === 1
        ? "1 other applicable notice is listed."
        : `${otherNotices.length} other applicable notices are listed.`,
    );
  }

  return {
    belt: input.belt,
    version: input.version,
    noticeCheck,
    matchingNotices,
    otherNotices,
    section,
    view: {
      title: `Belt notices for ${beltLabel}`,
      body,
      announcement: announcementParts.join(" "),
    },
  };
}
