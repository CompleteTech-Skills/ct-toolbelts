// Read-only maintainer helper that compares parsed `found_on` discovery sites
// between two validated version 1 public belt lists. Skills are matched by
// (belt name, repository, path) — never by display name. Discovery attribution
// in `found_on` is strictly distinct from the repository owner and grants no
// approval, trust, rank, or endorsement.

import type { BeltList } from "./belt-list.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type DiscoverySiteSkillRecord = {
  beltName: string;
  file: string;
  repo: string;
  repoOwner: string;
  path: string;
  displayName: string;
  commit: string;
  foundOn: string[];
  foundOnPresent: boolean;
};

export type DiscoverySiteChangeKind =
  | "skill-added"
  | "skill-removed"
  | "attribution-cleared"
  | "attribution-changed"
  | "order-changed";

export type DiscoverySiteChange = {
  beltName: string;
  repo: string;
  repoOwner: string;
  path: string;
  kind: DiscoverySiteChangeKind;
  previousFile?: string;
  nextFile?: string;
  previousDisplayName?: string;
  nextDisplayName?: string;
  previousCommit?: string;
  nextCommit?: string;
  pinChanged: boolean;
  previousFoundOn: string[];
  nextFoundOn: string[];
  previousFoundOnPresent: boolean;
  nextFoundOnPresent: boolean;
  addedSites: string[];
  removedSites: string[];
  orderChanged: boolean;
};

export type PublicListDiscoverySiteChangeReport = {
  addedSkills: DiscoverySiteChange[];
  removedSkills: DiscoverySiteChange[];
  clearedAttribution: DiscoverySiteChange[];
  changedAttribution: DiscoverySiteChange[];
  reorderedOnly: DiscoverySiteChange[];
  unchangedCount: number;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort(compareCodeUnits);
}

function compareChanges(
  a: DiscoverySiteChange,
  b: DiscoverySiteChange,
): number {
  return (
    compareCodeUnits(a.beltName, b.beltName) ||
    compareCodeUnits(a.repo, b.repo) ||
    compareCodeUnits(a.path, b.path)
  );
}

function readValidatedSnapshot(text: string, label: string): BeltList {
  if (typeof text !== "string") {
    throw new TypeError(`${label} public belt list must be a string`);
  }
  // Delegate full envelope and belt schema validation to the existing reader.
  parsePublicBeltList(text);
  return JSON.parse(text) as BeltList;
}

function extractRepoOwner(repo: string): string {
  const parts = repo.split("/");
  if (
    parts.length !== 3 ||
    parts[0] !== "github.com" ||
    parts[1]!.length === 0
  ) {
    throw new TypeError(`Unexpected skill repository identifier: ${repo}`);
  }
  return parts[1]!;
}

function collectSkillRecords(
  list: BeltList,
  label: string,
): Map<string, DiscoverySiteSkillRecord> {
  const bySkill = new Map<string, DiscoverySiteSkillRecord>();

  for (const entry of list.belts) {
    const beltName = entry.belt.name;
    for (const item of entry.belt.items) {
      if (item.kind !== "skill") continue;
      const key = JSON.stringify([beltName, item.repo, item.path]);
      if (bySkill.has(key)) {
        throw new TypeError(
          `Duplicate skill identity in ${label} public belt list: belt="${beltName}", repo="${item.repo}", path="${item.path}"`,
        );
      }
      const foundOnPresent = item.found_on !== undefined;
      const foundOn = item.found_on !== undefined ? [...item.found_on] : [];
      bySkill.set(key, {
        beltName,
        file: entry.file,
        repo: item.repo,
        repoOwner: extractRepoOwner(item.repo),
        path: item.path,
        displayName: item.name,
        commit: item.commit,
        foundOn,
        foundOnPresent,
      });
    }
  }

  return bySkill;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function buildChange(
  previous: DiscoverySiteSkillRecord | undefined,
  next: DiscoverySiteSkillRecord | undefined,
): DiscoverySiteChange | undefined {
  if (previous === undefined && next === undefined) return undefined;

  if (previous === undefined && next !== undefined) {
    return {
      beltName: next.beltName,
      repo: next.repo,
      repoOwner: next.repoOwner,
      path: next.path,
      kind: "skill-added",
      nextFile: next.file,
      nextDisplayName: next.displayName,
      nextCommit: next.commit,
      pinChanged: false,
      previousFoundOn: [],
      nextFoundOn: [...next.foundOn],
      previousFoundOnPresent: false,
      nextFoundOnPresent: next.foundOnPresent,
      addedSites: sortedStrings(next.foundOn),
      removedSites: [],
      orderChanged: false,
    };
  }

  if (previous !== undefined && next === undefined) {
    return {
      beltName: previous.beltName,
      repo: previous.repo,
      repoOwner: previous.repoOwner,
      path: previous.path,
      kind: "skill-removed",
      previousFile: previous.file,
      previousDisplayName: previous.displayName,
      previousCommit: previous.commit,
      pinChanged: false,
      previousFoundOn: [...previous.foundOn],
      nextFoundOn: [],
      previousFoundOnPresent: previous.foundOnPresent,
      nextFoundOnPresent: false,
      addedSites: [],
      removedSites: sortedStrings(previous.foundOn),
      orderChanged: false,
    };
  }

  const prev = previous!;
  const curr = next!;
  const prevSet = new Set(prev.foundOn);
  const currSet = new Set(curr.foundOn);
  const addedSites = sortedStrings(
    curr.foundOn.filter((site) => !prevSet.has(site)),
  );
  const removedSites = sortedStrings(
    prev.foundOn.filter((site) => !currSet.has(site)),
  );
  const orderChanged =
    addedSites.length === 0 &&
    removedSites.length === 0 &&
    !arraysEqual(prev.foundOn, curr.foundOn);

  if (addedSites.length === 0 && removedSites.length === 0 && !orderChanged) {
    return undefined;
  }

  let kind: DiscoverySiteChangeKind;
  if (orderChanged) {
    kind = "order-changed";
  } else if (prev.foundOn.length > 0 && curr.foundOn.length === 0) {
    kind = "attribution-cleared";
  } else {
    kind = "attribution-changed";
  }

  return {
    beltName: curr.beltName,
    repo: curr.repo,
    repoOwner: curr.repoOwner,
    path: curr.path,
    kind,
    previousFile: prev.file,
    nextFile: curr.file,
    previousDisplayName: prev.displayName,
    nextDisplayName: curr.displayName,
    previousCommit: prev.commit,
    nextCommit: curr.commit,
    pinChanged: prev.commit !== curr.commit,
    previousFoundOn: [...prev.foundOn],
    nextFoundOn: [...curr.foundOn],
    previousFoundOnPresent: prev.foundOnPresent,
    nextFoundOnPresent: curr.foundOnPresent,
    addedSites,
    removedSites,
    orderChanged,
  };
}

/**
 * Compare parsed `found_on` discovery site attribution per skill between two
 * serialized version 1 public belt lists.
 *
 * Skills are keyed by `(beltName, repo, path)`. An entirely removed skill is
 * reported in `removedSkills`, separate from a surviving skill that lost all
 * discovery sites (`clearedAttribution`). Discovery source sites come strictly
 * from `found_on` and are never conflated with `repoOwner`.
 */
export function comparePublicListDiscoverySiteChanges(
  previousText: string,
  nextText: string,
): PublicListDiscoverySiteChangeReport {
  const previousList = readValidatedSnapshot(previousText, "previous");
  const nextList = readValidatedSnapshot(nextText, "next");

  const beforeMap = collectSkillRecords(previousList, "previous");
  const afterMap = collectSkillRecords(nextList, "next");
  const allKeys = sortedStrings(
    new Set([...beforeMap.keys(), ...afterMap.keys()]),
  );

  const addedSkills: DiscoverySiteChange[] = [];
  const removedSkills: DiscoverySiteChange[] = [];
  const clearedAttribution: DiscoverySiteChange[] = [];
  const changedAttribution: DiscoverySiteChange[] = [];
  const reorderedOnly: DiscoverySiteChange[] = [];
  let unchangedCount = 0;

  for (const key of allKeys) {
    const change = buildChange(beforeMap.get(key), afterMap.get(key));
    if (change === undefined) {
      unchangedCount += 1;
      continue;
    }
    switch (change.kind) {
      case "skill-added":
        addedSkills.push(change);
        break;
      case "skill-removed":
        removedSkills.push(change);
        break;
      case "attribution-cleared":
        clearedAttribution.push(change);
        break;
      case "attribution-changed":
        changedAttribution.push(change);
        break;
      case "order-changed":
        reorderedOnly.push(change);
        break;
    }
  }

  addedSkills.sort(compareChanges);
  removedSkills.sort(compareChanges);
  clearedAttribution.sort(compareChanges);
  changedAttribution.sort(compareChanges);
  reorderedOnly.sort(compareChanges);

  return {
    addedSkills,
    removedSkills,
    clearedAttribution,
    changedAttribution,
    reorderedOnly,
    unchangedCount,
  };
}

function formatSiteList(sites: readonly string[]): string {
  return sites.length === 0 ? "none" : sites.join(", ");
}

function formatPinNote(change: DiscoverySiteChange): string {
  if (change.kind === "skill-added") {
    return `commit ${change.nextCommit}`;
  }
  if (change.kind === "skill-removed") {
    return `commit ${change.previousCommit}`;
  }
  return change.pinChanged
    ? `pin changed ${change.previousCommit} -> ${change.nextCommit}`
    : `pin unchanged ${change.nextCommit}`;
}

function formatSection(
  heading: string,
  changes: readonly DiscoverySiteChange[],
): string[] {
  if (changes.length === 0) return [];
  const lines = [`${heading} (${changes.length}):`];
  for (const change of changes) {
    const identity = `${change.beltName}: ${change.repo} (${change.path}, repo owner: ${change.repoOwner})`;
    const detail: string[] = [formatPinNote(change)];
    if (change.kind === "order-changed") {
      detail.push(
        `found_on order changed [${formatSiteList(change.previousFoundOn)}] -> [${formatSiteList(change.nextFoundOn)}]`,
      );
    } else {
      if (change.addedSites.length > 0) {
        detail.push(`found_on added: ${formatSiteList(change.addedSites)}`);
      }
      if (change.removedSites.length > 0) {
        detail.push(`found_on removed: ${formatSiteList(change.removedSites)}`);
      }
      if (
        change.addedSites.length === 0 &&
        change.removedSites.length === 0 &&
        change.kind === "skill-added"
      ) {
        detail.push("found_on: none");
      }
      if (
        change.addedSites.length === 0 &&
        change.removedSites.length === 0 &&
        change.kind === "skill-removed"
      ) {
        detail.push("found_on: none");
      }
    }
    lines.push(`- ${identity}; ${detail.join("; ")}`);
  }
  return lines;
}

/**
 * Format a plain-text report of discovery attribution changes between two
 * public belt lists.
 */
export function formatPublicListDiscoverySiteChanges(
  report: PublicListDiscoverySiteChangeReport,
): string {
  const sections = [
    ...formatSection("Added skills", report.addedSkills),
    ...formatSection("Removed skills", report.removedSkills),
    ...formatSection(
      "Surviving skills losing all found_on attribution",
      report.clearedAttribution,
    ),
    ...formatSection("Changed found_on attribution", report.changedAttribution),
    ...formatSection("Reordered found_on sites only", report.reorderedOnly),
  ];

  const footer =
    "Note: found_on source sites are distinct from repository owner and carry no approval or endorsement.";

  if (sections.length === 0) {
    return [
      `No discovery site changes (${report.unchangedCount} unchanged).`,
      footer,
    ].join("\n");
  }

  return [
    ...sections,
    `Unchanged skills: ${report.unchangedCount}.`,
    footer,
  ].join("\n");
}
