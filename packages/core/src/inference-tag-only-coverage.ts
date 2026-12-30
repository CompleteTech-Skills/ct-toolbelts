import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceTagOnlyPair = {
  entry: IndexEntry;
  tasks?: readonly Task[];
  description: string;
  tags: readonly string[];
};

export type TaskAssignmentCounts = {
  correct: number;
  missed: number;
  incorrect: number;
  nameOnlySuccesses: number;
  unlabelled: number;
  excludedStated: number;
};

export type InferenceTagOnlyCoverage = {
  description: TaskAssignmentCounts;
  tags: TaskAssignmentCounts;
  nameOnly: TaskAssignmentCounts;
  validationBasis: "caller-supplied-pairs-and-labels-only";
};

function emptyCounts(): TaskAssignmentCounts {
  return {
    correct: 0,
    missed: 0,
    incorrect: 0,
    nameOnlySuccesses: 0,
    unlabelled: 0,
    excludedStated: 0,
  };
}

function taskKey(task: Task): string {
  return JSON.stringify([task.verb.toLowerCase(), task.object.toLowerCase()]);
}

function inferredTasks(entry: IndexEntry): Set<string> {
  const result = inferFields(entry).tasks;
  return new Set(
    result?.origin === "worked-out" ? result.value.map(taskKey) : [],
  );
}

function labelKeys(tasks: readonly Task[]): Set<string> {
  return new Set(tasks.map(taskKey));
}

function countAssignments(
  counts: TaskAssignmentCounts,
  expected: Set<string>,
  predicted: Set<string>,
  nameOnly: Set<string>,
): void {
  for (const task of expected) {
    if (nameOnly.has(task)) {
      counts.nameOnlySuccesses++;
    } else if (predicted.has(task)) {
      counts.correct++;
    } else {
      counts.missed++;
    }
  }
  for (const task of predicted) {
    if (!expected.has(task) && !nameOnly.has(task)) counts.incorrect++;
  }
}

/**
 * Compare task inference from paired descriptions and tags with a fixed name.
 * Labels and pairs are supplied by the caller; this function makes no accuracy
 * claim beyond those examples and does not change inference rules.
 */
export function measureInferenceTagOnlyCoverage(
  pairs: readonly InferenceTagOnlyPair[],
): InferenceTagOnlyCoverage {
  const result: InferenceTagOnlyCoverage = {
    description: emptyCounts(),
    tags: emptyCounts(),
    nameOnly: emptyCounts(),
    validationBasis: "caller-supplied-pairs-and-labels-only",
  };

  for (const pair of pairs) {
    if (pair.entry.tasks?.origin === "stated") {
      result.description.excludedStated++;
      result.tags.excludedStated++;
      result.nameOnly.excludedStated++;
      continue;
    }
    if (pair.tasks === undefined) {
      result.description.unlabelled++;
      result.tags.unlabelled++;
      result.nameOnly.unlabelled++;
      continue;
    }

    const base: IndexEntry = { ...pair.entry };
    delete base.description;
    delete base.sourceTags;
    delete base.sourceCategories;
    delete base.tasks;

    const namePrediction = inferredTasks(base);
    const descriptionPrediction = inferredTasks({
      ...base,
      description: pair.description,
    });
    const tagPrediction = inferredTasks({
      ...base,
      sourceTags: [...pair.tags],
    });
    const expected = labelKeys(pair.tasks);

    countAssignments(result.nameOnly, expected, namePrediction, new Set());
    countAssignments(
      result.description,
      expected,
      descriptionPrediction,
      namePrediction,
    );
    countAssignments(result.tags, expected, tagPrediction, namePrediction);
  }

  return result;
}
