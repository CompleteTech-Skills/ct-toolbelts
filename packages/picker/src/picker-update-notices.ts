import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

function comparisonRepository(changesUrl: string): string {
  try {
    const url = new URL(changesUrl);
    const parts = url.pathname.split("/").filter(Boolean);
    const compareIndex = parts.indexOf("compare");
    if (
      url.protocol === "https:" &&
      url.hostname === "github.com" &&
      compareIndex === 2
    ) {
      return `${parts[0]}/${parts[1]}`;
    }
  } catch {
    // Keep a useful label for a malformed URL; rendering validates the href.
  }
  return "unknown repository";
}

function comparisonLabel(
  notice: UpdateNotice,
  identity: string,
  changesUrl: string,
): string {
  const [previous, current] = [notice.previousVersion, notice.currentVersion];
  const repository = comparisonRepository(changesUrl);
  return `Compare versions for ${notice.kind} ${identity} in ${repository} from ${previous} to ${current}`;
}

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
      el(
        "p",
        {},
        el(
          "a",
          {
            href: notice.changesUrl,
            "aria-label": comparisonLabel(notice, identity, notice.changesUrl),
          },
          "Compare versions",
        ),
      ),
    );
  }

  if (notice.kind === "tool") {
    details.push(
      notice.changedFields.length > 0
        ? el(
            "div",
            {},
            el("p", {}, "Changed fields:"),
            el(
              "ul",
              {},
              ...notice.changedFields.map((field) =>
                el("li", {}, el("code", {}, field)),
              ),
            ),
          )
        : el("p", {}, "Changed fields: Field evidence unavailable."),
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
