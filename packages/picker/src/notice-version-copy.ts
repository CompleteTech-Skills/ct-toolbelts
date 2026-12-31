/** Plain-text detail view for copying update comparisons into a local review note. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import type { SharedCommitGroupingResult } from "./notice-shared-commit-groups.ts";
import { el, type ViewElement } from "./picker-view.ts";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function optionalText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const cleaned = safeText(value).trim();
  return cleaned.length > 0 ? cleaned : null;
}

function normalizedChangedFields(
  fields: readonly string[] | null | undefined,
): string[] {
  if (!Array.isArray(fields)) return [];
  const result: string[] = [];
  for (const field of fields) {
    if (typeof field !== "string") continue;
    const cleaned = safeText(field).trim();
    if (cleaned.length > 0) result.push(cleaned);
  }
  return result;
}

/**
 * Format a single UpdateNotice as plain text suitable for a local review note.
 * Preserves full previous and current identifiers verbatim even when short
 * prefixes match, never mutates inputs, opens links, accesses the clipboard,
 * or makes network or approval calls.
 */
export function formatNoticeVersionCopy(notice: UpdateNotice): string {
  const name = safeText(notice.name);
  const previousVersion = safeText(notice.previousVersion);
  const currentVersion = safeText(notice.currentVersion);
  const changesUrl = optionalText(notice.changesUrl);

  const lines: string[] = [`Item: ${name} (${notice.kind})`];

  if (notice.kind === "tool") {
    const server = optionalText(notice.server);
    lines.push(`Server: ${server ?? "Not provided."}`);
  }

  lines.push(`Previous version: ${previousVersion}`);
  lines.push(`Current version: ${currentVersion}`);

  if (previousVersion === currentVersion) {
    lines.push("Comparison status: No version difference reported.");
  }

  if (notice.kind === "tool") {
    const changedFields = normalizedChangedFields(notice.changedFields);
    if (changedFields.length > 0) {
      lines.push(`Changed fields: ${changedFields.join(", ")}`);
    } else {
      lines.push("Changed fields: None provided (no comparison available).");
    }
  }

  if (changesUrl !== null) {
    lines.push(`Comparison link: ${changesUrl}`);
  } else {
    lines.push("Comparison link: Not available.");
  }

  return lines.join("\n");
}

/**
 * Format one or more UpdateNotice entries as numbered plain-text blocks so
 * each version pair stays together when display names repeat or transitions
 * are reversed. Returns an empty string when there are no notices.
 */
export function formatNoticeVersionCopyList(
  notices: readonly UpdateNotice[] | null | undefined,
): string {
  if (notices === undefined || notices === null || notices.length === 0) {
    return "";
  }

  const total = notices.length;
  return notices
    .map(
      (notice, index) =>
        `Comparison ${index + 1} of ${total}\n${formatNoticeVersionCopy(notice)}`,
    )
    .join("\n\n");
}

/**
 * Format every occurrence in a shared-commit grouping as a numbered plain-text
 * comparison note. Folder attribution stays beside the notice it describes;
 * missing skill folders are explicitly marked unattributed.
 */
export function formatGroupedNoticeVersionCopyList(
  grouped: SharedCommitGroupingResult | null | undefined,
): string {
  if (grouped === undefined || grouped === null) return "";

  const entries = [
    ...grouped.groups.flatMap((group) =>
      group.items.map((item) => ({
        notice: item.notice,
        folder: item.folder,
      })),
    ),
    ...grouped.individual,
  ];
  if (entries.length === 0) return "";

  const total = entries.length;
  return entries
    .map(({ notice, folder }, index) => {
      const attribution =
        notice.kind === "tool"
          ? "Folder: Not applicable (tool comparison)."
          : folder === null
            ? "Folder: Unattributed (unknown folder)."
            : `Folder: ${safeText(folder)}`;
      return `Comparison ${index + 1} of ${total}\n${attribution}\n${formatNoticeVersionCopy(notice)}`;
    })
    .join("\n\n");
}

/**
 * Render an informational read-only picker section containing the plain-text
 * update comparison details inside a preformatted block. Contains no links,
 * forms, clipboard hooks, or approval controls.
 */
export function noticeVersionCopyView(
  notices: readonly UpdateNotice[] | null | undefined,
): ViewElement | null {
  const text = formatNoticeVersionCopyList(notices);
  if (text.length === 0) {
    return null;
  }

  return el(
    "section",
    {},
    el("h2", {}, "Update comparison note"),
    el("p", {}, "Plain-text details for copying into a local review note."),
    el("pre", {}, text),
  );
}
