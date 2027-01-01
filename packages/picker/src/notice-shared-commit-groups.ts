/** Optional read-only picker section that groups skill notices sharing an exact comparison link. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type SharedCommitNoticeEntry = {
  readonly notice: UpdateNotice;
  readonly folder?: string | null;
};

export type SharedCommitNoticeInput = UpdateNotice | SharedCommitNoticeEntry;

export type GroupedSkillItem = {
  readonly name: string;
  readonly folder: string | null;
  readonly notice: UpdateNotice;
};

export type SharedCommitGroup = {
  readonly repository: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
  readonly items: readonly GroupedSkillItem[];
};

export type IndividualNoticeItem = {
  readonly folder: string | null;
  readonly notice: UpdateNotice;
};

export type SharedCommitGroupingResult = {
  readonly groups: readonly SharedCommitGroup[];
  readonly individual: readonly IndividualNoticeItem[];
};

type SkillComparison = {
  readonly repository: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
};

const comparePathPattern =
  /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/compare\/([0-9a-f]{40}|[0-9a-f]{64})\.\.\.([0-9a-f]{40}|[0-9a-f]{64})$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function normalizeFolder(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return safeText(trimmed);
}

function normalizeInput(input: SharedCommitNoticeInput): {
  readonly notice: UpdateNotice;
  readonly folder: string | null;
} {
  if ("notice" in input) {
    return {
      notice: input.notice,
      folder: normalizeFolder(input.folder),
    };
  }
  return {
    notice: input,
    folder: null,
  };
}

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

function comparisonDetails(notice: UpdateNotice): SkillComparison | null {
  if (notice.kind !== "skill" || notice.changesUrl === null) return null;
  if (notice.previousVersion === notice.currentVersion) return null;

  let url: URL;
  try {
    url = new URL(notice.changesUrl);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "github.com" ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return null;
  }

  const match = url.pathname.match(comparePathPattern);
  if (match === null) return null;

  const [, owner, repo, previousVersion, currentVersion] = match;
  if (owner === "." || owner === ".." || repo === "." || repo === "..") {
    return null;
  }
  if (
    previousVersion !== notice.previousVersion ||
    currentVersion !== notice.currentVersion
  ) {
    return null;
  }

  return {
    repository: `github.com/${owner}/${repo}`,
    previousVersion,
    currentVersion,
    changesUrl: notice.changesUrl,
  };
}

function groupKey(details: SkillComparison): string {
  return JSON.stringify([
    details.repository,
    details.previousVersion,
    details.currentVersion,
    details.changesUrl,
  ]);
}

function skillMemberLabel(item: GroupedSkillItem): string {
  const name = safeText(item.name);
  return item.folder === null ? name : `${name} (${item.folder})`;
}

function groupAccessibleLabel(
  group: SharedCommitGroup,
  expandVersions = false,
): string {
  const [previous, current] = expandVersions
    ? [group.previousVersion, group.currentVersion]
    : versionPair(group.previousVersion, group.currentVersion);
  if (group.items.length === 1) {
    const member = skillMemberLabel(group.items[0]);
    return `Compare versions for ${member} in ${group.repository} from ${previous} to ${current}`;
  }
  return `Compare versions for ${group.repository} from ${previous} to ${current} (${group.items.length} skills)`;
}

function individualAccessibleLabel(
  notice: UpdateNotice,
  folder: string | null,
): string {
  const name = safeText(notice.name);
  const server = notice.server === null ? null : safeText(notice.server);
  const base =
    notice.kind === "tool" && server !== null
      ? `${name} on server ${server}`
      : name;
  const identity = folder === null ? base : `${base} (${folder})`;
  const [previous, current] = versionPair(
    notice.previousVersion,
    notice.currentVersion,
  );
  return `Compare versions for ${identity} from ${previous} to ${current}`;
}

function renderGroupRow(
  group: SharedCommitGroup,
  expandVersions = false,
): ViewElement {
  const count = group.items.length;
  const heading =
    count === 1
      ? `skill: ${skillMemberLabel(group.items[0])}`
      : `Shared skill comparison (${count}): ${group.repository}`;
  const linkText = groupAccessibleLabel(group, expandVersions);

  return el(
    "li",
    {},
    el("h3", {}, heading),
    el("p", {}, "Repository: ", el("code", {}, group.repository), "."),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, group.previousVersion),
      "; current version: ",
      el("code", {}, group.currentVersion),
      ".",
    ),
    el(
      "p",
      {},
      el(
        "a",
        {
          href: group.changesUrl,
          "aria-label": linkText,
        },
        linkText,
      ),
    ),
    el(
      "ul",
      {},
      ...group.items.map((item) => {
        const name = safeText(item.name);
        if (item.folder === null) {
          return el("li", {}, name);
        }
        return el("li", {}, `${name} (`, el("code", {}, item.folder), ")");
      }),
    ),
  );
}

function renderIndividualRow(item: IndividualNoticeItem): ViewElement {
  const { notice, folder } = item;
  const name = safeText(notice.name);
  const server = notice.server === null ? null : safeText(notice.server);
  const identity =
    notice.kind === "tool" && server !== null
      ? `${name} on server ${server}`
      : name;
  const heading =
    folder === null
      ? `${notice.kind}: ${identity}`
      : `${notice.kind}: ${identity} (${folder})`;

  const details: ViewNode[] = [el("h3", {}, heading)];
  if (folder !== null) {
    details.push(el("p", {}, "Folder: ", el("code", {}, folder), "."));
  }
  details.push(
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, notice.previousVersion),
      "; current version: ",
      el("code", {}, notice.currentVersion),
      ".",
    ),
  );

  if (notice.changesUrl !== null) {
    details.push(
      el(
        "p",
        {},
        el(
          "a",
          {
            href: notice.changesUrl,
            "aria-label": individualAccessibleLabel(notice, folder),
          },
          "Compare versions",
        ),
      ),
    );
  } else {
    details.push(el("p", {}, "No comparison is available."));
  }

  if (notice.kind === "tool" && notice.changedFields.length > 0) {
    details.push(
      el(
        "p",
        {},
        "Changed fields: ",
        notice.changedFields.map((field) => safeText(field)).join(", "),
        ".",
      ),
    );
  }

  return el("li", {}, ...details);
}

/**
 * Partition existing update notices into shared skill comparison groups and
 * ungrouped individual entries. Only skill notices with an identical GitHub
 * repository, matching old-to-new commit range, and identical existing link are
 * grouped. Never modifies inputs or constructs new URLs.
 */
export function groupSharedCommitNotices(
  entries: readonly SharedCommitNoticeInput[] | null | undefined,
): SharedCommitGroupingResult {
  if (entries === undefined || entries === null || entries.length === 0) {
    return Object.freeze({
      groups: Object.freeze([]),
      individual: Object.freeze([]),
    });
  }

  const groupsByKey = new Map<
    string,
    {
      readonly details: SkillComparison;
      readonly items: GroupedSkillItem[];
    }
  >();
  const individual: IndividualNoticeItem[] = [];

  for (const entry of entries) {
    const { notice, folder } = normalizeInput(entry);
    const details = comparisonDetails(notice);
    if (details === null) {
      individual.push(Object.freeze({ folder, notice }));
      continue;
    }

    const key = groupKey(details);
    const existing = groupsByKey.get(key);
    const item: GroupedSkillItem = Object.freeze({
      name: notice.name,
      folder,
      notice,
    });
    if (existing !== undefined) {
      existing.items.push(item);
    } else {
      groupsByKey.set(key, { details, items: [item] });
    }
  }

  const groups = [...groupsByKey.values()].map(({ details, items }) =>
    Object.freeze({
      repository: details.repository,
      previousVersion: details.previousVersion,
      currentVersion: details.currentVersion,
      changesUrl: details.changesUrl,
      items: Object.freeze(items),
    }),
  );

  return Object.freeze({
    groups: Object.freeze(groups),
    individual: Object.freeze(individual),
  });
}

/**
 * Render an optional picker section grouping repeated skill comparisons over
 * existing version notices. Preserves full versions, existing links, reversed
 * ranges, different repositories, tools, and unavailable links distinctly.
 */
export function sharedCommitGroupsSection(
  entries: readonly SharedCommitNoticeInput[] | null | undefined,
): ViewElement | null {
  if (entries === undefined || entries === null || entries.length === 0) {
    return null;
  }

  const grouped = groupSharedCommitNotices(entries);
  const groupByKey = new Map<string, SharedCommitGroup>();
  for (const group of grouped.groups) {
    groupByKey.set(groupKey(group), group);
  }

  const renderedGroups = new Set<string>();
  const labelCounts = new Map<string, number>();
  for (const group of grouped.groups) {
    const label = groupAccessibleLabel(group);
    labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1);
  }
  const rows: ViewNode[] = [];

  for (const entry of entries) {
    const { notice, folder } = normalizeInput(entry);
    const details = comparisonDetails(notice);
    if (details === null) {
      rows.push(renderIndividualRow({ folder, notice }));
      continue;
    }

    const key = groupKey(details);
    if (renderedGroups.has(key)) continue;
    const group = groupByKey.get(key);
    if (group === undefined) {
      rows.push(renderIndividualRow({ folder, notice }));
      continue;
    }
    renderedGroups.add(key);
    rows.push(
      renderGroupRow(
        group,
        (labelCounts.get(groupAccessibleLabel(group)) ?? 0) > 1,
      ),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, "Shared skill comparisons"),
    el("ul", {}, ...rows),
  );
}
