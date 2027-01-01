// Compares two successfully built version 1 public belt lists using their
// existing search entry conversion and explains how task search coverage
// changed. Listing a belt adds no approval or endorsement.

import { taskText, type IndexEntry } from "./index-entry.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type TaskCoverageChange = {
  task: string;
  beforeFiles: string[];
  afterFiles: string[];
  removedFrom: string[];
  addedTo: string[];
};

export type PublicListTaskImpact = {
  lost: TaskCoverageChange[];
  gained: TaskCoverageChange[];
  reduced: TaskCoverageChange[];
  expanded: TaskCoverageChange[];
  shifted: TaskCoverageChange[];
  unchangedCount: number;
};

const ENTRY_ID_PREFIX = "belt:";

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function fileFromEntryId(id: string): string {
  if (!id.startsWith(ENTRY_ID_PREFIX)) {
    throw new TypeError(`Unexpected public belt entry id: ${id}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(id.slice(ENTRY_ID_PREFIX.length));
  } catch {
    throw new TypeError(`Unexpected public belt entry id: ${id}`);
  }
  if (
    !Array.isArray(parsed) ||
    parsed.length !== 2 ||
    parsed[0] !== "public-list" ||
    typeof parsed[1] !== "string" ||
    parsed[1].length === 0
  ) {
    throw new TypeError(`Unexpected public belt entry id: ${id}`);
  }
  return parsed[1];
}

function collectTaskFiles(
  entries: readonly IndexEntry[],
): Map<string, Set<string>> {
  const byTask = new Map<string, Set<string>>();
  for (const entry of entries) {
    const file = fileFromEntryId(entry.id);
    const tasks = entry.tasks?.value ?? [];
    for (const task of tasks) {
      const label = taskText(task);
      let files = byTask.get(label);
      if (files === undefined) {
        files = new Set<string>();
        byTask.set(label, files);
      }
      files.add(file);
    }
  }
  return byTask;
}

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort(compareCodeUnits);
}

/**
 * Compare two serialized version 1 public belt lists through
 * `parsePublicBeltList` and classify every advertised task change.
 *
 * - `lost`: previously advertised by at least one belt, now advertised by none.
 * - `gained`: newly advertised by at least one belt.
 * - `reduced`: still advertised by at least one belt, but by fewer files.
 * - `expanded`: still advertised by at least one belt, and by more files.
 * - `shifted`: same number of advertising files, but different filenames
 *   (for example, a rename or a task moving between belts).
 */
export function comparePublicBeltListTasks(
  previousText: string,
  nextText: string,
): PublicListTaskImpact {
  if (typeof previousText !== "string") {
    throw new TypeError("previous public belt list must be a string");
  }
  if (typeof nextText !== "string") {
    throw new TypeError("next public belt list must be a string");
  }

  const beforeMap = collectTaskFiles(parsePublicBeltList(previousText));
  const afterMap = collectTaskFiles(parsePublicBeltList(nextText));

  const allTasks = sortedStrings(
    new Set([...beforeMap.keys(), ...afterMap.keys()]),
  );

  const lost: TaskCoverageChange[] = [];
  const gained: TaskCoverageChange[] = [];
  const reduced: TaskCoverageChange[] = [];
  const expanded: TaskCoverageChange[] = [];
  const shifted: TaskCoverageChange[] = [];
  let unchangedCount = 0;

  for (const task of allTasks) {
    const beforeSet = beforeMap.get(task) ?? new Set<string>();
    const afterSet = afterMap.get(task) ?? new Set<string>();
    const beforeFiles = sortedStrings(beforeSet);
    const afterFiles = sortedStrings(afterSet);
    const removedFrom = beforeFiles.filter((file) => !afterSet.has(file));
    const addedTo = afterFiles.filter((file) => !beforeSet.has(file));

    if (removedFrom.length === 0 && addedTo.length === 0) {
      unchangedCount += 1;
      continue;
    }

    const change: TaskCoverageChange = {
      task,
      beforeFiles,
      afterFiles,
      removedFrom,
      addedTo,
    };

    if (beforeFiles.length > 0 && afterFiles.length === 0) {
      lost.push(change);
    } else if (beforeFiles.length === 0 && afterFiles.length > 0) {
      gained.push(change);
    } else if (afterFiles.length < beforeFiles.length) {
      reduced.push(change);
    } else if (afterFiles.length > beforeFiles.length) {
      expanded.push(change);
    } else {
      shifted.push(change);
    }
  }

  return {
    lost,
    gained,
    reduced,
    expanded,
    shifted,
    unchangedCount,
  };
}

function formatSection(
  heading: string,
  changes: readonly TaskCoverageChange[],
): string[] {
  if (changes.length === 0) return [];
  const lines = [`${heading} (${changes.length}):`];
  for (const change of changes) {
    const parts: string[] = [];
    if (change.removedFrom.length > 0) {
      parts.push(`removed from ${change.removedFrom.join(", ")}`);
    }
    if (change.addedTo.length > 0) {
      parts.push(`added to ${change.addedTo.join(", ")}`);
    }
    lines.push(`- ${change.task}: ${parts.join("; ")}`);
  }
  return lines;
}

/**
 * Format a plain-text explanation of public belt list task search impact.
 */
export function formatPublicListTaskImpact(
  impact: PublicListTaskImpact,
): string {
  const sections = [
    ...formatSection("Lost tasks", impact.lost),
    ...formatSection("Reduced coverage", impact.reduced),
    ...formatSection("Moved between belts", impact.shifted),
    ...formatSection("Expanded coverage", impact.expanded),
    ...formatSection("Newly advertised tasks", impact.gained),
  ];

  const footer =
    "Note: public belt list entries carry no approval or endorsement.";

  if (sections.length === 0) {
    return [
      `No task coverage changes (${impact.unchangedCount} unchanged).`,
      footer,
    ].join("\n");
  }

  return [
    ...sections,
    `Unchanged tasks: ${impact.unchangedCount}.`,
    footer,
  ].join("\n");
}
