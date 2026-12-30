import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

function shortVersion(value: string): string {
  if (value.startsWith("sha256:")) {
    const hex = value.slice("sha256:".length);
    return hex.length > 12 ? `sha256:${hex.slice(0, 12)}` : value;
  }
  return value.length > 12 ? value.slice(0, 12) : value;
}

function versionPair(previous: string, current: string): [string, string] {
  const previousShort = shortVersion(previous);
  const currentShort = shortVersion(current);
  if (previousShort !== currentShort) {
    return [previousShort, currentShort];
  }
  return [previous, current];
}

function comparisonRepository(changesUrl: string): string | null {
  try {
    const url = new URL(changesUrl);
    const [owner, repository, action] = url.pathname.split("/").slice(1);
    if (
      url.hostname !== "github.com" ||
      !owner ||
      !repository ||
      action !== "compare"
    ) {
      return null;
    }
    return `${owner}/${repository}`;
  } catch {
    return null;
  }
}

function comparisonLabel(notice: UpdateNotice, identity: string): string {
  const [previous, current] = versionPair(
    notice.previousVersion,
    notice.currentVersion,
  );
  return `Compare versions for ${identity} from ${previous} to ${current}`;
}

function noticeRow(notice: UpdateNotice): ViewElement {
  const baseIdentity =
    notice.kind === "tool" && notice.server !== null
      ? `${notice.name} on server ${notice.server}`
      : notice.name;
  const repository =
    notice.kind === "skill" && notice.changesUrl !== null
      ? comparisonRepository(notice.changesUrl)
      : null;
  const identity =
    repository === null ? baseIdentity : `${baseIdentity} (${repository})`;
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
            "aria-label": comparisonLabel(notice, identity),
          },
          "Compare versions",
        ),
      ),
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
