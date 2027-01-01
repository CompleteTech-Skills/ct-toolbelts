import type {
  BeltOrigin,
  DetailedLibraryListing,
  LibraryReadProblem,
} from "./belt-library.ts";

export type LibraryReadableEntry = DetailedLibraryListing["entries"][number];
export type LibraryUnreadableFile =
  DetailedLibraryListing["unreadable"][number];

export type LibraryRejectionOccurrence = {
  line?: number;
  message?: string;
};

export type LibraryRejectionRecord = {
  id?: string;
  file: string;
  origin: BeltOrigin;
  occurrences: LibraryRejectionOccurrence[];
};

export type LibraryRejectionRepairGroup = {
  groupKey: string;
  field?: string;
  fix?: string;
  distinctFileCount: number;
  occurrenceCount: number;
  savedOccurrenceCount: number;
  importedOccurrenceCount: number;
  records: LibraryRejectionRecord[];
};

export type LibraryRejectionRepairPriority = {
  entries: LibraryReadableEntry[];
  unreadable: LibraryUnreadableFile[];
  rejectedFileCount: number;
  unreadableFileCount: number;
  groups: LibraryRejectionRepairGroup[];
};

type GroupAccumulator = {
  groupKey: string;
  field?: string;
  fix?: string;
  savedOccurrenceCount: number;
  importedOccurrenceCount: number;
  recordsByKey: Map<string, LibraryRejectionRecord>;
  files: Set<string>;
};

const ENTRY_ID_PATTERN = /^[a-f0-9]{64}$/;

function idFromFile(file: string): string | undefined {
  if (!file.endsWith(".json")) return undefined;
  const id = file.slice(0, -5);
  return ENTRY_ID_PATTERN.test(id) ? id : undefined;
}

function makeGroupKey(field?: string, fix?: string): string {
  return JSON.stringify([field ?? null, fix ?? null]);
}

function compareOptionalText(a?: string, b?: string): number {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  return a < b ? -1 : 1;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareOccurrences(
  a: LibraryRejectionOccurrence,
  b: LibraryRejectionOccurrence,
): number {
  if (a.line !== b.line) {
    if (a.line === undefined) return 1;
    if (b.line === undefined) return -1;
    return a.line - b.line;
  }
  return compareOptionalText(a.message, b.message);
}

function toOccurrence(problem: LibraryReadProblem): LibraryRejectionOccurrence {
  return {
    ...(typeof problem.line === "number" && Number.isFinite(problem.line)
      ? { line: problem.line }
      : {}),
    ...(typeof problem.message === "string"
      ? { message: problem.message }
      : {}),
  };
}

/**
 * Group validation rejections from a detailed library listing by reader field
 * and suggested fix without rewriting stored data or guessing names from files.
 */
export function prioritizeLibraryRejectionRepairs(
  listing: DetailedLibraryListing,
): LibraryRejectionRepairPriority {
  const entries: LibraryReadableEntry[] = listing.entries.map((entry) => ({
    ...entry,
  }));
  const unreadable: LibraryUnreadableFile[] = listing.unreadable.map(
    (item) => ({ ...item }),
  );
  const groupsByKey = new Map<string, GroupAccumulator>();
  const rejectedFiles = new Set<string>();

  for (const rejected of listing.rejected) {
    rejectedFiles.add(rejected.file);
    const id = idFromFile(rejected.file);
    const recordKey = JSON.stringify([rejected.origin, rejected.file]);

    for (const problem of rejected.problems) {
      const field =
        typeof problem.field === "string" ? problem.field : undefined;
      const fix = typeof problem.fix === "string" ? problem.fix : undefined;
      const groupKey = makeGroupKey(field, fix);

      let group = groupsByKey.get(groupKey);
      if (!group) {
        group = {
          groupKey,
          ...(field !== undefined ? { field } : {}),
          ...(fix !== undefined ? { fix } : {}),
          savedOccurrenceCount: 0,
          importedOccurrenceCount: 0,
          recordsByKey: new Map(),
          files: new Set(),
        };
        groupsByKey.set(groupKey, group);
      }

      group.files.add(rejected.file);
      if (rejected.origin === "saved") group.savedOccurrenceCount += 1;
      else group.importedOccurrenceCount += 1;

      let record = group.recordsByKey.get(recordKey);
      if (!record) {
        record = {
          ...(id !== undefined ? { id } : {}),
          file: rejected.file,
          origin: rejected.origin,
          occurrences: [],
        };
        group.recordsByKey.set(recordKey, record);
      }
      record.occurrences.push(toOccurrence(problem));
    }
  }

  const groups: LibraryRejectionRepairGroup[] = [...groupsByKey.values()]
    .map((group) => {
      const records = [...group.recordsByKey.values()]
        .map((record) => ({
          ...record,
          occurrences: [...record.occurrences].sort(compareOccurrences),
        }))
        .sort(
          (a, b) =>
            compareText(a.file, b.file) || compareText(a.origin, b.origin),
        );

      return {
        groupKey: group.groupKey,
        ...(group.field !== undefined ? { field: group.field } : {}),
        ...(group.fix !== undefined ? { fix: group.fix } : {}),
        distinctFileCount: group.files.size,
        occurrenceCount:
          group.savedOccurrenceCount + group.importedOccurrenceCount,
        savedOccurrenceCount: group.savedOccurrenceCount,
        importedOccurrenceCount: group.importedOccurrenceCount,
        records,
      };
    })
    .sort(
      (a, b) =>
        b.distinctFileCount - a.distinctFileCount ||
        b.occurrenceCount - a.occurrenceCount ||
        compareOptionalText(a.field, b.field) ||
        compareOptionalText(a.fix, b.fix),
    );

  return {
    entries,
    unreadable,
    rejectedFileCount: rejectedFiles.size,
    unreadableFileCount: unreadable.length,
    groups,
  };
}
