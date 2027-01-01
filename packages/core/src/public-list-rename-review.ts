// Read-only review aid for possible public belt renames. It never changes the
// public list or publication currency rules.

import {
  isListCurrent,
  type BeltList,
  type BeltListEntry,
  type BeltListResult,
} from "./belt-list.ts";

export type PossiblePublicListRename = {
  previousFile: string;
  file: string;
  previousName: string;
  name: string;
  ambiguous: boolean;
};

export type PublicListRenameReview =
  | { current: true; possibleRenames: [] }
  | {
      current: false;
      possibleRenames: PossiblePublicListRename[];
      problems?: { file: string; message: string }[];
    };

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function dataWithoutName(entry: BeltListEntry): string {
  const { name: _name, ...belt } = entry.belt;
  return JSON.stringify(belt);
}

function compareEntries(a: BeltListEntry, b: BeltListEntry): number {
  return (
    compareCodeUnits(a.file, b.file) ||
    compareCodeUnits(a.belt.name, b.belt.name)
  );
}

/**
 * Compare a previously parsed list and its source text with a fresh build.
 * Exact currency remains governed by isListCurrent; stale successful builds
 * get possible rename pairs only when all parsed belt data except name agrees.
 */
export function reviewPublicListRename(
  previousText: string,
  previous: BeltList,
  fresh: BeltListResult,
): PublicListRenameReview {
  if (fresh.ok !== true) {
    return {
      current: false,
      possibleRenames: [],
      problems: fresh.problems,
    };
  }

  if (isListCurrent(previousText, fresh.text)) {
    return { current: true, possibleRenames: [] };
  }

  const previousByIdentity = new Map<string, BeltListEntry>();
  const freshByIdentity = new Map<string, BeltListEntry>();
  for (const entry of previous.belts) {
    previousByIdentity.set(
      JSON.stringify([entry.file, entry.belt.name]),
      entry,
    );
  }
  for (const entry of fresh.list.belts) {
    freshByIdentity.set(JSON.stringify([entry.file, entry.belt.name]), entry);
  }

  const removed = previous.belts
    .filter(
      (entry) =>
        !freshByIdentity.has(JSON.stringify([entry.file, entry.belt.name])),
    )
    .sort(compareEntries);
  const added = fresh.list.belts
    .filter(
      (entry) =>
        !previousByIdentity.has(JSON.stringify([entry.file, entry.belt.name])),
    )
    .sort(compareEntries);

  const matchingAdded = removed.map((oldEntry) =>
    added.filter(
      (newEntry) => dataWithoutName(oldEntry) === dataWithoutName(newEntry),
    ),
  );
  const addedMatchCounts = new Map<BeltListEntry, number>();
  for (const matches of matchingAdded) {
    for (const entry of matches) {
      addedMatchCounts.set(entry, (addedMatchCounts.get(entry) ?? 0) + 1);
    }
  }

  const possibleRenames: PossiblePublicListRename[] = [];
  for (let index = 0; index < removed.length; index++) {
    const oldEntry = removed[index]!;
    const matches = matchingAdded[index]!;
    for (const newEntry of matches) {
      possibleRenames.push({
        previousFile: oldEntry.file,
        file: newEntry.file,
        previousName: oldEntry.belt.name,
        name: newEntry.belt.name,
        ambiguous:
          matches.length > 1 || (addedMatchCounts.get(newEntry) ?? 0) > 1,
      });
    }
  }

  return { current: false, possibleRenames };
}
