import { safeBeltNoticeText } from "../../core/src/belt-notices.ts";
import type {
  ConcurrentNoticeEntry,
  WithdrawalConcurrentReasonsResult,
} from "./withdrawal-concurrent-reasons.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type WithdrawalNoticeReasonOrderStabilityInput = {
  readonly previous: WithdrawalConcurrentReasonsResult;
  readonly current: WithdrawalConcurrentReasonsResult;
};

function noticeKey(entry: ConcurrentNoticeEntry): string {
  return JSON.stringify([
    entry.scope,
    entry.notice.state,
    entry.notice.reason,
    entry.notice.at,
  ]);
}

function primaryKey(result: WithdrawalConcurrentReasonsResult): string | null {
  const primary = result.matchingNotices.find((entry) => entry.primary);
  return primary === undefined ? null : noticeKey(primary);
}

function describe(entry: ConcurrentNoticeEntry): string {
  const scope =
    entry.scope === "belt-wide"
      ? "Belt-wide (all versions)"
      : `Exact version (${safeBeltNoticeText(entry.notice.version ?? "")})`;
  const state = entry.notice.state === "withdrawn" ? "withdrawn" : "on hold";
  return `${scope} — ${state} — ${safeBeltNoticeText(entry.notice.at)} — ${safeBeltNoticeText(entry.notice.reason)}`;
}

function checkSummary(result: WithdrawalConcurrentReasonsResult): string {
  const check = result.noticeCheck;
  if (check.lastChecked === null)
    return "check date unavailable; status is stale";
  return `${safeBeltNoticeText(check.lastChecked)}${check.stale ? " (saved result is out of date)" : ""}`;
}

function consumeCounts(
  entries: readonly ConcurrentNoticeEntry[],
): Map<string, { entry: ConcurrentNoticeEntry; count: number }> {
  const counts = new Map<
    string,
    { entry: ConcurrentNoticeEntry; count: number }
  >();
  for (const entry of entries) {
    const key = noticeKey(entry);
    const existing = counts.get(key);
    if (existing === undefined) counts.set(key, { entry, count: 1 });
    else existing.count += 1;
  }
  return counts;
}

function difference(
  source: readonly ConcurrentNoticeEntry[],
  other: readonly ConcurrentNoticeEntry[],
): ConcurrentNoticeEntry[] {
  const remaining = consumeCounts(other);
  const unmatched: ConcurrentNoticeEntry[] = [];
  for (const entry of source) {
    const found = remaining.get(noticeKey(entry));
    if (found === undefined || found.count === 0) unmatched.push(entry);
    else found.count -= 1;
  }
  return unmatched;
}

function details(
  label: string,
  entries: readonly ConcurrentNoticeEntry[],
): ViewNode {
  return el(
    "li",
    {},
    `${label} (${entries.length} ${entries.length === 1 ? "notice" : "notices"})`,
    el("ul", {}, ...entries.map((entry) => el("li", {}, describe(entry)))),
  );
}

/** Compare concurrent reasons as a multiset while keeping core-selected priority authoritative. */
export function withdrawalNoticeReasonOrderStability(
  input: WithdrawalNoticeReasonOrderStabilityInput,
): ViewElement {
  const { previous, current } = input;
  const sameSelection =
    previous.belt === current.belt && previous.version === current.version;
  const removed = sameSelection
    ? difference(previous.matchingNotices, current.matchingNotices)
    : [];
  const added = sameSelection
    ? difference(current.matchingNotices, previous.matchingNotices)
    : [];
  const replacedCount = Math.min(removed.length, added.length);
  const priorPrimary = primaryKey(previous);
  const nextPrimary = primaryKey(current);
  const contentUnchanged =
    sameSelection && removed.length === 0 && added.length === 0;
  const primaryMoved = contentUnchanged && priorPrimary !== nextPrimary;
  const highlightedChanged =
    sameSelection && !contentUnchanged && priorPrimary !== nextPrimary;

  let summary: string;
  if (!sameSelection) {
    summary =
      "A different belt or version is selected; these notice reasons were not compared.";
  } else if (contentUnchanged && primaryMoved) {
    summary =
      "All matching reasons remain present; only the highlighted reason moved. Core notice priority is unchanged.";
  } else if (contentUnchanged) {
    summary = "No reason content changed. Core notice priority is unchanged.";
  } else if (replacedCount > 0) {
    summary = `The matching notice set changed: ${replacedCount} ${replacedCount === 1 ? "reason was" : "reasons were"} replaced${removed.length > replacedCount ? `, ${removed.length - replacedCount} removed` : ""}${added.length > replacedCount ? `, ${added.length - replacedCount} added` : ""}. Core notice priority remains authoritative.`;
  } else if (removed.length > 0) {
    summary = `${removed.length} ${removed.length === 1 ? "reason was" : "reasons were"} removed. Core notice priority remains authoritative.`;
  } else {
    summary = `${added.length} ${added.length === 1 ? "reason was" : "reasons were"} added. Core notice priority remains authoritative.`;
  }

  const rows: ViewNode[] = [
    el("p", {}, summary),
    el(
      "p",
      {},
      `Previous matching notices: ${previous.matchingNotices.length}; current matching notices: ${current.matchingNotices.length}.`,
    ),
    ...(highlightedChanged
      ? [el("p", {}, "The highlighted reason also changed.")]
      : []),
    ...(primaryMoved || highlightedChanged
      ? [
          el(
            "p",
            {},
            `Previous highlighted reason: ${previous.noticeCheck.notice === null ? "none" : safeBeltNoticeText(previous.noticeCheck.notice.reason)}. Current highlighted reason: ${current.noticeCheck.notice === null ? "none" : safeBeltNoticeText(current.noticeCheck.notice.reason)}.`,
          ),
        ]
      : []),
    el("p", {}, `Previous check: ${checkSummary(previous)}.`),
    el("p", {}, `Current check: ${checkSummary(current)}.`),
  ];
  if (removed.length > 0 || added.length > 0) {
    rows.push(
      el(
        "ul",
        {},
        ...(removed.length > 0 ? [details("Removed", removed)] : []),
        ...(added.length > 0 ? [details("Added", added)] : []),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Concurrent notice reason comparison" },
    el("h2", {}, "Notice reason comparison"),
    ...rows,
  );
}
