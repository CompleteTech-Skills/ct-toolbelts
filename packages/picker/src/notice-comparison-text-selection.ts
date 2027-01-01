/** Read-only selectable text fields for copying update comparison references. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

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

function readOnlyField(id: string, label: string, value: string): ViewElement {
  return el(
    "p",
    {},
    el("label", { for: id }, label),
    " ",
    el("input", {
      id,
      type: "text",
      value,
      readonly: true,
    }),
  );
}

function renderNoticeEntry(notice: UpdateNotice, index: number): ViewElement {
  const prefix = `notice-comparison-${index}`;
  const name = safeText(notice.name);
  const server = notice.kind === "tool" ? optionalText(notice.server) : null;
  const previousVersion = safeText(notice.previousVersion);
  const currentVersion = safeText(notice.currentVersion);
  const changesUrl = optionalText(notice.changesUrl);

  const heading =
    notice.kind === "tool" && server !== null
      ? `${notice.kind}: ${name} on server ${server}`
      : `${notice.kind}: ${name}`;

  const children: ViewNode[] = [el("h3", {}, heading)];

  if (notice.kind === "tool") {
    if (server !== null) {
      children.push(readOnlyField(`${prefix}-server`, "Server", server));
    } else {
      children.push(el("p", {}, "Server: Not provided."));
    }
  }

  const previousLabel =
    notice.kind === "tool"
      ? "Previous version (fingerprint)"
      : "Previous version";
  const currentLabel =
    notice.kind === "tool"
      ? "Current version (fingerprint)"
      : "Current version";

  children.push(
    readOnlyField(`${prefix}-previous`, previousLabel, previousVersion),
    readOnlyField(`${prefix}-current`, currentLabel, currentVersion),
  );

  if (previousVersion === currentVersion) {
    children.push(el("p", {}, "No version difference reported."));
  }

  if (notice.kind === "tool") {
    const changedFields = normalizedChangedFields(notice.changedFields);
    if (changedFields.length > 0) {
      children.push(
        readOnlyField(
          `${prefix}-changed-fields`,
          "Changed fields",
          changedFields.join(", "),
        ),
      );
    } else {
      children.push(el("p", {}, "Changed fields: None provided."));
    }
  }

  if (changesUrl !== null) {
    children.push(
      readOnlyField(`${prefix}-address`, "Comparison address", changesUrl),
    );
  } else {
    children.push(el("p", {}, "Comparison address: Not available."));
  }

  return el("li", { id: prefix }, ...children);
}

/**
 * Render labelled read-only text fields for copying complete update comparison
 * references using native keyboard selection. Never mutates inputs, invents
 * links, accesses the clipboard, performs network requests, touches storage,
 * or offers approval actions.
 */
export function noticeComparisonTextSelectionView(
  notices: readonly UpdateNotice[] | null | undefined,
): ViewElement | null {
  if (notices === null || notices === undefined || notices.length === 0) {
    return null;
  }

  return el(
    "section",
    {},
    el("h2", {}, "Copy comparison details"),
    el(
      "p",
      {},
      "Use Tab to move to a field and select its text with the keyboard.",
    ),
    el("ul", {}, ...notices.map(renderNoticeEntry)),
  );
}
