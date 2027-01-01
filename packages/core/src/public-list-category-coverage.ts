// Read-only comparison of category coverage across two generated version 1
// public belt lists using parsePublicBeltList. Identifies which belt files
// entered or left each explicit category (including "other") as well as a
// separate group for belts without a stated category. Free-text category labels
// remain stated for file transitions but do not enter fixed-category totals.
// Listing a belt adds no approval or endorsement, and this module never writes
// the shared index.

import { CATEGORIES, type Category, type IndexEntry } from "./index-entry.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListCategory = string | null;

export type CategoryCoverageChange = {
  category: Category;
  beforeFiles: string[];
  afterFiles: string[];
  entered: string[];
  left: string[];
  lostLastBelt: boolean;
};

export type UncategorizedCoverageChange = {
  beforeFiles: string[];
  afterFiles: string[];
  entered: string[];
  left: string[];
};

export type FileCategoryTransitionKind =
  | "moved-category"
  | "changed-label"
  | "became-missing"
  | "assigned-category"
  | "added"
  | "removed";

export type FileCategoryTransition = {
  file: string;
  kind: FileCategoryTransitionKind;
  beforeCategory: PublicListCategory;
  afterCategory: PublicListCategory;
};

export type PublicListCategoryCoverage = {
  emptied: CategoryCoverageChange[];
  added: CategoryCoverageChange[];
  changed: CategoryCoverageChange[];
  unchangedCount: number;
  uncategorized: UncategorizedCoverageChange;
  transitions: FileCategoryTransition[];
};

const ENTRY_ID_PREFIX = "belt:";
const CATEGORIES_SET: ReadonlySet<string> = new Set(CATEGORIES);

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortedStrings(values: Iterable<string>): string[] {
  return [...values].sort(compareCodeUnits);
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

function statedCategory(entry: IndexEntry): PublicListCategory {
  if (entry.category?.origin === "stated") {
    return entry.category.value;
  }
  return entry.sourceCategories?.[0] ?? null;
}

function collectByFile(
  entries: readonly IndexEntry[],
): Map<string, PublicListCategory> {
  const byFile = new Map<string, PublicListCategory>();
  for (const entry of entries) {
    const file = fileFromEntryId(entry.id);
    byFile.set(file, statedCategory(entry));
  }
  return byFile;
}

function groupByCategory(byFile: ReadonlyMap<string, PublicListCategory>): {
  explicit: Map<Category, Set<string>>;
  missing: Set<string>;
} {
  const explicit = new Map<Category, Set<string>>();
  const missing = new Set<string>();
  for (const [file, category] of byFile) {
    if (category === null) {
      missing.add(file);
      continue;
    }
    if (!isFixedCategory(category)) continue;
    let files = explicit.get(category);
    if (files === undefined) {
      files = new Set<string>();
      explicit.set(category, files);
    }
    files.add(file);
  }
  return { explicit, missing };
}

/**
 * Compare category coverage across two serialized version 1 public belt lists
 * through `parsePublicBeltList` without mutating any list or index.
 *
 * - Fixed explicit categories (including `"other"`) are tracked separately
 *   from belts without a stated category (`uncategorized`, represented as
 *   `null` in file transitions). Free-text stated labels remain available for
 *   file transitions but do not enter fixed-category totals.
 * - `emptied` lists explicit categories that had at least one belt before and
 *   now have none (`lostLastBelt: true`), even if the same tasks remain covered
 *   in another category.
 * - `transitions` compares stable file identities to distinguish moves between
 *   explicit categories (`moved-category`), changes involving a free-text
 *   label (`changed-label`), a newly missing category field (`became-missing`),
 *   a newly assigned category (`assigned-category`), added files (`added`), and
 *   removed files (`removed`).
 */
export function comparePublicBeltListCategories(
  previousText: string,
  nextText: string,
): PublicListCategoryCoverage {
  if (typeof previousText !== "string") {
    throw new TypeError("previous public belt list must be a string");
  }
  if (typeof nextText !== "string") {
    throw new TypeError("next public belt list must be a string");
  }

  const beforeByFile = collectByFile(parsePublicBeltList(previousText));
  const afterByFile = collectByFile(parsePublicBeltList(nextText));

  const beforeGroups = groupByCategory(beforeByFile);
  const afterGroups = groupByCategory(afterByFile);

  const allCategories = sortedStrings(
    new Set([...beforeGroups.explicit.keys(), ...afterGroups.explicit.keys()]),
  ) as Category[];

  const emptied: CategoryCoverageChange[] = [];
  const added: CategoryCoverageChange[] = [];
  const changed: CategoryCoverageChange[] = [];
  let unchangedCount = 0;

  for (const category of allCategories) {
    const beforeSet = beforeGroups.explicit.get(category) ?? new Set<string>();
    const afterSet = afterGroups.explicit.get(category) ?? new Set<string>();
    const beforeFiles = sortedStrings(beforeSet);
    const afterFiles = sortedStrings(afterSet);
    const entered = afterFiles.filter((file) => !beforeSet.has(file));
    const left = beforeFiles.filter((file) => !afterSet.has(file));

    if (entered.length === 0 && left.length === 0) {
      unchangedCount += 1;
      continue;
    }

    const lostLastBelt = beforeFiles.length > 0 && afterFiles.length === 0;
    const change: CategoryCoverageChange = {
      category,
      beforeFiles,
      afterFiles,
      entered,
      left,
      lostLastBelt,
    };

    if (lostLastBelt) {
      emptied.push(change);
    } else if (beforeFiles.length === 0 && afterFiles.length > 0) {
      added.push(change);
    } else {
      changed.push(change);
    }
  }

  const beforeMissingFiles = sortedStrings(beforeGroups.missing);
  const afterMissingFiles = sortedStrings(afterGroups.missing);
  const uncategorized: UncategorizedCoverageChange = {
    beforeFiles: beforeMissingFiles,
    afterFiles: afterMissingFiles,
    entered: afterMissingFiles.filter(
      (file) => !beforeGroups.missing.has(file),
    ),
    left: beforeMissingFiles.filter((file) => !afterGroups.missing.has(file)),
  };

  const allFiles = sortedStrings(
    new Set([...beforeByFile.keys(), ...afterByFile.keys()]),
  );
  const transitions: FileCategoryTransition[] = [];

  for (const file of allFiles) {
    const inBefore = beforeByFile.has(file);
    const inAfter = afterByFile.has(file);
    const beforeCategory = beforeByFile.get(file) ?? null;
    const afterCategory = afterByFile.get(file) ?? null;

    if (!inBefore && inAfter) {
      transitions.push({
        file,
        kind: "added",
        beforeCategory: null,
        afterCategory,
      });
    } else if (inBefore && !inAfter) {
      transitions.push({
        file,
        kind: "removed",
        beforeCategory,
        afterCategory: null,
      });
    } else if (beforeCategory !== afterCategory) {
      const kind: FileCategoryTransitionKind =
        beforeCategory !== null && afterCategory === null
          ? "became-missing"
          : beforeCategory === null && afterCategory !== null
            ? "assigned-category"
            : isFixedCategory(beforeCategory) && isFixedCategory(afterCategory)
              ? "moved-category"
              : "changed-label";
      transitions.push({
        file,
        kind,
        beforeCategory,
        afterCategory,
      });
    }
  }

  return {
    emptied,
    added,
    changed,
    unchangedCount,
    uncategorized,
    transitions,
  };
}

function isFixedCategory(value: string | null): value is Category {
  return value !== null && CATEGORIES_SET.has(value);
}

function formatMembershipDelta(
  entered: readonly string[],
  left: readonly string[],
): string {
  const parts: string[] = [];
  if (left.length > 0) {
    parts.push(`left ${left.join(", ")}`);
  }
  if (entered.length > 0) {
    parts.push(`entered ${entered.join(", ")}`);
  }
  return parts.join("; ");
}

function formatTransitionCategory(value: PublicListCategory): string {
  if (value === null) return "missing";
  return isFixedCategory(value) ? value : JSON.stringify(value);
}

function formatCategorySection(
  heading: string,
  changes: readonly CategoryCoverageChange[],
): string[] {
  if (changes.length === 0) return [];
  const lines = [`${heading} (${changes.length}):`];
  for (const change of changes) {
    lines.push(
      `- ${change.category}: ${formatMembershipDelta(change.entered, change.left)}`,
    );
  }
  return lines;
}

function formatTransitionLine(transition: FileCategoryTransition): string {
  switch (transition.kind) {
    case "moved-category":
      return `- ${transition.file}: moved from ${formatTransitionCategory(transition.beforeCategory)} to ${formatTransitionCategory(transition.afterCategory)}`;
    case "changed-label":
      return `- ${transition.file}: category label changed from ${formatTransitionCategory(transition.beforeCategory)} to ${formatTransitionCategory(transition.afterCategory)}`;
    case "became-missing":
      return `- ${transition.file}: category field missing (was ${formatTransitionCategory(transition.beforeCategory)})`;
    case "assigned-category":
      return `- ${transition.file}: assigned ${formatTransitionCategory(transition.afterCategory)} (was missing)`;
    case "added":
      return `- ${transition.file}: added (${transition.afterCategory === null ? "category missing" : formatTransitionCategory(transition.afterCategory)})`;
    case "removed":
      return `- ${transition.file}: removed (was ${formatTransitionCategory(transition.beforeCategory)})`;
  }
}

/**
 * Format a plain-text explanation of public belt list category coverage
 * changes.
 */
export function formatPublicListCategoryCoverage(
  coverage: PublicListCategoryCoverage,
): string {
  const sections = [
    ...formatCategorySection(
      "Categories that lost their last belt",
      coverage.emptied,
    ),
    ...formatCategorySection("Changed categories", coverage.changed),
    ...formatCategorySection("Newly populated categories", coverage.added),
  ];

  if (
    coverage.uncategorized.entered.length > 0 ||
    coverage.uncategorized.left.length > 0
  ) {
    sections.push("Without stated category:");
    sections.push(
      `- missing: ${formatMembershipDelta(coverage.uncategorized.entered, coverage.uncategorized.left)}`,
    );
  }

  if (coverage.transitions.length > 0) {
    sections.push(`File transitions (${coverage.transitions.length}):`);
    for (const transition of coverage.transitions) {
      sections.push(formatTransitionLine(transition));
    }
  }

  const footer =
    "Note: public belt list entries carry no approval or endorsement.";

  if (sections.length === 0) {
    return [
      `No category coverage changes (${coverage.unchangedCount} unchanged).`,
      footer,
    ].join("\n");
  }

  return [
    ...sections,
    `Unchanged categories: ${coverage.unchangedCount}.`,
    footer,
  ].join("\n");
}
