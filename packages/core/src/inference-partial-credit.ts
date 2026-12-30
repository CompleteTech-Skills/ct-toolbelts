import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type PartialCreditExample = {
  entry: IndexEntry;
  tasks?: readonly Task[];
  useCases?: readonly string[];
};

export type ListPartialCredit = {
  correct: number;
  missed: number;
  extra: number;
  unlabelled: number;
  emptyLabelled: number;
  leftEmpty: number;
  stated: number;
};

export type InferencePartialCredit = {
  tasks: ListPartialCredit;
  useCases: ListPartialCredit;
};

function emptyFieldCredit(): ListPartialCredit {
  return {
    correct: 0,
    missed: 0,
    extra: 0,
    unlabelled: 0,
    emptyLabelled: 0,
    leftEmpty: 0,
    stated: 0,
  };
}

function taskKey(task: Task): string {
  return JSON.stringify([task.verb, task.object]);
}

function scoreList<T>(
  count: ListPartialCredit,
  expected: readonly T[] | undefined,
  inferred:
    { value: readonly T[]; origin: "stated" | "worked-out" } | undefined,
  keyOf: (item: T) => string,
): void {
  if (expected === undefined) {
    count.unlabelled++;
    return;
  }
  if (inferred?.origin === "stated") {
    count.stated++;
    return;
  }

  const expectedKeys = new Set(expected.map(keyOf));
  const actualKeys =
    inferred?.origin === "worked-out"
      ? new Set(inferred.value.map(keyOf))
      : new Set<string>();

  if (expectedKeys.size === 0) count.emptyLabelled++;
  if (actualKeys.size === 0) count.leftEmpty++;

  for (const key of expectedKeys) {
    if (actualKeys.has(key)) count.correct++;
    else count.missed++;
  }
  for (const key of actualKeys) {
    if (!expectedKeys.has(key)) count.extra++;
  }
}

export function measureInferencePartialCredit(
  examples: readonly PartialCreditExample[],
): InferencePartialCredit {
  // Measures supplied examples only; no hand-sorted human observations are bundled here.
  const result: InferencePartialCredit = {
    tasks: emptyFieldCredit(),
    useCases: emptyFieldCredit(),
  };

  for (const example of examples) {
    const inferred = inferFields({ ...example.entry });
    scoreList(result.tasks, example.tasks, inferred.tasks, taskKey);
    scoreList(
      result.useCases,
      example.useCases,
      inferred.useCases,
      (item) => item,
    );
  }

  return result;
}
