// Read-only reviewer helper that compares two validated version 1 public belt
// list snapshots and reports skill folders whose belts point at different
// commits. Splits are informational only: this module never chooses a preferred
// pin, fetches files, or changes public list validation.

import type { BeltList } from "./belt-list.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type FolderPinReference = {
  file: string;
  commit: string;
};

export type FolderVersionSplitGroup = {
  repo: string;
  path: string;
  beforeCommits: string[];
  afterCommits: string[];
  before: FolderPinReference[];
  after: FolderPinReference[];
};

export type PublicListFolderVersionSplitReport = {
  newlySplit: FolderVersionSplitGroup[];
  stillSplit: FolderVersionSplitGroup[];
  reunited: FolderVersionSplitGroup[];
};

type FolderBucket = {
  repo: string;
  path: string;
  refs: Map<string, FolderPinReference>;
  commits: Set<string>;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort(compareCodeUnits);
}

function sortedRefs(refs: Iterable<FolderPinReference>): FolderPinReference[] {
  return [...refs].sort(
    (a, b) =>
      compareCodeUnits(a.file, b.file) || compareCodeUnits(a.commit, b.commit),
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

function collectFolderPins(list: BeltList): Map<string, FolderBucket> {
  const byFolder = new Map<string, FolderBucket>();

  for (const entry of list.belts) {
    for (const item of entry.belt.items) {
      if (item.kind !== "skill") continue;
      // Validated public belts store canonical lowercase github.com/owner/repo
      // and exact case-sensitive relative folder paths (`.` for repository root).
      const key = JSON.stringify([item.repo, item.path]);
      let bucket = byFolder.get(key);
      if (bucket === undefined) {
        bucket = {
          repo: item.repo,
          path: item.path,
          refs: new Map<string, FolderPinReference>(),
          commits: new Set<string>(),
        };
        byFolder.set(key, bucket);
      }
      const refKey = JSON.stringify([entry.file, item.commit]);
      if (!bucket.refs.has(refKey)) {
        bucket.refs.set(refKey, { file: entry.file, commit: item.commit });
      }
      bucket.commits.add(item.commit);
    }
  }

  return byFolder;
}

function compareGroups(
  a: FolderVersionSplitGroup,
  b: FolderVersionSplitGroup,
): number {
  return compareCodeUnits(a.repo, b.repo) || compareCodeUnits(a.path, b.path);
}

/**
 * Compare two validated version 1 public belt list snapshots and report skill
 * folders (keyed by canonical repository and exact folder path) that are
 * newly split, still split, or reunited across the two snapshots.
 */
export function comparePublicListFolderVersionSplits(
  previousText: string,
  nextText: string,
): PublicListFolderVersionSplitReport {
  const previousList = readValidatedSnapshot(previousText, "previous");
  const nextList = readValidatedSnapshot(nextText, "next");

  const beforeMap = collectFolderPins(previousList);
  const afterMap = collectFolderPins(nextList);
  const allKeys = sortedStrings(
    new Set([...beforeMap.keys(), ...afterMap.keys()]),
  );

  const newlySplit: FolderVersionSplitGroup[] = [];
  const stillSplit: FolderVersionSplitGroup[] = [];
  const reunited: FolderVersionSplitGroup[] = [];

  for (const key of allKeys) {
    const beforeBucket = beforeMap.get(key);
    const afterBucket = afterMap.get(key);
    const beforeCommits = beforeBucket
      ? sortedStrings(beforeBucket.commits)
      : [];
    const afterCommits = afterBucket ? sortedStrings(afterBucket.commits) : [];

    const wasSplit = beforeCommits.length > 1;
    const isSplit = afterCommits.length > 1;
    if (!wasSplit && !isSplit) continue;

    const identity = beforeBucket ?? afterBucket!;
    const group: FolderVersionSplitGroup = {
      repo: identity.repo,
      path: identity.path,
      beforeCommits,
      afterCommits,
      before: beforeBucket ? sortedRefs(beforeBucket.refs.values()) : [],
      after: afterBucket ? sortedRefs(afterBucket.refs.values()) : [],
    };

    if (!wasSplit && isSplit) {
      newlySplit.push(group);
    } else if (wasSplit && isSplit) {
      stillSplit.push(group);
    } else {
      reunited.push(group);
    }
  }

  newlySplit.sort(compareGroups);
  stillSplit.sort(compareGroups);
  reunited.sort(compareGroups);

  return { newlySplit, stillSplit, reunited };
}

function formatRefs(refs: readonly FolderPinReference[]): string {
  if (refs.length === 0) return "none";
  return refs.map((ref) => `${ref.file}@${ref.commit}`).join(", ");
}

function formatSection(
  heading: string,
  groups: readonly FolderVersionSplitGroup[],
): string[] {
  if (groups.length === 0) return [];
  const lines = [`${heading} (${groups.length}):`];
  for (const group of groups) {
    lines.push(
      `- ${group.repo} (${group.path}): before [${formatRefs(group.before)}]; after [${formatRefs(group.after)}]`,
    );
  }
  return lines;
}

/**
 * Format a plain-text, informational summary of folder version splits.
 */
export function formatPublicListFolderVersionSplits(
  report: PublicListFolderVersionSplitReport,
): string {
  const sections = [
    ...formatSection("Newly split", report.newlySplit),
    ...formatSection("Still split", report.stillSplit),
    ...formatSection("Reunited", report.reunited),
  ];

  const footer =
    "Note: folder version splits are informational only; no preferred commit is chosen.";

  if (sections.length === 0) {
    return ["No folder version splits detected.", footer].join("\n");
  }

  return [...sections, footer].join("\n");
}
