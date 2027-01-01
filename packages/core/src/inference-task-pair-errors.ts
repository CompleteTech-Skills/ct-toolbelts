import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type TaskPairErrorExample = {
  entry: IndexEntry;
  tasks?: readonly Task[];
};

export type UnambiguousTaskMismatch = {
  entryId: string;
  expected: Task;
  actual: Task;
  shared: "verb" | "object";
};

export type CompetingTaskPairing = {
  entryId: string;
  expected: Task[];
  actual: Task[];
};

export type InferenceTaskPairErrors = {
  exact: number;
  wrongVerb: number;
  wrongObject: number;
  ambiguousExpected: number;
  ambiguousActual: number;
  unmatchedMissed: number;
  unmatchedExtra: number;
  unlabelled: number;
  emptyLabelled: number;
  leftEmpty: number;
  stated: number;
  unambiguousMismatches: UnambiguousTaskMismatch[];
  competingPairings: CompetingTaskPairing[];
};

function taskKey(task: Task): string {
  return JSON.stringify([task.verb, task.object]);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareTask(a: Task, b: Task): number {
  return compareText(a.verb, b.verb) || compareText(a.object, b.object);
}

function cloneTask(task: Task): Task {
  return { verb: task.verb, object: task.object };
}

function uniqueSortedTasks(tasks: readonly Task[]): Task[] {
  const byKey = new Map<string, Task>();
  for (const task of tasks) {
    const key = taskKey(task);
    if (!byKey.has(key)) byKey.set(key, cloneTask(task));
  }
  return [...byKey.values()].sort(compareTask);
}

function classifyUnmatchedPairs(
  entryId: string,
  unmatchedExpected: readonly Task[],
  unmatchedActual: readonly Task[],
  result: InferenceTaskPairErrors,
): void {
  const expectedNeighbors: number[][] = unmatchedExpected.map(() => []);
  const actualNeighbors: number[][] = unmatchedActual.map(() => []);

  for (let eIdx = 0; eIdx < unmatchedExpected.length; eIdx++) {
    const expected = unmatchedExpected[eIdx];
    for (let aIdx = 0; aIdx < unmatchedActual.length; aIdx++) {
      const actual = unmatchedActual[aIdx];
      if (expected.verb === actual.verb || expected.object === actual.object) {
        expectedNeighbors[eIdx].push(aIdx);
        actualNeighbors[aIdx].push(eIdx);
      }
    }
  }

  const visitedExpected = new Set<number>();
  const visitedActual = new Set<number>();

  for (let eIdx = 0; eIdx < unmatchedExpected.length; eIdx++) {
    const neighbors = expectedNeighbors[eIdx];
    if (neighbors.length === 0) {
      result.unmatchedMissed++;
      visitedExpected.add(eIdx);
      continue;
    }
    if (neighbors.length === 1) {
      const aIdx = neighbors[0];
      if (actualNeighbors[aIdx].length === 1) {
        const expected = unmatchedExpected[eIdx];
        const actual = unmatchedActual[aIdx];
        // Exact pairs were removed first, so only one of verb or object matches.
        if (expected.verb === actual.verb) {
          result.wrongObject++;
          result.unambiguousMismatches.push({
            entryId,
            expected: cloneTask(expected),
            actual: cloneTask(actual),
            shared: "verb",
          });
        } else {
          result.wrongVerb++;
          result.unambiguousMismatches.push({
            entryId,
            expected: cloneTask(expected),
            actual: cloneTask(actual),
            shared: "object",
          });
        }
        visitedExpected.add(eIdx);
        visitedActual.add(aIdx);
      }
    }
  }

  for (let aIdx = 0; aIdx < unmatchedActual.length; aIdx++) {
    if (actualNeighbors[aIdx].length === 0) {
      result.unmatchedExtra++;
      visitedActual.add(aIdx);
    }
  }

  // Group remaining competing links into connected components without guessing.
  for (let startE = 0; startE < unmatchedExpected.length; startE++) {
    if (visitedExpected.has(startE)) continue;

    const componentExpected: number[] = [];
    const componentActual: number[] = [];
    const queue: Array<{ side: "expected" | "actual"; index: number }> = [
      { side: "expected", index: startE },
    ];
    visitedExpected.add(startE);

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (current.side === "expected") {
        componentExpected.push(current.index);
        for (const aIdx of expectedNeighbors[current.index]) {
          if (!visitedActual.has(aIdx)) {
            visitedActual.add(aIdx);
            queue.push({ side: "actual", index: aIdx });
          }
        }
      } else {
        componentActual.push(current.index);
        for (const eIdx of actualNeighbors[current.index]) {
          if (!visitedExpected.has(eIdx)) {
            visitedExpected.add(eIdx);
            queue.push({ side: "expected", index: eIdx });
          }
        }
      }
    }

    result.ambiguousExpected += componentExpected.length;
    result.ambiguousActual += componentActual.length;
    result.competingPairings.push({
      entryId,
      expected: componentExpected
        .sort((a, b) => a - b)
        .map((idx) => cloneTask(unmatchedExpected[idx])),
      actual: componentActual
        .sort((a, b) => a - b)
        .map((idx) => cloneTask(unmatchedActual[idx])),
    });
  }
}

export function measureInferenceTaskPairErrors(
  examples: readonly TaskPairErrorExample[],
): InferenceTaskPairErrors {
  // Measures supplied examples only; no hand-sorted human observations are bundled here.
  const result: InferenceTaskPairErrors = {
    exact: 0,
    wrongVerb: 0,
    wrongObject: 0,
    ambiguousExpected: 0,
    ambiguousActual: 0,
    unmatchedMissed: 0,
    unmatchedExtra: 0,
    unlabelled: 0,
    emptyLabelled: 0,
    leftEmpty: 0,
    stated: 0,
    unambiguousMismatches: [],
    competingPairings: [],
  };

  for (const example of examples) {
    if (example.tasks === undefined) {
      result.unlabelled++;
      continue;
    }

    const inferred = inferFields({ ...example.entry });
    if (inferred.tasks?.origin === "stated") {
      result.stated++;
      continue;
    }

    const expectedTasks = uniqueSortedTasks(example.tasks);
    const actualTasks =
      inferred.tasks?.origin === "worked-out"
        ? uniqueSortedTasks(inferred.tasks.value)
        : [];

    if (expectedTasks.length === 0) result.emptyLabelled++;
    if (actualTasks.length === 0) result.leftEmpty++;

    const expectedKeys = new Set(expectedTasks.map(taskKey));
    const actualKeys = new Set(actualTasks.map(taskKey));

    const unmatchedExpected: Task[] = [];
    for (const task of expectedTasks) {
      if (actualKeys.has(taskKey(task))) {
        result.exact++;
      } else {
        unmatchedExpected.push(task);
      }
    }

    const unmatchedActual: Task[] = [];
    for (const task of actualTasks) {
      if (!expectedKeys.has(taskKey(task))) {
        unmatchedActual.push(task);
      }
    }

    classifyUnmatchedPairs(
      example.entry.id,
      unmatchedExpected,
      unmatchedActual,
      result,
    );
  }

  return result;
}
