import {
  checkIndexEntry,
  type FieldOrigin,
  type IndexEntry,
  type Task,
} from "./index-entry.ts";

export type IndexTaskReference = {
  position: number;
  origin: FieldOrigin;
};

export type IndexTaskAgreementGroup = {
  verb: string;
  object: string;
  reviewer1: IndexTaskReference[];
  reviewer2: IndexTaskReference[];
};

export type IndexTaskSharedVerbGroup = {
  verb: string;
  reviewer1: IndexTaskReference[];
  reviewer2: IndexTaskReference[];
};

export type IndexTaskSharedObjectGroup = {
  object: string;
  reviewer1: IndexTaskReference[];
  reviewer2: IndexTaskReference[];
};

export type IndexTaskObjectAgreement = {
  id: string;
  exactMatches: IndexTaskAgreementGroup[];
  sharedVerbsDifferentObjects: IndexTaskSharedVerbGroup[];
  sharedObjectsDifferentVerbs: IndexTaskSharedObjectGroup[];
  neither: {
    reviewer1: IndexTaskReference[];
    reviewer2: IndexTaskReference[];
  };
};

type IndexedTask = {
  task: Task;
  reference: IndexTaskReference;
};

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function indexedTasks(entry: IndexEntry): IndexedTask[] {
  if (entry.tasks === undefined) return [];
  return entry.tasks.value.map((task, position) => ({
    task,
    reference: { position, origin: entry.tasks!.origin },
  }));
}

function references(items: readonly IndexedTask[]): IndexTaskReference[] {
  return items.map(({ reference }) => ({ ...reference }));
}

function groupBy(
  items: readonly IndexedTask[],
  select: (task: Task) => string,
): Map<string, IndexedTask[]> {
  const groups = new Map<string, IndexedTask[]>();
  for (const item of items) {
    const key = select(item.task);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [item]);
    else group.push(item);
  }
  return groups;
}

function unmatchedBy(
  tasks: readonly IndexedTask[],
  other: readonly IndexedTask[],
): IndexTaskReference[] {
  return tasks
    .filter(
      ({ task }) =>
        !other.some(
          ({ task: otherTask }) =>
            task.verb === otherTask.verb || task.object === otherTask.object,
        ),
    )
    .map(({ reference }) => ({ ...reference }));
}

/** Compares two task lists from reviewers of the same checked index listing. */
export function compareIndexTaskObjectAgreement(
  reviewer1Input: unknown,
  reviewer2Input: unknown,
): IndexTaskObjectAgreement {
  const reviewer1Entry = checkIndexEntry(reviewer1Input);
  const reviewer2Entry = checkIndexEntry(reviewer2Input);
  if (reviewer1Entry.id !== reviewer2Entry.id) {
    throw new TypeError("reviewer entries must have the same listing id");
  }

  const reviewer1 = indexedTasks(reviewer1Entry);
  const reviewer2 = indexedTasks(reviewer2Entry);
  const reviewer1Exact = groupBy(reviewer1, (task) =>
    JSON.stringify([task.verb, task.object]),
  );
  const reviewer2Exact = groupBy(reviewer2, (task) =>
    JSON.stringify([task.verb, task.object]),
  );
  const exactMatches: IndexTaskAgreementGroup[] = [];
  for (const [key, left] of reviewer1Exact) {
    const right = reviewer2Exact.get(key);
    if (right === undefined) continue;
    exactMatches.push({
      verb: left[0]!.task.verb,
      object: left[0]!.task.object,
      reviewer1: references(left),
      reviewer2: references(right),
    });
  }
  exactMatches.sort(
    (left, right) =>
      compareCodeUnits(left.verb, right.verb) ||
      compareCodeUnits(left.object, right.object),
  );

  const exactKeys = new Set(
    exactMatches.map(({ verb, object }) => JSON.stringify([verb, object])),
  );
  const reviewer1Disagreements = reviewer1.filter(
    ({ task }) => !exactKeys.has(JSON.stringify([task.verb, task.object])),
  );
  const reviewer2Disagreements = reviewer2.filter(
    ({ task }) => !exactKeys.has(JSON.stringify([task.verb, task.object])),
  );

  const reviewer1Verbs = groupBy(reviewer1Disagreements, (task) => task.verb);
  const reviewer2Verbs = groupBy(reviewer2Disagreements, (task) => task.verb);
  const sharedVerbsDifferentObjects: IndexTaskSharedVerbGroup[] = [];
  const sharedVerbKeys = new Set([
    ...reviewer1Verbs.keys(),
    ...reviewer2Verbs.keys(),
  ]);
  for (const verb of sharedVerbKeys) {
    const left = reviewer1Verbs.get(verb) ?? [];
    const right = reviewer2Verbs.get(verb) ?? [];
    const leftContext = reviewer1.filter((item) => item.task.verb === verb);
    const rightContext = reviewer2.filter((item) => item.task.verb === verb);
    const hasDifference =
      left.some((a) =>
        rightContext.some((b) => a.task.object !== b.task.object),
      ) ||
      right.some((b) =>
        leftContext.some((a) => a.task.object !== b.task.object),
      );
    if (!hasDifference) {
      continue;
    }
    sharedVerbsDifferentObjects.push({
      verb,
      reviewer1: references(left),
      reviewer2: references(right),
    });
  }
  sharedVerbsDifferentObjects.sort((left, right) =>
    compareCodeUnits(left.verb, right.verb),
  );

  const reviewer1Objects = groupBy(
    reviewer1Disagreements,
    (task) => task.object,
  );
  const reviewer2Objects = groupBy(
    reviewer2Disagreements,
    (task) => task.object,
  );
  const sharedObjectsDifferentVerbs: IndexTaskSharedObjectGroup[] = [];
  const sharedObjectKeys = new Set([
    ...reviewer1Objects.keys(),
    ...reviewer2Objects.keys(),
  ]);
  for (const object of sharedObjectKeys) {
    const left = reviewer1Objects.get(object) ?? [];
    const right = reviewer2Objects.get(object) ?? [];
    const leftContext = reviewer1.filter((item) => item.task.object === object);
    const rightContext = reviewer2.filter(
      (item) => item.task.object === object,
    );
    const hasDifference =
      left.some((a) => rightContext.some((b) => a.task.verb !== b.task.verb)) ||
      right.some((b) => leftContext.some((a) => a.task.verb !== b.task.verb));
    if (!hasDifference) {
      continue;
    }
    sharedObjectsDifferentVerbs.push({
      object,
      reviewer1: references(left),
      reviewer2: references(right),
    });
  }
  sharedObjectsDifferentVerbs.sort((left, right) =>
    compareCodeUnits(left.object, right.object),
  );

  return {
    id: reviewer1Entry.id,
    exactMatches,
    sharedVerbsDifferentObjects,
    sharedObjectsDifferentVerbs,
    neither: {
      reviewer1: unmatchedBy(reviewer1, reviewer2),
      reviewer2: unmatchedBy(reviewer2, reviewer1),
    },
  };
}
