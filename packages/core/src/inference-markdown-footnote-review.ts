import type { Category, FieldOrigin, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export const MARKDOWN_FOOTNOTE_KINDS = [
  "unrelated-action",
  "limitation",
  "same-task",
  "ambiguous",
  "reversed-order",
] as const;
export type MarkdownFootnoteKind = (typeof MARKDOWN_FOOTNOTE_KINDS)[number];

export type MarkdownFootnotePair = {
  id: string;
  noteKind: MarkdownFootnoteKind;
  baseline: IndexEntry;
  withFootnotes: IndexEntry;
  expectedTasks?: readonly Task[];
};

export type MarkedFieldSnapshot<T> = {
  value: T;
  origin: FieldOrigin;
} | null;

export type MarkdownFootnotePairResult = {
  id: string;
  noteKind: MarkdownFootnoteKind;
  tasks: {
    baseline: MarkedFieldSnapshot<Task[]>;
    withFootnotes: MarkedFieldSnapshot<Task[]>;
    gained: Task[];
    lost: Task[];
    changed: boolean;
  };
  category: {
    baseline: MarkedFieldSnapshot<Category>;
    withFootnotes: MarkedFieldSnapshot<Category>;
    changed: boolean;
  };
  useCases: {
    baseline: MarkedFieldSnapshot<string[]>;
    withFootnotes: MarkedFieldSnapshot<string[]>;
    changed: boolean;
  };
  statedTaskPreserved: {
    baseline: boolean;
    withFootnotes: boolean;
  };
  matchesExpectedTasks: boolean | null;
};

export type MarkdownFootnoteReviewReport = {
  validationBasis: "synthetic-paired-descriptions-only";
  handLabelAccuracyIncluded: false;
  inferenceRulesChanged: false;
  pairs: MarkdownFootnotePairResult[];
  totals: {
    pairs: number;
    pairsWithGainedTasks: number;
    pairsWithLostTasks: number;
    gainedTaskCount: number;
    lostTaskCount: number;
    categoryChanges: number;
    useCaseChanges: number;
    statedTaskPairs: number;
  };
};

const noteKinds: ReadonlySet<string> = new Set(MARKDOWN_FOOTNOTE_KINDS);

function cloneTask(task: Task): Task {
  return { verb: task.verb, object: task.object };
}

function taskKey(task: Task): string {
  return JSON.stringify([task.verb, task.object.toLowerCase()]);
}

function snapshotTasks(entry: IndexEntry): MarkedFieldSnapshot<Task[]> {
  if (!entry.tasks) return null;
  return {
    value: entry.tasks.value.map(cloneTask),
    origin: entry.tasks.origin,
  };
}

function snapshotCategory(entry: IndexEntry): MarkedFieldSnapshot<Category> {
  if (!entry.category) return null;
  return {
    value: entry.category.value,
    origin: entry.category.origin,
  };
}

function snapshotUseCases(entry: IndexEntry): MarkedFieldSnapshot<string[]> {
  if (!entry.useCases) return null;
  return {
    value: [...entry.useCases.value],
    origin: entry.useCases.origin,
  };
}

function diffTasks(
  baseline: readonly Task[],
  withFootnotes: readonly Task[],
): { gained: Task[]; lost: Task[] } {
  const before = new Map<string, Task>();
  for (const task of baseline) {
    const key = taskKey(task);
    if (!before.has(key)) before.set(key, task);
  }
  const after = new Map<string, Task>();
  for (const task of withFootnotes) {
    const key = taskKey(task);
    if (!after.has(key)) after.set(key, task);
  }
  const gained: Task[] = [];
  for (const [key, task] of after) {
    if (!before.has(key)) gained.push(cloneTask(task));
  }
  const lost: Task[] = [];
  for (const [key, task] of before) {
    if (!after.has(key)) lost.push(cloneTask(task));
  }
  return { gained, lost };
}

function sameSnapshot<T>(
  a: MarkedFieldSnapshot<T>,
  b: MarkedFieldSnapshot<T>,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function sameTaskSet(a: readonly Task[], b: readonly Task[]): boolean {
  const left = [...new Set(a.map(taskKey))].sort();
  const right = [...new Set(b.map(taskKey))].sort();
  return (
    left.length === right.length &&
    left.every((item, index) => item === right[index])
  );
}

function sameMarkedTasks(
  original: IndexEntry["tasks"],
  inferred: IndexEntry["tasks"],
): boolean {
  if (!original || original.origin !== "stated") return true;
  if (!inferred || inferred.origin !== "stated") return false;
  return JSON.stringify(original.value) === JSON.stringify(inferred.value);
}

/**
 * Compares existing rule-based `inferFields` output on paired synthetic
 * descriptions with and without numbered Markdown footnote references and
 * definitions. Does not alter inference rules or make population accuracy
 * claims.
 */
export function reviewMarkdownFootnotes(
  pairs: readonly MarkdownFootnotePair[],
): MarkdownFootnoteReviewReport {
  if (!Array.isArray(pairs)) {
    throw new TypeError("pairs must be an array");
  }
  const seen = new Set<string>();
  const totals = {
    pairs: pairs.length,
    pairsWithGainedTasks: 0,
    pairsWithLostTasks: 0,
    gainedTaskCount: 0,
    lostTaskCount: 0,
    categoryChanges: 0,
    useCaseChanges: 0,
    statedTaskPairs: 0,
  };

  const results = pairs.map((pair) => {
    if (!pair || typeof pair !== "object") {
      throw new TypeError("pair must be an object");
    }
    if (typeof pair.id !== "string" || pair.id.trim() === "") {
      throw new TypeError("pair.id must be a non-empty string");
    }
    if (seen.has(pair.id)) {
      throw new TypeError(`duplicate pair id: ${pair.id}`);
    }
    seen.add(pair.id);
    if (!noteKinds.has(pair.noteKind)) {
      throw new TypeError(`invalid noteKind: ${String(pair.noteKind)}`);
    }
    if (
      !pair.baseline ||
      !pair.withFootnotes ||
      typeof pair.baseline.id !== "string" ||
      pair.baseline.id.trim() === "" ||
      pair.baseline.id !== pair.withFootnotes.id
    ) {
      throw new TypeError(`paired entry id mismatch: ${pair.id}`);
    }

    const baselineInferred = inferFields(structuredClone(pair.baseline));
    const footnotesInferred = inferFields(structuredClone(pair.withFootnotes));

    const baselineTasks = snapshotTasks(baselineInferred);
    const withFootnotesTasks = snapshotTasks(footnotesInferred);
    const { gained, lost } = diffTasks(
      baselineTasks?.value ?? [],
      withFootnotesTasks?.value ?? [],
    );
    const tasksChanged =
      gained.length > 0 ||
      lost.length > 0 ||
      baselineTasks?.origin !== withFootnotesTasks?.origin;

    if (gained.length > 0) {
      totals.pairsWithGainedTasks++;
      totals.gainedTaskCount += gained.length;
    }
    if (lost.length > 0) {
      totals.pairsWithLostTasks++;
      totals.lostTaskCount += lost.length;
    }

    const baselineCategory = snapshotCategory(baselineInferred);
    const withFootnotesCategory = snapshotCategory(footnotesInferred);
    const categoryChanged = !sameSnapshot(
      baselineCategory,
      withFootnotesCategory,
    );
    if (categoryChanged) totals.categoryChanges++;

    const baselineUseCases = snapshotUseCases(baselineInferred);
    const withFootnotesUseCases = snapshotUseCases(footnotesInferred);
    const useCasesChanged = !sameSnapshot(
      baselineUseCases,
      withFootnotesUseCases,
    );
    if (useCasesChanged) totals.useCaseChanges++;

    const hasStatedTask =
      pair.baseline.tasks?.origin === "stated" ||
      pair.withFootnotes.tasks?.origin === "stated";
    if (hasStatedTask) totals.statedTaskPairs++;

    const matchesExpectedTasks =
      pair.expectedTasks === undefined
        ? null
        : sameTaskSet(withFootnotesTasks?.value ?? [], pair.expectedTasks);

    return {
      id: pair.id,
      noteKind: pair.noteKind,
      tasks: {
        baseline: baselineTasks,
        withFootnotes: withFootnotesTasks,
        gained,
        lost,
        changed: tasksChanged,
      },
      category: {
        baseline: baselineCategory,
        withFootnotes: withFootnotesCategory,
        changed: categoryChanged,
      },
      useCases: {
        baseline: baselineUseCases,
        withFootnotes: withFootnotesUseCases,
        changed: useCasesChanged,
      },
      statedTaskPreserved: {
        baseline: sameMarkedTasks(pair.baseline.tasks, baselineInferred.tasks),
        withFootnotes: sameMarkedTasks(
          pair.withFootnotes.tasks,
          footnotesInferred.tasks,
        ),
      },
      matchesExpectedTasks,
    };
  });

  return {
    validationBasis: "synthetic-paired-descriptions-only",
    handLabelAccuracyIncluded: false,
    inferenceRulesChanged: false,
    pairs: results,
    totals,
  };
}
