import {
  checkIndexEntry,
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "./index-entry.ts";

export type TaskUseCaseOccurrence = {
  phrase: string;
  position: number;
  origin: FieldOrigin;
};

export type TaskUseCaseOverlap = {
  classification: "exact" | "case-or-whitespace";
  normalizedPhrase: string;
  taskOccurrences: TaskUseCaseOccurrence[];
  useCaseOccurrences: TaskUseCaseOccurrence[];
};

export type EntryTaskUseCaseOverlap = {
  entryId: string;
  name: string;
  overlaps: TaskUseCaseOverlap[];
};

type PhraseOccurrences = {
  phrase: string;
  occurrences: TaskUseCaseOccurrence[];
};

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function normalizePhrase(phrase: string): string {
  return phrase.trim().replace(/\s+/g, " ").toLowerCase();
}

function addOccurrence(
  groups: Map<string, Map<string, PhraseOccurrences>>,
  phrase: string,
  position: number,
  origin: FieldOrigin,
): void {
  const normalizedPhrase = normalizePhrase(phrase);
  let bySpelling = groups.get(normalizedPhrase);
  if (bySpelling === undefined) {
    bySpelling = new Map();
    groups.set(normalizedPhrase, bySpelling);
  }
  let spelling = bySpelling.get(phrase);
  if (spelling === undefined) {
    spelling = { phrase, occurrences: [] };
    bySpelling.set(phrase, spelling);
  }
  spelling.occurrences.push({ phrase, position, origin });
}

function taskPhrases(entry: IndexEntry) {
  const groups = new Map<string, Map<string, PhraseOccurrences>>();
  entry.tasks?.value.forEach((task, position) => {
    addOccurrence(groups, taskText(task), position, entry.tasks!.origin);
  });
  return groups;
}

function useCasePhrases(entry: IndexEntry) {
  const groups = new Map<string, Map<string, PhraseOccurrences>>();
  entry.useCases?.value.forEach((phrase, position) => {
    addOccurrence(groups, phrase, position, entry.useCases!.origin);
  });
  return groups;
}

/** Reports task/use-case wording overlaps within each supplied validated entry. */
export function reviewIndexTaskUseCaseOverlap(
  listings: readonly unknown[],
): EntryTaskUseCaseOverlap[] {
  if (!Array.isArray(listings))
    throw new TypeError("listings must be an array");

  const reports: EntryTaskUseCaseOverlap[] = [];
  for (let position = 0; position < listings.length; position++) {
    if (!Object.hasOwn(listings, position)) {
      throw new TypeError(`listings[${position}] is missing`);
    }
    const entry = checkIndexEntry(listings[position]);
    const tasks = taskPhrases(entry);
    const useCases = useCasePhrases(entry);
    const overlaps: TaskUseCaseOverlap[] = [];

    for (const [normalizedPhrase, taskSpellings] of tasks) {
      const useCaseSpellings = useCases.get(normalizedPhrase);
      if (useCaseSpellings === undefined) continue;
      for (const [taskPhrase, taskGroup] of taskSpellings) {
        for (const [useCasePhrase, useCaseGroup] of useCaseSpellings) {
          overlaps.push({
            classification:
              taskPhrase === useCasePhrase ? "exact" : "case-or-whitespace",
            normalizedPhrase,
            taskOccurrences: taskGroup.occurrences,
            useCaseOccurrences: useCaseGroup.occurrences,
          });
        }
      }
    }

    overlaps.sort(
      (left, right) =>
        compareCodeUnits(left.normalizedPhrase, right.normalizedPhrase) ||
        Number(left.classification !== "exact") -
          Number(right.classification !== "exact") ||
        compareCodeUnits(
          left.taskOccurrences[0]!.phrase,
          right.taskOccurrences[0]!.phrase,
        ) ||
        compareCodeUnits(
          left.useCaseOccurrences[0]!.phrase,
          right.useCaseOccurrences[0]!.phrase,
        ),
    );
    if (overlaps.length > 0)
      reports.push({ entryId: entry.id, name: entry.name, overlaps });
  }
  return reports;
}
