import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type ContrastiveTaskClausePair = {
  id: string;
  supported?: Task;
  rejected?: Task;
  neutral?: boolean;
  first: IndexEntry;
  second: IndexEntry;
};

export type ContrastiveTaskClauseOutcome = {
  id: string;
  side: "first" | "second";
  status:
    | "correct-supported-pair"
    | "rejected-alternative-inferred"
    | "cross-clause-combination"
    | "other-inference"
    | "abstention"
    | "source-stated"
    | "incomplete-label";
  predicted: Task[];
  statedPreserved: boolean;
};

export type InferenceContrastiveTaskClausesReport = {
  outcomes: ContrastiveTaskClauseOutcome[];
  totals: {
    correctSupportedPairs: number;
    rejectedAlternativesInferred: number;
    crossClauseCombinations: number;
    otherInferences: number;
    abstentions: number;
    sourceStated: number;
    incompleteLabels: number;
    statedPreserved: number;
  };
  basis: "caller-supplied-labels-and-pairs-only";
  realAccuracyClaimed: false;
};

function taskKey(task: Task): string {
  return JSON.stringify([
    task.verb.trim().toLowerCase(),
    task.object.trim().replace(/\s+/gu, " ").toLowerCase(),
  ]);
}

function taskListKey(tasks: readonly Task[]): string {
  return JSON.stringify(tasks.map(taskKey));
}

function validateTask(task: Task | undefined, label: string, id: string): void {
  if (
    task !== undefined &&
    (!task ||
      typeof task.verb !== "string" ||
      task.verb.trim() === "" ||
      typeof task.object !== "string" ||
      task.object.trim() === "")
  ) {
    throw new TypeError(`${label} must have a verb and object for ${id}`);
  }
}

function validatePair(
  pair: ContrastiveTaskClausePair,
  seen: Set<string>,
): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) throw new TypeError(`duplicate pair id: ${pair.id}`);
  seen.add(pair.id);
  validateTask(pair.supported, "supported", pair.id);
  validateTask(pair.rejected, "rejected", pair.id);
  for (const [label, entry] of [
    ["first", pair.first],
    ["second", pair.second],
  ] as const) {
    if (!entry || entry.id !== pair.id) {
      throw new TypeError(`${label} entry id mismatch for ${pair.id}`);
    }
  }
}

function infer(entry: IndexEntry): { tasks: Task[]; statedPreserved: boolean } {
  const input = structuredClone(entry);
  const result = inferFields(input);
  const stated = entry.tasks?.origin === "stated";
  return {
    tasks: result.tasks?.value ?? [],
    statedPreserved:
      !stated ||
      (result.tasks?.origin === "stated" &&
        taskListKey(result.tasks.value) === taskListKey(entry.tasks!.value)),
  };
}

function classify(
  tasks: readonly Task[],
  supported: Task | undefined,
  rejected: Task | undefined,
  neutral: boolean,
): ContrastiveTaskClauseOutcome["status"] {
  if (!supported || !rejected) return "incomplete-label";
  const supportedKey = taskKey(supported);
  const rejectedKey = taskKey(rejected);
  if (tasks.some((task) => taskKey(task) === supportedKey)) {
    return "correct-supported-pair";
  }
  if (!neutral && tasks.some((task) => taskKey(task) === rejectedKey)) {
    return "rejected-alternative-inferred";
  }
  if (neutral) return tasks.length === 0 ? "abstention" : "other-inference";
  const crossed = new Set([
    taskKey({ verb: supported.verb, object: rejected.object }),
    taskKey({ verb: rejected.verb, object: supported.object }),
  ]);
  if (tasks.some((task) => crossed.has(taskKey(task)))) {
    return "cross-clause-combination";
  }
  return tasks.length === 0 ? "abstention" : "other-inference";
}

/** Measure supplied contrastive clause pairs without changing inference rules. */
export function measureInferenceContrastiveTaskClauses(
  pairs: readonly ContrastiveTaskClausePair[],
): InferenceContrastiveTaskClausesReport {
  const totals: InferenceContrastiveTaskClausesReport["totals"] = {
    correctSupportedPairs: 0,
    rejectedAlternativesInferred: 0,
    crossClauseCombinations: 0,
    otherInferences: 0,
    abstentions: 0,
    sourceStated: 0,
    incompleteLabels: 0,
    statedPreserved: 0,
  };
  const outcomes: ContrastiveTaskClauseOutcome[] = [];
  const seen = new Set<string>();

  for (const pair of pairs) {
    validatePair(pair, seen);
    for (const [side, entry] of [
      ["first", pair.first],
      ["second", pair.second],
    ] as const) {
      const result = infer(entry);
      const stated = entry.tasks?.origin === "stated";
      const status = stated
        ? "source-stated"
        : classify(
            result.tasks,
            pair.supported,
            pair.rejected,
            pair.neutral === true,
          );
      if (status === "source-stated") {
        totals.sourceStated++;
        if (result.statedPreserved) totals.statedPreserved++;
      } else if (status === "correct-supported-pair")
        totals.correctSupportedPairs++;
      else if (status === "rejected-alternative-inferred")
        totals.rejectedAlternativesInferred++;
      else if (status === "cross-clause-combination")
        totals.crossClauseCombinations++;
      else if (status === "other-inference") totals.otherInferences++;
      else if (status === "abstention") totals.abstentions++;
      else totals.incompleteLabels++;
      outcomes.push({
        id: pair.id,
        side,
        status,
        predicted: result.tasks,
        statedPreserved: result.statedPreserved,
      });
    }
  }

  return {
    outcomes,
    totals,
    basis: "caller-supplied-labels-and-pairs-only",
    realAccuracyClaimed: false,
  };
}
