import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type RetiredCapabilityExample = {
  entry: IndexEntry;
  activeTasks: readonly Task[];
  retiredTasks: readonly Task[];
};

export type RetiredCapabilityRecord = {
  entryId: string;
  name: string;
  description: string | undefined;
  task: Task;
};

export type RetiredCapabilityAbstention = {
  entryId: string;
  name: string;
  description: string | undefined;
  task: Task | null;
};

export type RetiredCapabilityReview = {
  activeMatches: RetiredCapabilityRecord[];
  retiredInferred: RetiredCapabilityRecord[];
  otherGuesses: RetiredCapabilityRecord[];
  abstentions: RetiredCapabilityAbstention[];
  statedTasks: Array<{ entryId: string; task: Task }>;
  counts: {
    listings: number;
    activeMatches: number;
    retiredInferred: number;
    otherGuesses: number;
    abstentions: number;
    statedTasks: number;
  };
  validationBasis: "supplied-pairs-only";
};

function taskKey(task: Task): string {
  return JSON.stringify([task.verb, task.object]);
}

function cloneTask(task: Task): Task {
  return { verb: task.verb, object: task.object };
}

function record(entry: IndexEntry, task: Task): RetiredCapabilityRecord {
  return {
    entryId: entry.id,
    name: entry.name,
    description: entry.description,
    task: cloneTask(task),
  };
}

/**
 * Evaluates supplied active/retired task labels against inferFields output.
 * Only worked-out tasks are predictions; stated tasks are listed separately.
 * This offline review describes these fixtures and does not claim accuracy.
 */
export function reviewRetiredCapabilities(
  examples: readonly RetiredCapabilityExample[],
): RetiredCapabilityReview {
  const result: RetiredCapabilityReview = {
    activeMatches: [],
    retiredInferred: [],
    otherGuesses: [],
    abstentions: [],
    statedTasks: [],
    counts: {
      listings: examples.length,
      activeMatches: 0,
      retiredInferred: 0,
      otherGuesses: 0,
      abstentions: 0,
      statedTasks: 0,
    },
    validationBasis: "supplied-pairs-only",
  };

  for (const example of examples) {
    const entry = example.entry;
    if (typeof entry?.id !== "string" || entry.id.trim().length === 0) {
      throw new TypeError("entry.id must be a non-empty string");
    }

    const inferred = inferFields(structuredClone(entry));
    if (entry.tasks?.origin === "stated") {
      for (const task of entry.tasks.value) {
        result.statedTasks.push({ entryId: entry.id, task: cloneTask(task) });
        result.counts.statedTasks++;
      }
      continue;
    }

    const predictions =
      inferred.tasks?.origin === "worked-out" ? inferred.tasks.value : [];
    const active = new Set(example.activeTasks.map(taskKey));
    const retired = new Set(example.retiredTasks.map(taskKey));
    for (const prediction of predictions) {
      const key = taskKey(prediction);
      if (active.has(key)) {
        result.activeMatches.push(record(entry, prediction));
        result.counts.activeMatches++;
      } else if (retired.has(key)) {
        result.retiredInferred.push(record(entry, prediction));
        result.counts.retiredInferred++;
      } else {
        result.otherGuesses.push(record(entry, prediction));
        result.counts.otherGuesses++;
      }
    }

    if (predictions.length === 0) {
      const expectedActive = example.activeTasks.length
        ? example.activeTasks
        : [null];
      for (const expected of expectedActive) {
        result.abstentions.push({
          entryId: entry.id,
          name: entry.name,
          description: entry.description,
          task: expected === null ? null : cloneTask(expected),
        });
        result.counts.abstentions++;
      }
    }
  }

  return result;
}
