import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

function noticeRow(notice: UpdateNotice): ViewElement {
  const identity =
    notice.kind === "tool" && notice.server !== null
      ? `${notice.name} on server ${notice.server}`
      : notice.name;
  const details: ViewNode[] = [
    el("h3", {}, `${notice.kind}: ${identity}`),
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
    details.push(
      el("p", {}, el("a", { href: notice.changesUrl }, "Compare versions")),
    );
  }

  if (notice.kind === "tool" && notice.changedFields.length > 0) {
    details.push(
      el("p", {}, "Changed fields: ", notice.changedFields.join(", "), "."),
    );
  }

  return el("li", {}, ...details);
}

/** Render update notices already present in a picker view as informational rows. */
export function updateNoticesSection(
  notices: readonly UpdateNotice[] | null | undefined,
): ViewElement | null {
  if (notices === undefined || notices === null || notices.length === 0) {
    return null;
  }

  return el(
    "section",
    {},
    el("h2", {}, "Updates covered by your approval"),
    el("ul", {}, ...notices.map(noticeRow)),
  );
}
