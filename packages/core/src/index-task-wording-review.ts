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

export type IndexTaskWordingLocation = IndexTaskWordingExample & {
  listingIndex: number;
  taskIndex: number;
  version?: string;
};

export type IndexTaskWordingSplit = {
  verb: string;
  object: string;
  referenceCount: number;
  examples: IndexTaskWordingExample[];
};

export type IndexTaskWordingLocatedSplit = {
  verb: string;
  object: string;
  referenceCount: number;
  examples: IndexTaskWordingLocation[];
};

export type IndexTaskWordingGroup = {
  phrase: string;
  splits: IndexTaskWordingSplit[];
};

export type IndexTaskWordingLocatedGroup = {
  phrase: string;
  splits: IndexTaskWordingLocatedSplit[];
};

type MutableSplit = IndexTaskWordingLocatedSplit & { key: string };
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

function locationFor(
  entry: IndexEntry,
  origin: FieldOrigin,
  listingIndex: number,
  taskIndex: number,
): IndexTaskWordingLocation {
  const location: IndexTaskWordingLocation = {
    ...exampleFor(entry, origin),
    listingIndex,
    taskIndex,
  };
  if (entry.version !== undefined) {
    location.version = entry.version;
  }
  return location;
}

function groupTaskWording(
  listings: readonly unknown[],
): IndexTaskWordingLocatedGroup[] {
  if (!Array.isArray(listings)) {
    throw new TypeError("listings must be an array");
  }

  const groups = new Map<string, MutableGroup>();
  for (let listingIndex = 0; listingIndex < listings.length; listingIndex++) {
    if (!Object.hasOwn(listings, listingIndex)) {
      throw new TypeError(`listings[${listingIndex}] is missing`);
    }
    const entry = checkIndexEntry(listings[listingIndex]);
    if (entry.tasks === undefined) continue;

    for (let taskIndex = 0; taskIndex < entry.tasks.value.length; taskIndex++) {
      const task = entry.tasks.value[taskIndex]!;
      addTask(groups, entry, task, entry.tasks.origin, listingIndex, taskIndex);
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

/** Groups checked index task wording by its exact displayed phrase and split. */
export function reviewIndexTaskWording(
  listings: readonly unknown[],
): IndexTaskWordingGroup[] {
  return groupTaskWording(listings).map((group) => ({
    phrase: group.phrase,
    splits: group.splits.map((split) => ({
      verb: split.verb,
      object: split.object,
      referenceCount: split.referenceCount,
      examples: split.examples.map(({ id, name, kind, origin, sources }) => ({
        id,
        name,
        kind,
        origin,
        sources,
      })),
    })),
  }));
}

/** Groups checked index task wording with zero-based listing/task positions and optional version. */
export function reviewIndexTaskWordingWithLocations(
  listings: readonly unknown[],
): IndexTaskWordingLocatedGroup[] {
  return groupTaskWording(listings);
}

function addTask(
  groups: Map<string, MutableGroup>,
  entry: IndexEntry,
  task: Task,
  origin: FieldOrigin,
  listingIndex: number,
  taskIndex: number,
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
  split.examples.push(locationFor(entry, origin, listingIndex, taskIndex));
}
