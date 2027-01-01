import { taskText, type IndexEntry } from "./index-entry.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicTaskCategoryChange = {
  task: string;
  /** `null` means no stated category; free-text labels and `other` stay distinct. */
  category: string | null;
  beforeFiles: string[];
  afterFiles: string[];
  removedFrom: string[];
  addedTo: string[];
};

export type PublicTaskCategoryIntersections = {
  removed: PublicTaskCategoryChange[];
  added: PublicTaskCategoryChange[];
};

const ENTRY_ID_PREFIX = "belt:";

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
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

type TaskGroups = {
  byCategory: Map<string | null, Set<string>>;
};

function collect(entries: readonly IndexEntry[]): Map<string, TaskGroups> {
  const tasks = new Map<string, TaskGroups>();
  for (const entry of entries) {
    const file = fileFromEntryId(entry.id);
    for (const task of entry.tasks?.value ?? []) {
      const label = taskText(task);
      let group = tasks.get(label);
      if (group === undefined) {
        group = { byCategory: new Map() };
        tasks.set(label, group);
      }
      const category =
        entry.category?.value ?? entry.sourceCategories?.[0] ?? null;
      let files = group.byCategory.get(category);
      if (files === undefined) {
        files = new Set();
        group.byCategory.set(category, files);
      }
      files.add(file);
    }
  }
  return tasks;
}

function sortedFiles(values: Iterable<string>): string[] {
  return [...values].sort(compareCodeUnits);
}

function sortedCategories(values: Iterable<string | null>): (string | null)[] {
  return [...values].sort((left, right) => {
    if (left === null) return right === null ? 0 : -1;
    if (right === null) return 1;
    return compareCodeUnits(left, right);
  });
}

/**
 * Compare task and category coverage in two version 1 public belt lists.
 * Only tasks present in both lists are returned; category file changes are
 * reported in stable task, category, and filename order.
 */
export function comparePublicBeltListTaskCategoryIntersections(
  previousText: string,
  nextText: string,
): PublicTaskCategoryIntersections {
  if (typeof previousText !== "string") {
    throw new TypeError("previous public belt list must be a string");
  }
  if (typeof nextText !== "string") {
    throw new TypeError("next public belt list must be a string");
  }

  const before = collect(parsePublicBeltList(previousText));
  const after = collect(parsePublicBeltList(nextText));
  const tasks = [...before.keys()]
    .filter((task) => after.has(task))
    .sort(compareCodeUnits);
  const removed: PublicTaskCategoryChange[] = [];
  const added: PublicTaskCategoryChange[] = [];

  for (const task of tasks) {
    const beforeCategories = before.get(task)!.byCategory;
    const afterCategories = after.get(task)!.byCategory;
    const categories = sortedCategories(
      new Set([...beforeCategories.keys(), ...afterCategories.keys()]),
    );

    for (const category of categories) {
      const beforeSet = beforeCategories.get(category) ?? new Set<string>();
      const afterSet = afterCategories.get(category) ?? new Set<string>();
      const beforeFiles = sortedFiles(beforeSet);
      const afterFiles = sortedFiles(afterSet);
      const removedFrom = beforeFiles.filter((file) => !afterSet.has(file));
      const addedTo = afterFiles.filter((file) => !beforeSet.has(file));
      if (removedFrom.length === 0 && addedTo.length === 0) continue;

      const change: PublicTaskCategoryChange = {
        task,
        category,
        beforeFiles,
        afterFiles,
        removedFrom,
        addedTo,
      };
      if (removedFrom.length > 0) removed.push(change);
      if (addedTo.length > 0) added.push(change);
    }
  }

  return { removed, added };
}
