import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceReviewField = "category" | "tasks" | "useCases";

/**
 * Hand-labelled example for false-positive review.
 *
 * - `undefined` means the reviewer never labelled the field (unlabelled).
 * - `null` (for category) or `[]` (for tasks/useCases) means the reviewer
 *   explicitly marked the reference set empty (expects no inferred value).
 */
export type InferenceFalsePositiveExample = {
  entry: IndexEntry;
  category?: Category | null;
  tasks?: readonly Task[];
  useCases?: readonly string[];
};

export type FalsePositiveRecord = {
  entryId: string;
  field: InferenceReviewField;
  reference: "labelled" | "empty";
  name: string;
  description: string | undefined;
  tags: string[];
  unexpected: Category | Task | string;
  expected: Category | Task[] | string[] | null;
};

export type MissedLabelRecord = {
  entryId: string;
  field: InferenceReviewField;
  name: string;
  description: string | undefined;
  tags: string[];
  missed: Category | Task | string;
  expected: Category | Task[] | string[];
  inferred: Category | Task[] | string[] | null;
};

export type InferenceFieldReviewCounts = {
  stated: number;
  unlabelled: number;
  emptyReference: number;
  abstentions: number;
  falsePositives: number;
  missed: number;
};

export type InferenceFalsePositiveReview = {
  falsePositives: FalsePositiveRecord[];
  missedLabels: MissedLabelRecord[];
  counts: Record<InferenceReviewField, InferenceFieldReviewCounts>;
};

function emptyCounts(): InferenceFieldReviewCounts {
  return {
    stated: 0,
    unlabelled: 0,
    emptyReference: 0,
    abstentions: 0,
    falsePositives: 0,
    missed: 0,
  };
}

function taskKey(task: Task): string {
  return JSON.stringify([task.verb, task.object]);
}

function cloneTask(task: Task): Task {
  return { verb: task.verb, object: task.object };
}

function dedupeTasks(tasks: readonly Task[]): Task[] {
  const seen = new Set<string>();
  const result: Task[] = [];
  for (const task of tasks) {
    const key = taskKey(task);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cloneTask(task));
  }
  return result;
}

function dedupeStrings(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function visibleContext(entry: IndexEntry): {
  entryId: string;
  name: string;
  description: string | undefined;
  tags: string[];
} {
  return {
    entryId: entry.id,
    name: entry.name,
    description: entry.description,
    tags: Array.isArray(entry.sourceTags) ? [...entry.sourceTags] : [],
  };
}

/**
 * Run `inferFields` on supplied hand-labelled examples and emit one review
 * record per extra category, task, or use case alongside the entry's visible
 * name, description, tags, and expected values.
 *
 * Explicitly empty reference sets (`null` for category, `[]` for tasks or use
 * cases) are separated from unlabelled (`undefined`) fields. Stated values are
 * excluded. Missed labels are emitted separately so substitutions remain
 * visible. Original records are preserved without mutation.
 *
 * Works offline on supplied examples only; does not change inference rules or
 * claim measured accuracy.
 */
export function reviewInferenceFalsePositives(
  examples: readonly InferenceFalsePositiveExample[],
): InferenceFalsePositiveReview {
  const falsePositives: FalsePositiveRecord[] = [];
  const missedLabels: MissedLabelRecord[] = [];
  const counts: Record<InferenceReviewField, InferenceFieldReviewCounts> = {
    category: emptyCounts(),
    tasks: emptyCounts(),
    useCases: emptyCounts(),
  };

  for (const example of examples) {
    const id = example.entry?.id;
    if (typeof id !== "string" || id.trim().length === 0) {
      throw new TypeError("entry.id must be a non-empty string");
    }

    const clonedEntry = structuredClone(example.entry);
    const inferred = inferFields(clonedEntry);
    const context = visibleContext(clonedEntry);

    // Category
    if (example.entry.category?.origin === "stated") {
      counts.category.stated++;
    } else if (example.category === undefined) {
      counts.category.unlabelled++;
    } else {
      const actual =
        inferred.category?.origin === "worked-out"
          ? inferred.category.value
          : undefined;
      if (example.category === null) {
        counts.category.emptyReference++;
        if (actual === undefined) {
          counts.category.abstentions++;
        } else {
          counts.category.falsePositives++;
          falsePositives.push({
            ...context,
            tags: [...context.tags],
            field: "category",
            reference: "empty",
            unexpected: actual,
            expected: null,
          });
        }
      } else {
        if (actual === undefined) {
          counts.category.abstentions++;
          counts.category.missed++;
          missedLabels.push({
            ...context,
            tags: [...context.tags],
            field: "category",
            missed: example.category,
            expected: example.category,
            inferred: null,
          });
        } else if (actual !== example.category) {
          counts.category.falsePositives++;
          falsePositives.push({
            ...context,
            tags: [...context.tags],
            field: "category",
            reference: "labelled",
            unexpected: actual,
            expected: example.category,
          });
          counts.category.missed++;
          missedLabels.push({
            ...context,
            tags: [...context.tags],
            field: "category",
            missed: example.category,
            expected: example.category,
            inferred: actual,
          });
        }
      }
    }

    // Tasks
    if (example.entry.tasks?.origin === "stated") {
      counts.tasks.stated++;
    } else if (example.tasks === undefined) {
      counts.tasks.unlabelled++;
    } else {
      const expectedTasks = dedupeTasks(example.tasks);
      const expectedKeys = new Set(expectedTasks.map(taskKey));
      const reference: "labelled" | "empty" =
        expectedTasks.length === 0 ? "empty" : "labelled";
      if (reference === "empty") counts.tasks.emptyReference++;

      const actualTasks =
        inferred.tasks?.origin === "worked-out"
          ? dedupeTasks(inferred.tasks.value)
          : [];
      const actualKeys = new Set(actualTasks.map(taskKey));

      if (actualTasks.length === 0) counts.tasks.abstentions++;

      for (const task of actualTasks) {
        if (!expectedKeys.has(taskKey(task))) {
          counts.tasks.falsePositives++;
          falsePositives.push({
            ...context,
            tags: [...context.tags],
            field: "tasks",
            reference,
            unexpected: cloneTask(task),
            expected: expectedTasks.map(cloneTask),
          });
        }
      }

      for (const expectedTask of expectedTasks) {
        if (!actualKeys.has(taskKey(expectedTask))) {
          counts.tasks.missed++;
          missedLabels.push({
            ...context,
            tags: [...context.tags],
            field: "tasks",
            missed: cloneTask(expectedTask),
            expected: expectedTasks.map(cloneTask),
            inferred:
              actualTasks.length === 0 ? null : actualTasks.map(cloneTask),
          });
        }
      }
    }

    // Use cases
    if (example.entry.useCases?.origin === "stated") {
      counts.useCases.stated++;
    } else if (example.useCases === undefined) {
      counts.useCases.unlabelled++;
    } else {
      const expectedUseCases = dedupeStrings(example.useCases);
      const expectedSet = new Set(expectedUseCases);
      const reference: "labelled" | "empty" =
        expectedUseCases.length === 0 ? "empty" : "labelled";
      if (reference === "empty") counts.useCases.emptyReference++;

      const actualUseCases =
        inferred.useCases?.origin === "worked-out"
          ? dedupeStrings(inferred.useCases.value)
          : [];
      const actualSet = new Set(actualUseCases);

      if (actualUseCases.length === 0) counts.useCases.abstentions++;

      for (const useCase of actualUseCases) {
        if (!expectedSet.has(useCase)) {
          counts.useCases.falsePositives++;
          falsePositives.push({
            ...context,
            tags: [...context.tags],
            field: "useCases",
            reference,
            unexpected: useCase,
            expected: [...expectedUseCases],
          });
        }
      }

      for (const expectedUseCase of expectedUseCases) {
        if (!actualSet.has(expectedUseCase)) {
          counts.useCases.missed++;
          missedLabels.push({
            ...context,
            tags: [...context.tags],
            field: "useCases",
            missed: expectedUseCase,
            expected: [...expectedUseCases],
            inferred: actualUseCases.length === 0 ? null : [...actualUseCases],
          });
        }
      }
    }
  }

  return { falsePositives, missedLabels, counts };
}
