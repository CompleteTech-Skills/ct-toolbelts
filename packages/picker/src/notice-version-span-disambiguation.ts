/** Read-only text comparison for commit identifiers in existing update notices. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type NoticeVersionSpanEntry = {
  readonly notice: UpdateNotice;
  readonly folder?: string | null;
};

type ChangedSpan = {
  readonly start: number;
  readonly end: number;
  readonly previous: string;
  readonly current: string;
};

const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function changedSpans(
  previous: string,
  current: string,
): readonly ChangedSpan[] {
  const spans: ChangedSpan[] = [];
  let index = 0;
  while (index < Math.max(previous.length, current.length)) {
    if (previous[index] === current[index]) {
      index += 1;
      continue;
    }
    const start = index;
    while (
      index + 1 < Math.max(previous.length, current.length) &&
      previous[index + 1] !== current[index + 1]
    ) {
      index += 1;
    }
    spans.push({
      start: start + 1,
      end: index + 1,
      previous: previous.slice(start, index + 1),
      current: current.slice(start, index + 1),
    });
    index += 1;
  }
  return spans;
}

function spanText(span: ChangedSpan): string {
  const position =
    span.start === span.end
      ? `position ${span.start}`
      : `positions ${span.start}–${span.end}`;
  return `${position}: ${span.previous || "(none)"} → ${span.current || "(none)"}`;
}

function noticeRow({ notice, folder }: NoticeVersionSpanEntry): ViewElement {
  const item = safeText(notice.name);
  const folderText =
    typeof folder === "string" && folder.trim().length > 0
      ? ` (${safeText(folder.trim())})`
      : "";
  const identity =
    notice.kind === "tool" && notice.server !== null
      ? `${item} on server ${safeText(notice.server)}`
      : item;
  const children: ViewNode[] = [
    el("h3", {}, `${notice.kind}: ${identity}${folderText}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, notice.previousVersion),
      "; current version: ",
      el("code", {}, notice.currentVersion),
      ".",
    ),
  ];
  if (notice.changesUrl !== null) {
    children.push(
      el("p", {}, el("a", { href: notice.changesUrl }, "Compare versions")),
    );
  }

  if (notice.kind === "tool") {
    children.push(
      el(
        "p",
        {},
        notice.changedFields.length > 0
          ? `Changed fields: ${notice.changedFields.join(", ")}.`
          : "No comparison is available.",
      ),
    );
  }

  if (
    notice.kind === "skill" &&
    commitPattern.test(notice.previousVersion) &&
    commitPattern.test(notice.currentVersion)
  ) {
    const spans = changedSpans(notice.previousVersion, notice.currentVersion);
    children.push(
      el(
        "p",
        {},
        "Changed identifier characters: ",
        spans.length === 0
          ? "none; the identifiers are identical."
          : spans.map(spanText).join("; "),
      ),
    );
  }
  return el("li", {}, ...children);
}

/** Render full existing notice details and readable changed commit positions. */
export function noticeVersionSpanDisambiguationSection(
  entries: readonly NoticeVersionSpanEntry[] | null | undefined,
): ViewElement | null {
  if (entries === undefined || entries === null || entries.length === 0) {
    return null;
  }
  return el(
    "section",
    {},
    el("h2", {}, "Commit identifier differences"),
    el("ul", {}, ...entries.map(noticeRow)),
  );
}
