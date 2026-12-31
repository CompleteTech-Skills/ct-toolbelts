import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type TaskLengthExample = {
  entry: IndexEntry;
  tasks?: readonly Task[];
};

export type TaskLengthBucket = {
  objectWords: number;
  expected: number;
  exact: number;
  shorterPrefix: number;
  missing: number;
};

export type TaskLengthTotals = {
  expected: number;
  exact: number;
  shorterPrefix: number;
  missing: number;
};

export type TaskLengthReport = {
  byLength: TaskLengthBucket[];
  total: TaskLengthTotals;
  unmatchedPredictions: number;
  unlabelled: number;
  stated: number;
  emptyPredicted: number;
};

type NormalizedTask = {
  verb: string;
  objectWords: string[];
};

const words = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function normalizeTask(task: Task): NormalizedTask {
  return {
    verb: task.verb.trim().toLowerCase(),
    objectWords: words(task.object),
  };
}

function isExactMatch(
  expected: NormalizedTask,
  predicted: NormalizedTask,
): boolean {
  return (
    expected.verb === predicted.verb &&
    expected.objectWords.length === predicted.objectWords.length &&
    expected.objectWords.every(
      (word, index) => word === predicted.objectWords[index],
    )
  );
}

function isShorterPrefixMatch(
  expected: NormalizedTask,
  predicted: NormalizedTask,
): boolean {
  return (
    expected.verb === predicted.verb &&
    predicted.objectWords.length > 0 &&
    predicted.objectWords.length < expected.objectWords.length &&
    predicted.objectWords.every(
      (word, index) => word === expected.objectWords[index],
    )
  );
}

function getBucket(
  buckets: Map<number, TaskLengthBucket>,
  objectWords: number,
): TaskLengthBucket {
  let bucket = buckets.get(objectWords);
  if (!bucket) {
    bucket = {
      objectWords,
      expected: 0,
      exact: 0,
      shorterPrefix: 0,
      missing: 0,
    };
    buckets.set(objectWords, bucket);
  }
  return bucket;
}

/**
 * Measure `inferFields` task predictions grouped by the word count of each
 * supplied expected task object.
 *
 * Uses supplied examples only (for example, synthetic fixtures to verify
 * arithmetic); it does not claim observed accuracy on hand-sorted listings.
 * Entries whose `tasks` are already `origin: "stated"` are excluded from
 * inferred accuracy.
 *
 * Matching runs in two passes per entry without reusing a prediction:
 * 1. Exact verb and object-word matches.
 * 2. Same verb with a strictly shorter non-empty object-word prefix (preferring
 *    the longest matching prefix).
 */
export function measureInferenceByTaskLength(
  examples: readonly TaskLengthExample[],
): TaskLengthReport {
  const buckets = new Map<number, TaskLengthBucket>();
  const total: TaskLengthTotals = {
    expected: 0,
    exact: 0,
    shorterPrefix: 0,
    missing: 0,
  };
  let unmatchedPredictions = 0;
  let unlabelled = 0;
  let stated = 0;
  let emptyPredicted = 0;

  for (const example of examples) {
    if (example.entry.tasks?.origin === "stated") {
      stated++;
      continue;
    }
    if (example.tasks === undefined) {
      unlabelled++;
      continue;
    }

    const input = structuredClone(example.entry);
    const inferred = inferFields(input);
    const predictedTasks =
      inferred.tasks?.origin === "worked-out"
        ? inferred.tasks.value.map(normalizeTask)
        : [];

    if (predictedTasks.length === 0) {
      emptyPredicted++;
    }

    const expectedTasks = example.tasks.map(normalizeTask);
    const expectedStatus: Array<"exact" | "shorterPrefix" | "missing"> =
      expectedTasks.map(() => "missing");
    const usedPrediction = new Array<boolean>(predictedTasks.length).fill(
      false,
    );

    // Pass 1: exact verb and object matches so they are never stolen by prefix matching.
    for (let i = 0; i < expectedTasks.length; i++) {
      const expectedTask = expectedTasks[i]!;
      const matchIndex = predictedTasks.findIndex(
        (predictedTask, index) =>
          !usedPrediction[index] && isExactMatch(expectedTask, predictedTask),
      );
      if (matchIndex !== -1) {
        usedPrediction[matchIndex] = true;
        expectedStatus[i] = "exact";
      }
    }

    // Pass 2: same verb with a strictly shorter prefix, preferring the longest prefix.
    for (let i = 0; i < expectedTasks.length; i++) {
      if (expectedStatus[i] !== "missing") continue;
      const expectedTask = expectedTasks[i]!;
      let bestIndex = -1;
      let bestLength = -1;
      for (let j = 0; j < predictedTasks.length; j++) {
        if (usedPrediction[j]) continue;
        const predictedTask = predictedTasks[j]!;
        if (
          isShorterPrefixMatch(expectedTask, predictedTask) &&
          predictedTask.objectWords.length > bestLength
        ) {
          bestIndex = j;
          bestLength = predictedTask.objectWords.length;
        }
      }
      if (bestIndex !== -1) {
        usedPrediction[bestIndex] = true;
        expectedStatus[i] = "shorterPrefix";
      }
    }

    for (let i = 0; i < expectedTasks.length; i++) {
      const length = expectedTasks[i]!.objectWords.length;
      const bucket = getBucket(buckets, length);
      const outcome = expectedStatus[i]!;
      bucket.expected++;
      bucket[outcome]++;
      total.expected++;
      total[outcome]++;
    }

    for (const used of usedPrediction) {
      if (!used) unmatchedPredictions++;
    }
  }

  const byLength = [...buckets.values()].sort(
    (a, b) => a.objectWords - b.objectWords,
  );

  return {
    byLength,
    total,
    unmatchedPredictions,
    unlabelled,
    stated,
    emptyPredicted,
  };
}
