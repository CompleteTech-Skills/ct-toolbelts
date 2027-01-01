/** Add import-document identity and member counts around an existing review view. */

import type { ImportPreviewResult } from "./import-review-screen.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

function documentHeader(preview: ImportPreviewResult): ViewNode {
  const skills = preview.rows.filter((row) => row.kind === "skill").length;
  const serverEntries = new Set(
    preview.belt.items.flatMap((item) =>
      item.kind === "tool" ? [item.server] : [],
    ),
  ).size;
  const tools = preview.rows.filter((row) => row.kind === "tool").length;

  return el(
    "section",
    { "aria-label": "Import document" },
    el("h2", {}, "Import document"),
    el(
      "dl",
      {},
      el("dt", {}, "Belt"),
      el("dd", {}, preview.belt.name),
      el("dt", {}, "Document version"),
      el("dd", {}, preview.belt.version),
      el("dt", {}, "Document format version"),
      el("dd", {}, String(preview.belt.format_version)),
      el("dt", {}, "Skills"),
      el("dd", {}, String(skills)),
      el("dt", {}, "Server entries"),
      el("dd", {}, String(serverEntries)),
      el("dt", {}, "Tools"),
      el("dd", {}, String(tools)),
    ),
  );
}

/**
 * Compose document-level metadata around a successful import review while
 * preserving its item list, bound actions, title, and announcement.
 */
export function importDocumentHeaderView(
  preview: ImportPreviewResult,
  review: PickerView,
): PickerView {
  return {
    title: review.title,
    body: [documentHeader(preview), ...review.body],
    announcement: review.announcement,
  };
}
