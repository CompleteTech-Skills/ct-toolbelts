import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type TaskLabelLossFixture = {
  id: string;
  entry: IndexEntry;
  reference: readonly Task[];
};

export type TaskLabelLossCohort = {
  entries: number;
  exactRecoveries: number;
  partialRecoveries: number;
  disagreements: number;
  abstentions: number;
  emptyReferences: number;
  workedOutPredictions: number;
  recoveredTasks: number;
  missedTasks: number;
  extraTasks: number;
};

export type TaskLabelLossReplay = {
  evidence: "synthetic fixtures; not empirical listings";
  withCategoryHints: TaskLabelLossCohort;
  withoutCategoryHints: TaskLabelLossCohort;
};

function emptyCohort(): TaskLabelLossCohort {
  return {
    entries: 0,
    exactRecoveries: 0,
    partialRecoveries: 0,
    disagreements: 0,
    abstentions: 0,
    emptyReferences: 0,
    workedOutPredictions: 0,
    recoveredTasks: 0,
    missedTasks: 0,
    extraTasks: 0,
  };
}

function taskKey(task: Task): string {
  return JSON.stringify([task.verb, task.object]);
}

function hasCategoryHints(entry: IndexEntry): boolean {
  return (
    (entry.sourceTags?.length ?? 0) > 0 ||
    (entry.sourceCategories?.length ?? 0) > 0
  );
}

function sameTasks(left: readonly Task[], right: readonly Task[]): boolean {
  const leftKeys = left.map(taskKey).sort();
  const rightKeys = right.map(taskKey).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index])
  );
}

function validateFixture(fixture: TaskLabelLossFixture): void {
  if (!fixture.id.trim()) throw new TypeError("fixture ID must not be empty");
  if (fixture.entry.tasks?.origin !== "stated") {
    throw new TypeError(`${fixture.id} requires a stated task label`);
  }
  if (!sameTasks(fixture.entry.tasks.value, fixture.reference)) {
    throw new TypeError(
      `${fixture.id} reference must match its stated task label`,
    );
  }
}

/** Replays hand-labelled task references after withholding only the tasks field. */
export function replayTaskLabelLoss(
  fixtures: readonly TaskLabelLossFixture[],
): TaskLabelLossReplay {
  const ids = new Set<string>();
  const report: TaskLabelLossReplay = {
    evidence: "synthetic fixtures; not empirical listings",
    withCategoryHints: emptyCohort(),
    withoutCategoryHints: emptyCohort(),
  };

  for (const fixture of fixtures) {
    validateFixture(fixture);
    if (ids.has(fixture.id)) {
      throw new TypeError(`duplicate fixture ID: ${fixture.id}`);
    }
    ids.add(fixture.id);

    const cohort = hasCategoryHints(fixture.entry)
      ? report.withCategoryHints
      : report.withoutCategoryHints;
    cohort.entries++;

    const replayInput: IndexEntry = structuredClone(fixture.entry);
    delete replayInput.tasks;
    const inputBeforeInference = structuredClone(replayInput);
    const inferred = inferFields(replayInput);
    if (JSON.stringify(replayInput) !== JSON.stringify(inputBeforeInference)) {
      throw new Error(`${fixture.id} inference mutated the replay copy`);
    }
    for (const field of ["category", "useCases"] as const) {
      if (
        fixture.entry[field]?.origin === "stated" &&
        JSON.stringify(inferred[field]) !== JSON.stringify(fixture.entry[field])
      ) {
        throw new Error(`${fixture.id} changed stated ${field}`);
      }
    }

    const actual = inferred.tasks;
    if (actual && actual.origin !== "worked-out") {
      throw new Error(
        `${fixture.id} retained a task field that was not withheld`,
      );
    }
    if (actual?.origin === "worked-out") cohort.workedOutPredictions++;
    const predicted = actual?.value ?? [];
    if (fixture.reference.length === 0) {
      cohort.emptyReferences++;
      continue;
    }

    const expectedKeys = new Set(fixture.reference.map(taskKey));
    const predictedKeys = new Set(predicted.map(taskKey));
    let recovered = 0;
    for (const key of expectedKeys) {
      if (predictedKeys.has(key)) recovered++;
    }
    const missed = expectedKeys.size - recovered;
    const extra = [...predictedKeys].filter(
      (key) => !expectedKeys.has(key),
    ).length;
    cohort.recoveredTasks += recovered;
    cohort.missedTasks += missed;
    cohort.extraTasks += extra;

    if (predicted.length === 0) cohort.abstentions++;
    else if (recovered === expectedKeys.size && extra === 0) {
      cohort.exactRecoveries++;
    } else if (recovered > 0) cohort.partialRecoveries++;
    else cohort.disagreements++;
  }

  return report;
}
