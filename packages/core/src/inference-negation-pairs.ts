import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceNegationPair = {
  id: string;
  neutral: IndexEntry;
  denying: IndexEntry;
  deniedTask: Task;
};

export type InferenceNegationPairDetail = {
  id: string;
  outcome: "excluded-stated" | "no-initial-guess" | "measured";
  initialTargetPresent: boolean;
  denialTargetPresent: boolean;
  denialUnrelatedTasks: Task[];
  unrelatedTasksLost: Task[];
  statedPreserved: boolean;
};

export type InferenceNegationPairsReport = {
  validationBasis: "synthetic-pairs-only";
  realAccuracyClaimed: false;
  counts: {
    pairs: number;
    eligiblePairs: number;
    correctAbstentions: number;
    remainingIncorrectGuesses: number;
    unrelatedTaskLosses: number;
    noInitialGuess: number;
    statedExcluded: number;
    statedPreserved: number;
  };
  pairs: InferenceNegationPairDetail[];
};

function sameTask(left: Task, right: Task): boolean {
  return (
    left.verb.toLowerCase() === right.verb.toLowerCase() &&
    left.object.toLowerCase() === right.object.toLowerCase()
  );
}

function tasksOf(entry: IndexEntry): Task[] {
  return entry.tasks?.value ?? [];
}

function hasTask(tasks: readonly Task[], target: Task): boolean {
  return tasks.some((task) => sameTask(task, target));
}

function validatePair(pair: InferenceNegationPair, seen: Set<string>): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) throw new TypeError(`duplicate pair id: ${pair.id}`);
  seen.add(pair.id);
  if (pair.neutral?.id !== pair.id || pair.denying?.id !== pair.id) {
    throw new TypeError(`paired entry id mismatch for ${pair.id}`);
  }
  if (pair.neutral.name !== pair.denying.name) {
    throw new TypeError(`paired listing name mismatch for ${pair.id}`);
  }
  if (
    !pair.deniedTask ||
    typeof pair.deniedTask.verb !== "string" ||
    pair.deniedTask.verb.trim() === "" ||
    typeof pair.deniedTask.object !== "string" ||
    pair.deniedTask.object.trim() === ""
  ) {
    throw new TypeError(
      `deniedTask must have a verb and object for ${pair.id}`,
    );
  }
}

/**
 * Measures task inference across paired synthetic descriptions with the same
 * listing name. Source-stated tasks are reported separately from inference.
 */
export function measureInferenceNegationPairs(
  pairs: readonly InferenceNegationPair[],
): InferenceNegationPairsReport {
  const counts: InferenceNegationPairsReport["counts"] = {
    pairs: pairs.length,
    eligiblePairs: 0,
    correctAbstentions: 0,
    remainingIncorrectGuesses: 0,
    unrelatedTaskLosses: 0,
    noInitialGuess: 0,
    statedExcluded: 0,
    statedPreserved: 0,
  };
  const seen = new Set<string>();
  const details: InferenceNegationPairDetail[] = [];

  for (const pair of pairs) {
    validatePair(pair, seen);
    const neutral = inferFields(structuredClone(pair.neutral));
    const denying = inferFields(structuredClone(pair.denying));
    const neutralStated = pair.neutral.tasks?.origin === "stated";
    const denyingStated = pair.denying.tasks?.origin === "stated";
    const initialTasks = tasksOf(neutral);
    const denialTasks = tasksOf(denying);
    const initialTargetPresent = hasTask(initialTasks, pair.deniedTask);
    const denialTargetPresent = hasTask(denialTasks, pair.deniedTask);

    if (neutralStated || denyingStated) {
      // inferFields preserves stated values verbatim; compare each stated side.
      const preserved =
        (!neutralStated ||
          (neutral.tasks?.origin === "stated" &&
            JSON.stringify(neutral.tasks.value) ===
              JSON.stringify(pair.neutral.tasks?.value))) &&
        (!denyingStated ||
          (denying.tasks?.origin === "stated" &&
            JSON.stringify(denying.tasks.value) ===
              JSON.stringify(pair.denying.tasks?.value)));
      counts.statedExcluded++;
      if (preserved) counts.statedPreserved++;
      details.push({
        id: pair.id,
        outcome: "excluded-stated",
        initialTargetPresent,
        denialTargetPresent,
        denialUnrelatedTasks: denialTasks.filter(
          (task) => !sameTask(task, pair.deniedTask),
        ),
        unrelatedTasksLost: [],
        statedPreserved: preserved,
      });
      continue;
    }

    counts.eligiblePairs++;
    if (!initialTargetPresent) counts.noInitialGuess++;
    else if (denialTargetPresent) counts.remainingIncorrectGuesses++;
    else counts.correctAbstentions++;

    const initialUnrelated = initialTasks.filter(
      (task) => !sameTask(task, pair.deniedTask),
    );
    const unrelatedTasksLost = initialUnrelated.filter(
      (task) => !hasTask(denialTasks, task),
    );
    counts.unrelatedTaskLosses += unrelatedTasksLost.length;
    details.push({
      id: pair.id,
      outcome: initialTargetPresent ? "measured" : "no-initial-guess",
      initialTargetPresent,
      denialTargetPresent,
      denialUnrelatedTasks: denialTasks.filter(
        (task) => !sameTask(task, pair.deniedTask),
      ),
      unrelatedTasksLost,
      statedPreserved: true,
    });
  }

  return {
    validationBasis: "synthetic-pairs-only",
    realAccuracyClaimed: false,
    counts,
    pairs: details,
  };
}
