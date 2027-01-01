import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";
import type { PartialCreditExample } from "./inference-partial-credit.ts";

export type EmptyLabelFieldAccounting = {
  total: number;
  unlabelled: number;
  stated: number;
  evaluated: number;
  emptyLabelled: number;
  leftEmpty: number;
  correctAbstentions: number;
  emptyLabelWithGuesses: number;
  nonemptyWithNoGuesses: number;
  nonemptyWithGuesses: number;
  correct: number;
  missed: number;
  extra: number;
  correctAbstentionIds: string[];
  emptyLabelWithGuessesIds: string[];
  nonemptyWithNoGuessesIds: string[];
};

export type EmptyLabelAccounting = {
  tasks: EmptyLabelFieldAccounting;
  useCases: EmptyLabelFieldAccounting;
};

function emptyFieldAccounting(): EmptyLabelFieldAccounting {
  return {
    total: 0,
    unlabelled: 0,
    stated: 0,
    evaluated: 0,
    emptyLabelled: 0,
    leftEmpty: 0,
    correctAbstentions: 0,
    emptyLabelWithGuesses: 0,
    nonemptyWithNoGuesses: 0,
    nonemptyWithGuesses: 0,
    correct: 0,
    missed: 0,
    extra: 0,
    correctAbstentionIds: [],
    emptyLabelWithGuessesIds: [],
    nonemptyWithNoGuessesIds: [],
  };
}

function taskKey(task: Task): string {
  return JSON.stringify([task.verb, task.object]);
}

function readListingId(entry: IndexEntry): string {
  const id = entry?.id;
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new TypeError("entry.id must be a non-empty string");
  }
  return id;
}

function scoreField<T>(
  count: EmptyLabelFieldAccounting,
  id: string,
  expected: readonly T[] | undefined,
  inferred:
    { value: readonly T[]; origin: "stated" | "worked-out" } | undefined,
  keyOf: (item: T) => string,
): void {
  count.total++;

  if (expected === undefined) {
    count.unlabelled++;
    return;
  }
  if (inferred?.origin === "stated") {
    count.stated++;
    return;
  }

  count.evaluated++;

  const expectedKeys = new Set(expected.map(keyOf));
  const actualKeys =
    inferred?.origin === "worked-out"
      ? new Set(inferred.value.map(keyOf))
      : new Set<string>();

  const expectedEmpty = expectedKeys.size === 0;
  const actualEmpty = actualKeys.size === 0;

  if (expectedEmpty) count.emptyLabelled++;
  if (actualEmpty) count.leftEmpty++;

  if (expectedEmpty && actualEmpty) {
    count.correctAbstentions++;
    count.correctAbstentionIds.push(id);
  } else if (expectedEmpty && !actualEmpty) {
    count.emptyLabelWithGuesses++;
    count.emptyLabelWithGuessesIds.push(id);
  } else if (!expectedEmpty && actualEmpty) {
    count.nonemptyWithNoGuesses++;
    count.nonemptyWithNoGuessesIds.push(id);
  } else {
    count.nonemptyWithGuesses++;
  }

  for (const key of expectedKeys) {
    if (actualKeys.has(key)) count.correct++;
    else count.missed++;
  }
  for (const key of actualKeys) {
    if (!expectedKeys.has(key)) count.extra++;
  }
}

/**
 * Companion to measureInferencePartialCredit that partitions evaluated
 * (labelled, non-stated) entries into correct abstentions, explicitly empty
 * labels with guesses, nonempty labels with no guesses, and nonempty labels
 * with guesses. Returns affected listing IDs for disagreement review.
 * Measures supplied examples only; no hand-sorted human observations are
 * bundled here.
 */
export function accountInferenceEmptyLabels(
  examples: readonly PartialCreditExample[],
): EmptyLabelAccounting {
  const result: EmptyLabelAccounting = {
    tasks: emptyFieldAccounting(),
    useCases: emptyFieldAccounting(),
  };

  for (const example of examples) {
    const id = readListingId(example.entry);
    const inferred = inferFields(structuredClone(example.entry));
    scoreField(result.tasks, id, example.tasks, inferred.tasks, taskKey);
    scoreField(
      result.useCases,
      id,
      example.useCases,
      inferred.useCases,
      (item) => item,
    );
  }

  return result;
}
