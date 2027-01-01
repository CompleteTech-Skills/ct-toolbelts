// Explains stale public belt lists when task metadata changes without a belt
// version change. Compares committed JSON against a fresh buildBeltList result,
// pairing entries by the existing public list identity. Listing a belt adds no
// approval, trust, or rank.

import {
  isListCurrent,
  type BeltList,
  type BeltListEntry,
  type BeltListResult,
} from "./belt-list.ts";

export type TaskOrderPair = {
  first: string;
  second: string;
};

export type PublicListEntrySnapshot = {
  id: string;
  file: string;
  name: string;
  version: string;
  tasks: string[];
  category: string | undefined;
};

export type BeltTaskDrift = {
  id: string;
  file: string;
  name: string;
  version: string;
  beforeVersion: string;
  afterVersion: string;
  versionChanged: boolean;
  beforeTasks: string[];
  afterTasks: string[];
  addedTasks: string[];
  removedTasks: string[];
  survivingBefore: string[];
  survivingAfter: string[];
  relativeOrderChanged: boolean;
  reorderedPairs: TaskOrderPair[];
  categoryChanged: boolean;
  beforeCategory: string | undefined;
  afterCategory: string | undefined;
};

export type PublicListTaskOrderDrift =
  | {
      current: true;
      kind: "current";
      addedEntries: [];
      removedEntries: [];
      taskChanges: [];
      unchangedEntryCount: number;
      nonTaskDifference: false;
    }
  | {
      current: false;
      kind: "unreadable";
      source: "committed" | "built";
      message: string;
      addedEntries: [];
      removedEntries: [];
      taskChanges: [];
      unchangedEntryCount: 0;
      nonTaskDifference: true;
    }
  | {
      current: false;
      kind: "drift" | "non-task-difference";
      addedEntries: PublicListEntrySnapshot[];
      removedEntries: PublicListEntrySnapshot[];
      taskChanges: BeltTaskDrift[];
      unchangedEntryCount: number;
      nonTaskDifference: boolean;
    };

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value).sort(compareCodeUnits);
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

/**
 * Matches the public entry identifier constructed by `parsePublicBeltList`.
 */
export function publicListEntryId(file: string): string {
  return `belt:${JSON.stringify(["public-list", file])}`;
}

function parseCommittedList(
  text: string,
): { ok: true; list: BeltList } | { ok: false; message: string } {
  if (typeof text !== "string") {
    return { ok: false, message: "Committed public list must be a string." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: "Committed public list is not valid JSON." };
  }
  if (!isRecord(parsed) || parsed.list_version !== 1) {
    return {
      ok: false,
      message: "Committed public list must have list_version 1.",
    };
  }
  if (!Array.isArray(parsed.belts)) {
    return {
      ok: false,
      message: "Committed public list belts field must be an array.",
    };
  }

  const seenLower = new Set<string>();
  for (let i = 0; i < parsed.belts.length; i++) {
    const entry = parsed.belts[i];
    if (
      !isRecord(entry) ||
      typeof entry.file !== "string" ||
      entry.file.length === 0 ||
      !isRecord(entry.belt) ||
      typeof entry.belt.name !== "string" ||
      typeof entry.belt.version !== "string"
    ) {
      return {
        ok: false,
        message: `Committed public list entry at index ${i} is malformed.`,
      };
    }
    if (
      entry.belt.tasks !== undefined &&
      (!Array.isArray(entry.belt.tasks) ||
        !entry.belt.tasks.every((task) => typeof task === "string"))
    ) {
      return {
        ok: false,
        message: `Committed public list entry "${entry.file}" has invalid tasks.`,
      };
    }
    if (
      entry.belt.category !== undefined &&
      typeof entry.belt.category !== "string"
    ) {
      return {
        ok: false,
        message: `Committed public list entry "${entry.file}" has invalid category.`,
      };
    }
    const lower = entry.file.toLowerCase();
    if (seenLower.has(lower)) {
      return {
        ok: false,
        message: `Committed public list contains duplicate entry "${entry.file}".`,
      };
    }
    seenLower.add(lower);
  }

  return { ok: true, list: parsed as unknown as BeltList };
}

function snapshot(entry: BeltListEntry): PublicListEntrySnapshot {
  return {
    id: publicListEntryId(entry.file),
    file: entry.file,
    name: entry.belt.name,
    version: entry.belt.version,
    tasks: [...(entry.belt.tasks ?? [])],
    category: entry.belt.category,
  };
}

function countStrings(values: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
}

function compareTasks(
  beforeTasks: readonly string[],
  afterTasks: readonly string[],
): {
  addedTasks: string[];
  removedTasks: string[];
  survivingBefore: string[];
  survivingAfter: string[];
  relativeOrderChanged: boolean;
  reorderedPairs: TaskOrderPair[];
} {
  const beforeAvailable = countStrings(beforeTasks);
  const afterAvailable = countStrings(afterTasks);

  const addedTasks: string[] = [];
  const survivingAfter: string[] = [];
  const afterMatchedCounts = new Map<string, number>();
  for (const task of afterTasks) {
    const remaining = beforeAvailable.get(task) ?? 0;
    if (remaining > 0) {
      beforeAvailable.set(task, remaining - 1);
      survivingAfter.push(task);
      afterMatchedCounts.set(task, (afterMatchedCounts.get(task) ?? 0) + 1);
    } else {
      addedTasks.push(task);
    }
  }

  const removedTasks: string[] = [];
  const survivingBefore: string[] = [];
  for (const task of beforeTasks) {
    const remaining = afterAvailable.get(task) ?? 0;
    if (remaining > 0) {
      afterAvailable.set(task, remaining - 1);
      survivingBefore.push(task);
    } else {
      removedTasks.push(task);
    }
  }

  // Assign an occurrence key per surviving value so duplicates stay unambiguous.
  const beforeSeen = new Map<string, number>();
  const beforeInstances = survivingBefore.map((task) => {
    const occurrence = beforeSeen.get(task) ?? 0;
    beforeSeen.set(task, occurrence + 1);
    return { task, key: `${occurrence}:${task}` };
  });

  const afterSeen = new Map<string, number>();
  const afterPositions = new Map<string, number>();
  survivingAfter.forEach((task, index) => {
    const occurrence = afterSeen.get(task) ?? 0;
    afterSeen.set(task, occurrence + 1);
    afterPositions.set(`${occurrence}:${task}`, index);
  });

  const reorderedPairs: TaskOrderPair[] = [];
  for (let i = 0; i < beforeInstances.length; i++) {
    const left = beforeInstances[i]!;
    const leftAfter = afterPositions.get(left.key)!;
    for (let j = i + 1; j < beforeInstances.length; j++) {
      const right = beforeInstances[j]!;
      const rightAfter = afterPositions.get(right.key)!;
      if (leftAfter > rightAfter) {
        reorderedPairs.push({ first: left.task, second: right.task });
      }
    }
  }

  return {
    addedTasks,
    removedTasks,
    survivingBefore,
    survivingAfter,
    relativeOrderChanged: reorderedPairs.length > 0,
    reorderedPairs,
  };
}

function sameBeltOutsideTaskAndCategory(
  before: BeltListEntry,
  after: BeltListEntry,
): boolean {
  const { tasks: _bt, category: _bc, ...beforeRest } = before.belt;
  const { tasks: _at, category: _ac, ...afterRest } = after.belt;
  return canonical(beforeRest) === canonical(afterRest);
}

/**
 * Compare a committed public belt list against a fresh `buildBeltList` result.
 *
 * Uses `isListCurrent` as the authoritative freshness verdict. When stale,
 * pairs entries by their public identity (`file` / `publicListEntryId`),
 * separates added/removed whole entries from task drift within paired belts,
 * and avoids attributing formatting or unrelated byte differences to tasks.
 */
export function explainPublicListTaskOrderDrift(
  committedText: string,
  built: BeltListResult,
): PublicListTaskOrderDrift {
  if (!built.ok) {
    return {
      current: false,
      kind: "unreadable",
      source: "built",
      message: "Fresh buildBeltList result did not succeed.",
      addedEntries: [],
      removedEntries: [],
      taskChanges: [],
      unchangedEntryCount: 0,
      nonTaskDifference: true,
    };
  }

  if (
    typeof committedText === "string" &&
    isListCurrent(committedText, built.text)
  ) {
    return {
      current: true,
      kind: "current",
      addedEntries: [],
      removedEntries: [],
      taskChanges: [],
      unchangedEntryCount: built.list.belts.length,
      nonTaskDifference: false,
    };
  }

  const parsed = parseCommittedList(committedText);
  if (!parsed.ok) {
    return {
      current: false,
      kind: "unreadable",
      source: "committed",
      message: parsed.message,
      addedEntries: [],
      removedEntries: [],
      taskChanges: [],
      unchangedEntryCount: 0,
      nonTaskDifference: true,
    };
  }

  const committedByFile = new Map(
    parsed.list.belts.map((entry) => [entry.file, entry]),
  );
  const builtByFile = new Map(
    built.list.belts.map((entry) => [entry.file, entry]),
  );

  const allFiles = [
    ...new Set([...committedByFile.keys(), ...builtByFile.keys()]),
  ].sort(compareCodeUnits);

  const addedEntries: PublicListEntrySnapshot[] = [];
  const removedEntries: PublicListEntrySnapshot[] = [];
  const taskChanges: BeltTaskDrift[] = [];
  let unchangedEntryCount = 0;
  let nonTaskDifference = false;

  for (const file of allFiles) {
    const before = committedByFile.get(file);
    const after = builtByFile.get(file);

    if (!before && after) {
      addedEntries.push(snapshot(after));
      continue;
    }
    if (before && !after) {
      removedEntries.push(snapshot(before));
      continue;
    }
    if (!before || !after) continue;

    const beforeTasks = before.belt.tasks ?? [];
    const afterTasks = after.belt.tasks ?? [];
    const taskDiff = compareTasks(beforeTasks, afterTasks);
    const tasksChanged =
      taskDiff.addedTasks.length > 0 ||
      taskDiff.removedTasks.length > 0 ||
      taskDiff.relativeOrderChanged;
    const categoryChanged = before.belt.category !== after.belt.category;

    if (!sameBeltOutsideTaskAndCategory(before, after)) {
      nonTaskDifference = true;
    }

    if (tasksChanged) {
      taskChanges.push({
        id: publicListEntryId(file),
        file,
        name: after.belt.name,
        version: after.belt.version,
        beforeVersion: before.belt.version,
        afterVersion: after.belt.version,
        versionChanged: before.belt.version !== after.belt.version,
        beforeTasks: [...beforeTasks],
        afterTasks: [...afterTasks],
        addedTasks: taskDiff.addedTasks,
        removedTasks: taskDiff.removedTasks,
        survivingBefore: taskDiff.survivingBefore,
        survivingAfter: taskDiff.survivingAfter,
        relativeOrderChanged: taskDiff.relativeOrderChanged,
        reorderedPairs: taskDiff.reorderedPairs,
        categoryChanged,
        beforeCategory: before.belt.category,
        afterCategory: after.belt.category,
      });
    } else {
      unchangedEntryCount += 1;
      if (categoryChanged || before.sha256 !== after.sha256) {
        nonTaskDifference = true;
      }
    }
  }

  // Detect formatting-only differences in the serialized committed list.
  const committedNormalized = normalizeLineEndings(committedText);
  const committedCanonicalFormat = `${JSON.stringify(parsed.list, null, 2)}\n`;
  if (committedNormalized !== committedCanonicalFormat) {
    nonTaskDifference = true;
  }

  // Detect entry reordering among entries present in both lists.
  const commonCommittedOrder = parsed.list.belts
    .map((entry) => entry.file)
    .filter((file) => builtByFile.has(file));
  const commonBuiltOrder = built.list.belts
    .map((entry) => entry.file)
    .filter((file) => committedByFile.has(file));
  if (
    commonCommittedOrder.length !== commonBuiltOrder.length ||
    commonCommittedOrder.some((file, index) => file !== commonBuiltOrder[index])
  ) {
    nonTaskDifference = true;
  }

  const hasTaskOrEntryDrift =
    addedEntries.length > 0 ||
    removedEntries.length > 0 ||
    taskChanges.length > 0;

  if (!hasTaskOrEntryDrift) {
    return {
      current: false,
      kind: "non-task-difference",
      addedEntries: [],
      removedEntries: [],
      taskChanges: [],
      unchangedEntryCount,
      nonTaskDifference: true,
    };
  }

  return {
    current: false,
    kind: "drift",
    addedEntries,
    removedEntries,
    taskChanges,
    unchangedEntryCount,
    nonTaskDifference,
  };
}

/**
 * Format a concise plain-text explanation of a task-order drift report.
 */
export function formatPublicListTaskOrderDrift(
  report: PublicListTaskOrderDrift,
): string {
  if (report.kind === "current") {
    return `Public belt list is current (${report.unchangedEntryCount} unchanged).`;
  }
  if (report.kind === "unreadable") {
    return `Public belt list drift could not be analyzed (${report.source}): ${report.message}`;
  }
  if (report.kind === "non-task-difference") {
    return "Public belt list is stale due to formatting or non-task differences (not task changes).";
  }

  const lines: string[] = ["Public belt list is stale:"];

  if (report.addedEntries.length > 0) {
    lines.push(
      `Added entries (${report.addedEntries.length}): ${report.addedEntries
        .map((entry) => entry.file)
        .join(", ")}`,
    );
  }
  if (report.removedEntries.length > 0) {
    lines.push(
      `Removed entries (${report.removedEntries.length}): ${report.removedEntries
        .map((entry) => entry.file)
        .join(", ")}`,
    );
  }

  for (const change of report.taskChanges) {
    const versionNote = change.versionChanged
      ? `version ${change.beforeVersion} -> ${change.afterVersion}`
      : `version unchanged (${change.version})`;
    const parts: string[] = [versionNote];
    if (change.addedTasks.length > 0) {
      parts.push(`added: ${change.addedTasks.join(", ")}`);
    }
    if (change.removedTasks.length > 0) {
      parts.push(`removed: ${change.removedTasks.join(", ")}`);
    }
    if (change.relativeOrderChanged) {
      const pairs = change.reorderedPairs
        .map((pair) => `"${pair.first}" <-> "${pair.second}"`)
        .join(", ");
      parts.push(`reordered surviving pairs: ${pairs}`);
    }
    if (change.categoryChanged) {
      parts.push(
        `category ${change.beforeCategory ?? "(none)"} -> ${change.afterCategory ?? "(none)"}`,
      );
    }
    lines.push(`- ${change.file}: ${parts.join("; ")}`);
  }

  if (report.nonTaskDifference) {
    lines.push(
      "Note: non-task byte or formatting differences were also present.",
    );
  }

  return lines.join("\n");
}
