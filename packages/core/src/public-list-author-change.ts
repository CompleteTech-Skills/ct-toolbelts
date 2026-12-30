// Compares two valid version 1 public belt lists through parsePublicBeltList
// and reports search-coverage impact for contributors rebuilding a list.
// Listing a belt adds no approval, trust, rank, or endorsement.

import { taskText, type IndexEntry } from "./index-entry.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type TermChange = {
  term: string;
  beforeFiles: string[];
  afterFiles: string[];
  removedFrom: string[];
  addedTo: string[];
};

export type TermChangeSummary = {
  gained: TermChange[];
  lost: TermChange[];
  moved: TermChange[];
  reduced: TermChange[];
  expanded: TermChange[];
  unchangedCount: number;
};

export type PublicListAuthorChange = {
  tasks: TermChangeSummary;
  categories: TermChangeSummary;
};

const ENTRY_ID_PREFIX = "belt:";
const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;

type TermFiles = {
  term: string;
  files: Set<string>;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort(compareCodeUnits);
}

function stemPluralS(word: string): string {
  if (word.length > 2 && word.endsWith("s") && !word.endsWith("ss")) {
    return word.slice(0, -1);
  }
  return word;
}

function termKey(term: string): string {
  const words = term.normalize("NFKC").toLowerCase().match(WORD_RE) ?? [];
  return words.map(stemPluralS).join(" ");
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

function addFile(
  map: Map<string, TermFiles>,
  term: string,
  file: string,
): void {
  const key = termKey(term);
  let value = map.get(key);
  if (value === undefined) {
    value = { term, files: new Set<string>() };
    map.set(key, value);
  }
  value.files.add(file);
}

function collectTermFiles(entries: readonly IndexEntry[]): {
  tasks: Map<string, TermFiles>;
  categories: Map<string, TermFiles>;
} {
  const tasks = new Map<string, TermFiles>();
  const categories = new Map<string, TermFiles>();

  for (const entry of entries) {
    const file = fileFromEntryId(entry.id);
    if (entry.tasks !== undefined) {
      for (const task of entry.tasks.value) {
        addFile(tasks, taskText(task), file);
      }
    }
    if (entry.category !== undefined) {
      addFile(categories, entry.category.value, file);
    }
  }

  return { tasks, categories };
}

function summarizeTermChanges(
  beforeMap: Map<string, TermFiles>,
  afterMap: Map<string, TermFiles>,
): TermChangeSummary {
  const allTerms = sortedStrings(
    new Set([...beforeMap.keys(), ...afterMap.keys()]),
  );

  const gained: TermChange[] = [];
  const lost: TermChange[] = [];
  const moved: TermChange[] = [];
  const reduced: TermChange[] = [];
  const expanded: TermChange[] = [];
  let unchangedCount = 0;

  for (const key of allTerms) {
    const beforeValue = beforeMap.get(key);
    const afterValue = afterMap.get(key);
    const term = beforeValue?.term ?? afterValue?.term ?? key;
    const beforeSet = beforeValue?.files ?? new Set<string>();
    const afterSet = afterValue?.files ?? new Set<string>();
    const beforeFiles = sortedStrings(beforeSet);
    const afterFiles = sortedStrings(afterSet);
    const removedFrom = beforeFiles.filter((file) => !afterSet.has(file));
    const addedTo = afterFiles.filter((file) => !beforeSet.has(file));

    if (removedFrom.length === 0 && addedTo.length === 0) {
      unchangedCount += 1;
      continue;
    }

    const change: TermChange = {
      term,
      beforeFiles,
      afterFiles,
      removedFrom,
      addedTo,
    };

    if (beforeFiles.length === 0 && afterFiles.length > 0) {
      gained.push(change);
    } else if (beforeFiles.length > 0 && afterFiles.length === 0) {
      lost.push(change);
    } else if (removedFrom.length > 0 && addedTo.length > 0) {
      moved.push(change);
    } else if (removedFrom.length > 0) {
      reduced.push(change);
    } else {
      expanded.push(change);
    }
  }

  return {
    gained,
    lost,
    moved,
    reduced,
    expanded,
    unchangedCount,
  };
}

/**
 * Compare two serialized version 1 public belt lists via `parsePublicBeltList`
 * and report which searchable tasks and categories gained their first belt,
 * lost their last belt, moved between belts, or changed coverage.
 *
 * Term spelling is preserved verbatim from the parsed `IndexEntry` values.
 * Invalid inputs throw via `parsePublicBeltList` without partial results.
 */
export function comparePublicListAuthorChange(
  previousText: string,
  nextText: string,
): PublicListAuthorChange {
  if (typeof previousText !== "string") {
    throw new TypeError("previous public belt list must be a string");
  }
  if (typeof nextText !== "string") {
    throw new TypeError("next public belt list must be a string");
  }

  const before = collectTermFiles(parsePublicBeltList(previousText));
  const after = collectTermFiles(parsePublicBeltList(nextText));

  return {
    tasks: summarizeTermChanges(before.tasks, after.tasks),
    categories: summarizeTermChanges(before.categories, after.categories),
  };
}

function formatGroup(
  heading: string,
  changes: readonly TermChange[],
): string[] {
  if (changes.length === 0) return [];
  const lines = [`  ${heading} (${changes.length}):`];
  for (const change of changes) {
    const parts: string[] = [];
    if (change.removedFrom.length > 0) {
      parts.push(`removed from ${change.removedFrom.join(", ")}`);
    }
    if (change.addedTo.length > 0) {
      parts.push(`added to ${change.addedTo.join(", ")}`);
    }
    lines.push(`  - ${change.term}: ${parts.join("; ")}`);
  }
  return lines;
}

function formatSummary(label: string, summary: TermChangeSummary): string[] {
  const sections = [
    ...formatGroup("Lost last belt", summary.lost),
    ...formatGroup("Moved between belts", summary.moved),
    ...formatGroup("Reduced coverage", summary.reduced),
    ...formatGroup("Expanded coverage", summary.expanded),
    ...formatGroup("Gained first belt", summary.gained),
  ];

  if (sections.length === 0) {
    return [
      `${label}: no coverage changes (${summary.unchangedCount} unchanged).`,
    ];
  }

  return [`${label}:`, ...sections, `  Unchanged: ${summary.unchangedCount}.`];
}

/**
 * Format a plain-text search impact report for a public belt list rebuild.
 */
export function formatPublicListAuthorChange(
  change: PublicListAuthorChange,
): string {
  return [
    ...formatSummary("Tasks", change.tasks),
    ...formatSummary("Categories", change.categories),
    "Note: public belt list entries carry no approval or endorsement.",
  ].join("\n");
}
