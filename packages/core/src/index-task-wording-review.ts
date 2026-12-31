import {
  checkIndexEntry,
  taskText,
  type FieldOrigin,
  type IndexEntry,
  type Task,
} from "./index-entry.ts";

export type IndexTaskWordingExample = {
  id: string;
  name: string;
  kind: IndexEntry["kind"]["value"];
  origin: FieldOrigin;
  sources: string[];
};

export type IndexTaskWordingSplit = {
  verb: string;
  object: string;
  referenceCount: number;
  examples: IndexTaskWordingExample[];
};

export type IndexTaskWordingGroup = {
  phrase: string;
  splits: IndexTaskWordingSplit[];
};

type MutableSplit = IndexTaskWordingSplit & { key: string };
type MutableGroup = { phrase: string; splits: Map<string, MutableSplit> };

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function exampleFor(
  entry: IndexEntry,
  origin: FieldOrigin,
): IndexTaskWordingExample {
  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind.value,
    origin,
    sources: [...entry.sources.value],
  };
}

/** Groups checked index task wording by its exact displayed phrase and split. */
export function reviewIndexTaskWording(
  listings: readonly unknown[],
): IndexTaskWordingGroup[] {
  if (!Array.isArray(listings)) {
    throw new TypeError("listings must be an array");
  }

  const groups = new Map<string, MutableGroup>();
  for (let index = 0; index < listings.length; index++) {
    if (!Object.hasOwn(listings, index)) {
      throw new TypeError(`listings[${index}] is missing`);
    }
    const entry = checkIndexEntry(listings[index]);
    if (entry.tasks === undefined) continue;

    for (const task of entry.tasks.value) {
      addTask(groups, entry, task, entry.tasks.origin);
    }
  }

  return [...groups.values()]
    .sort((left, right) => compareCodeUnits(left.phrase, right.phrase))
    .map((group) => ({
      phrase: group.phrase,
      splits: [...group.splits.values()]
        .sort(
          (left, right) =>
            compareCodeUnits(left.verb, right.verb) ||
            compareCodeUnits(left.object, right.object),
        )
        .map(({ key: _key, ...split }) => split),
    }));
}

function addTask(
  groups: Map<string, MutableGroup>,
  entry: IndexEntry,
  task: Task,
  origin: FieldOrigin,
): void {
  const phrase = taskText(task);
  let group = groups.get(phrase);
  if (group === undefined) {
    group = { phrase, splits: new Map() };
    groups.set(phrase, group);
  }

  const key = JSON.stringify([task.verb, task.object]);
  let split = group.splits.get(key);
  if (split === undefined) {
    split = {
      key,
      verb: task.verb,
      object: task.object,
      referenceCount: 0,
      examples: [],
    };
    group.splits.set(key, split);
  }
  split.referenceCount++;
  split.examples.push(exampleFor(entry, origin));
}
