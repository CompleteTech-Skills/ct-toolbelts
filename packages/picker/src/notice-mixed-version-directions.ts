/** Read-only grouping of skill update notices that compare the same revisions in reverse. */

import type { UpdateNotice } from "../../core/src/update-notice.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

export type MixedVersionDirectionEntry = {
  readonly notice: UpdateNotice;
  readonly repository: string | null;
  readonly folder: string | null;
};

export type MixedVersionDirectionItem = {
  readonly name: string;
  readonly folder: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
  readonly notice: UpdateNotice;
};

export type MixedVersionDirectionGroup = {
  readonly repository: string;
  readonly items: readonly MixedVersionDirectionItem[];
};

export type MixedVersionDirectionIndividual = {
  readonly notice: UpdateNotice;
  readonly repository: string | null;
  readonly folder: string | null;
};

export type MixedVersionDirectionResult = {
  readonly groups: readonly MixedVersionDirectionGroup[];
  readonly individual: readonly MixedVersionDirectionIndividual[];
};

type Comparison = {
  readonly repository: string;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string;
};

const comparisonPathPattern =
  /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/compare\/([0-9a-f]{40}|[0-9a-f]{64})\.\.\.([0-9a-f]{40}|[0-9a-f]{64})$/;
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function safeText(value: string): string {
  return value.replace(unsafeTextPattern, " ");
}

function entryOf(
  input: MixedVersionDirectionEntry | UpdateNotice,
): MixedVersionDirectionEntry {
  return "notice" in input
    ? input
    : { notice: input, repository: null, folder: null };
}

function comparisonOf(entry: MixedVersionDirectionEntry): Comparison | null {
  const { notice, repository, folder } = entry;
  if (
    notice.kind !== "skill" ||
    notice.changesUrl === null ||
    repository === null ||
    folder === null ||
    folder.trim().length === 0 ||
    notice.previousVersion === notice.currentVersion
  ) {
    return null;
  }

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

  const match = url.pathname.match(comparisonPathPattern);
  if (match === null) return null;
  const [, owner, repo, previousVersion, currentVersion] = match;
  const linkRepository = `github.com/${owner}/${repo}`;
  if (
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".." ||
    repository !== linkRepository ||
    previousVersion !== notice.previousVersion ||
    currentVersion !== notice.currentVersion
  ) {
    return null;
  }

  return {
    repository,
    previousVersion,
    currentVersion,
    changesUrl: notice.changesUrl,
  };
}

function pairKey(comparison: Comparison): string {
  const [first, second] =
    comparison.previousVersion < comparison.currentVersion
      ? [comparison.previousVersion, comparison.currentVersion]
      : [comparison.currentVersion, comparison.previousVersion];
  return JSON.stringify([comparison.repository, first, second]);
}

function renderItem(
  item: MixedVersionDirectionItem,
  repository: string,
): ViewElement {
  const name = safeText(item.name);
  return el(
    "li",
    {},
    el("h3", {}, `skill: ${name} (`, el("code", {}, item.folder), ")"),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, item.previousVersion),
      "; current version: ",
      el("code", {}, item.currentVersion),
      ".",
    ),
    el(
      "p",
      {},
      el(
        "a",
        {
          href: item.changesUrl,
          "aria-label": `Compare ${name} in ${item.folder} in ${repository} from ${item.previousVersion} to ${item.currentVersion}`,
        },
        "Compare versions",
      ),
    ),
  );
}

function renderIndividual(entry: MixedVersionDirectionIndividual): ViewElement {
  const { notice, repository, folder } = entry;
  const identity =
    notice.kind === "tool" && notice.server !== null
      ? `${safeText(notice.name)} on server ${safeText(notice.server)}`
      : safeText(notice.name);
  const folderLabel = folder === null ? "" : ` (${safeText(folder)})`;
  const details: ViewNode[] = [
    el("h3", {}, `${notice.kind}: ${identity}${folderLabel}`),
  ];
  if (repository !== null) {
    details.push(el("p", {}, "Repository: ", el("code", {}, repository), "."));
  }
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
  if (notice.changesUrl === null) {
    details.push(el("p", {}, "No comparison is available."));
  } else {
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

/** Groups only exact reverse skill comparisons within the supplied review. */
export function groupMixedVersionDirections(
  entries:
    readonly (MixedVersionDirectionEntry | UpdateNotice)[] | null | undefined,
): MixedVersionDirectionResult {
  if (entries === null || entries === undefined || entries.length === 0) {
    return Object.freeze({
      groups: Object.freeze([]),
      individual: Object.freeze([]),
    });
  }

  const candidates = entries.map((input) => {
    const entry = entryOf(input);
    return { entry, comparison: comparisonOf(entry) };
  });
  const byPair = new Map<string, typeof candidates>();
  for (const candidate of candidates) {
    if (candidate.comparison === null) continue;
    const key = pairKey(candidate.comparison);
    const matches = byPair.get(key) ?? [];
    matches.push(candidate);
    byPair.set(key, matches);
  }

  const paired = new Map<string, MixedVersionDirectionGroup>();
  for (const [key, matches] of byPair) {
    const directions = new Set(
      matches.map(
        ({ comparison }) =>
          `${comparison?.previousVersion}\u0000${comparison?.currentVersion}`,
      ),
    );
    if (directions.size < 2) continue;
    const first = matches[0].comparison;
    if (first === null) continue;
    const items = matches.map(({ entry, comparison }) => {
      if (comparison === null || entry.folder === null) {
        throw new TypeError("Invalid mixed direction candidate");
      }
      return Object.freeze({
        name: entry.notice.name,
        folder: entry.folder,
        previousVersion: comparison.previousVersion,
        currentVersion: comparison.currentVersion,
        changesUrl: comparison.changesUrl,
        notice: entry.notice,
      });
    });
    paired.set(
      key,
      Object.freeze({
        repository: first.repository,
        items: Object.freeze(items),
      }),
    );
  }

  const seenGroups = new Set<string>();
  const groups: MixedVersionDirectionGroup[] = [];
  const individual: MixedVersionDirectionIndividual[] = [];
  for (const { entry, comparison } of candidates) {
    const key = comparison === null ? null : pairKey(comparison);
    const group = key === null ? undefined : paired.get(key);
    if (group === undefined) {
      individual.push(Object.freeze(entry));
    } else if (key !== null && !seenGroups.has(key)) {
      seenGroups.add(key);
      groups.push(group);
    }
  }
  return Object.freeze({
    groups: Object.freeze(groups),
    individual: Object.freeze(individual),
  });
}

/** Render paired directions and preserve unpaired update notices in review order. */
export function mixedVersionDirectionsSection(
  entries:
    readonly (MixedVersionDirectionEntry | UpdateNotice)[] | null | undefined,
): ViewElement | null {
  if (entries === null || entries === undefined || entries.length === 0)
    return null;
  const grouped = groupMixedVersionDirections(entries);
  const groupByKey = new Map<string, MixedVersionDirectionGroup>();
  for (const group of grouped.groups) {
    const first = group.items[0];
    if (first !== undefined) {
      groupByKey.set(
        JSON.stringify([
          group.repository,
          ...[first.previousVersion, first.currentVersion].sort(),
        ]),
        group,
      );
    }
  }
  const rendered = new Set<string>();
  const rows: ViewNode[] = [];
  for (const input of entries) {
    const entry = entryOf(input);
    const comparison = comparisonOf(entry);
    const key = comparison === null ? null : pairKey(comparison);
    const group = key === null ? undefined : groupByKey.get(key);
    if (group === undefined || key === null) {
      rows.push(renderIndividual(entry));
      continue;
    }
    if (rendered.has(key)) continue;
    rendered.add(key);
    rows.push(
      el(
        "li",
        {},
        el("h3", {}, `Mixed direction comparison: ${group.repository}`),
        el(
          "ul",
          {},
          ...group.items.map((item) => renderItem(item, group.repository)),
        ),
      ),
    );
  }
  return el(
    "section",
    {},
    el("h2", {}, "Mixed direction skill comparisons"),
    el("ul", {}, ...rows),
  );
}
