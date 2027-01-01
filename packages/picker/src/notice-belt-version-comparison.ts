import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

type SkillComparison = {
  readonly repository: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
};

function comparisonDetails(notice: UpdateNotice): SkillComparison | null {
  if (notice.changesUrl === null) return null;
  let url: URL;
  try {
    url = new URL(notice.changesUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com") return null;
  const match = url.pathname.match(
    /^\/([^/]+\/[^/]+)\/compare\/([0-9a-f]{40}|[0-9a-f]{64})\.\.\.([0-9a-f]{40}|[0-9a-f]{64})$/,
  );
  if (match === null) return null;
  return {
    repository: `github.com/${match[1]}`,
    previousVersion: match[2],
    currentVersion: match[3],
  };
}

function individualNotice(notice: UpdateNotice): ViewNode {
  const identity =
    notice.kind === "tool" && notice.server !== null
      ? `${notice.name} on server ${notice.server}`
      : notice.name;
  const detail =
    notice.changesUrl === null
      ? notice.text
      : notice.text.replace(` Changes: ${notice.changesUrl}`, "");
  return el(
    "li",
    {},
    el("h3", {}, `${notice.kind}: ${identity}`),
    el("p", {}, detail),
    ...(notice.changesUrl === null
      ? []
      : [
          el("p", {}, el("a", { href: notice.changesUrl }, "Compare versions")),
        ]),
  );
}

function comparisonGroup(
  notices: readonly UpdateNotice[],
  details: SkillComparison,
  changesUrl: string,
): ViewNode {
  return el(
    "li",
    {},
    el("h3", {}, "Skill updates share one comparison"),
    el("p", {}, "Repository: ", details.repository),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, details.previousVersion),
      "; Current version: ",
      el("code", {}, details.currentVersion),
      ".",
    ),
    el(
      "p",
      {},
      el("a", { href: changesUrl }, "Compare versions for these skills"),
    ),
    el("ul", {}, ...notices.map((notice) => el("li", {}, notice.name))),
  );
}

/** Group repeated reviewed skill notices by their existing comparison URL. */
export function noticeBeltVersionComparisonSummary(
  notices: readonly UpdateNotice[] | null | undefined,
): ViewElement | null {
  if (notices === undefined || notices === null || notices.length === 0) {
    return null;
  }

  const linkedSkills = new Map<string, UpdateNotice[]>();
  for (const notice of notices) {
    if (notice.kind !== "skill" || notice.changesUrl === null) continue;
    if (comparisonDetails(notice) === null) continue;
    const group = linkedSkills.get(notice.changesUrl) ?? [];
    group.push(notice);
    linkedSkills.set(notice.changesUrl, group);
  }

  const rendered = new Set<string>();
  const rows: ViewNode[] = [];
  for (const notice of notices) {
    if (notice.kind !== "skill" || notice.changesUrl === null) {
      rows.push(individualNotice(notice));
      continue;
    }
    const group = linkedSkills.get(notice.changesUrl);
    if (group === undefined) {
      rows.push(individualNotice(notice));
      continue;
    }
    if (rendered.has(notice.changesUrl)) continue;
    const details = comparisonDetails(notice);
    if (details === null) {
      rows.push(individualNotice(notice));
      continue;
    }
    rendered.add(notice.changesUrl);
    rows.push(comparisonGroup(group, details, notice.changesUrl));
  }

  return el(
    "section",
    {},
    el("h2", {}, "Belt update comparisons"),
    el("ul", {}, ...rows),
  );
}
