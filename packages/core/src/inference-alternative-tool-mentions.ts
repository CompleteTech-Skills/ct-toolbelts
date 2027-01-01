import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceAlternativeToolMentionPair = {
  id: string;
  subject: IndexEntry;
  alternative: IndexEntry;
  expected: {
    subject: readonly Task[];
    alternative: readonly Task[];
  };
};

export type InferenceAlternativeToolMentionSide = {
  outcome:
    | "exact"
    | "extra"
    | "missed"
    | "extra-and-missed"
    | "abstained"
    | "source-stated";
  expected: Task[];
  inferred: Task[];
  extra: Task[];
  missed: Task[];
  affectedInferred: Task[];
  statedPreserved: boolean;
};

export type InferenceAlternativeToolMentionsReport = {
  validationBasis: "synthetic-pairs-only";
  realAccuracyClaimed: false;
  counts: {
    pairs: number;
    listings: number;
    eligibleListings: number;
    sourceStatedListings: number;
    sourceStatedPreserved: number;
    extras: number;
    missed: number;
    abstentions: number;
    exactListings: number;
  };
  pairs: Array<{
    id: string;
    subject: InferenceAlternativeToolMentionSide;
    alternative: InferenceAlternativeToolMentionSide;
  }>;
};

function normalized(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function taskKey(task: Task): string {
  return JSON.stringify([normalized(task.verb), normalized(task.object)]);
}

function uniqueTasks(tasks: readonly Task[]): Task[] {
  const seen = new Set<string>();
  const result: Task[] = [];
  for (const task of tasks) {
    const key = taskKey(task);
    if (!seen.has(key)) {
      seen.add(key);
      result.push({ verb: task.verb, object: task.object });
    }
  }
  return result;
}

function validateTasks(
  tasks: readonly Task[],
  label: string,
  id: string,
): void {
  if (!Array.isArray(tasks))
    throw new TypeError(`${label} must be a task list for ${id}`);
  for (const task of tasks) {
    if (
      !task ||
      typeof task.verb !== "string" ||
      task.verb.trim() === "" ||
      typeof task.object !== "string" ||
      task.object.trim() === ""
    ) {
      throw new TypeError(
        `${label} tasks must have a verb and object for ${id}`,
      );
    }
  }
}

function validatePair(
  pair: InferenceAlternativeToolMentionPair,
  seen: Set<string>,
): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) throw new TypeError(`duplicate pair id: ${pair.id}`);
  seen.add(pair.id);
  if (pair.subject?.id !== pair.id || pair.alternative?.id !== pair.id) {
    throw new TypeError(`paired entry id mismatch for ${pair.id}`);
  }
  if (pair.subject.name !== pair.alternative.name) {
    throw new TypeError(`paired listing name mismatch for ${pair.id}`);
  }
  validateTasks(pair.expected?.subject, "expected.subject", pair.id);
  validateTasks(pair.expected?.alternative, "expected.alternative", pair.id);
}

function evaluateSide(
  entry: IndexEntry,
  expectedInput: readonly Task[],
): InferenceAlternativeToolMentionSide {
  const expected = uniqueTasks(expectedInput);
  const inferredResult = inferFields(structuredClone(entry));
  const stated = entry.tasks?.origin === "stated";
  const inferred = uniqueTasks(inferredResult.tasks?.value ?? []);
  const statedPreserved =
    !stated ||
    (inferredResult.tasks?.origin === "stated" &&
      JSON.stringify(inferredResult.tasks.value) ===
        JSON.stringify(entry.tasks?.value));

  if (stated) {
    return {
      outcome: "source-stated",
      expected,
      inferred,
      extra: [],
      missed: [],
      affectedInferred: [],
      statedPreserved,
    };
  }

  const expectedKeys = new Set(expected.map(taskKey));
  const inferredKeys = new Set(inferred.map(taskKey));
  const extra = inferred.filter((task) => !expectedKeys.has(taskKey(task)));
  const abstained = expected.length > 0 && inferred.length === 0;
  const missed = abstained
    ? []
    : expected.filter((task) => !inferredKeys.has(taskKey(task)));
  const outcome = abstained
    ? "abstained"
    : extra.length > 0 && missed.length > 0
      ? "extra-and-missed"
      : extra.length > 0
        ? "extra"
        : missed.length > 0
          ? "missed"
          : "exact";

  return {
    outcome,
    expected,
    inferred,
    extra,
    missed,
    affectedInferred: extra,
    statedPreserved,
  };
}

/** Evaluates supplied synthetic comparison pairs without changing inference rules. */
export function measureInferenceAlternativeToolMentions(
  pairs: readonly InferenceAlternativeToolMentionPair[],
): InferenceAlternativeToolMentionsReport {
  const seen = new Set<string>();
  const details = pairs.map((pair) => {
    validatePair(pair, seen);
    return {
      id: pair.id,
      subject: evaluateSide(pair.subject, pair.expected.subject),
      alternative: evaluateSide(pair.alternative, pair.expected.alternative),
    };
  });
  details.sort((left, right) => left.id.localeCompare(right.id));

  const counts: InferenceAlternativeToolMentionsReport["counts"] = {
    pairs: details.length,
    listings: details.length * 2,
    eligibleListings: 0,
    sourceStatedListings: 0,
    sourceStatedPreserved: 0,
    extras: 0,
    missed: 0,
    abstentions: 0,
    exactListings: 0,
  };

  for (const pair of details) {
    for (const side of [pair.subject, pair.alternative]) {
      if (side.outcome === "source-stated") {
        counts.sourceStatedListings++;
        if (side.statedPreserved) counts.sourceStatedPreserved++;
        continue;
      }
      counts.eligibleListings++;
      counts.extras += side.extra.length;
      counts.missed += side.missed.length;
      if (side.outcome === "abstained") counts.abstentions++;
      else if (side.outcome === "exact") counts.exactListings++;
    }
  }

  return {
    validationBasis: "synthetic-pairs-only",
    realAccuracyClaimed: false,
    counts,
    pairs: details,
  };
}
