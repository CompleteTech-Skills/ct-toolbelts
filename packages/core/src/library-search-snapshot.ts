import type { BeltOrigin, LibraryEntry } from "./belt-library.ts";
import { readBelt, type BeltProblem } from "./belt-reader.ts";
import type { BeltCandidate } from "./belt-search.ts";
import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type IndexEntry,
  type Task,
} from "./index-entry.ts";

export type BeltLibraryReader = {
  list(): Promise<{
    entries: readonly LibraryEntry[];
    unreadable: readonly string[];
  }>;
};

export type UnreadableLibraryBelt =
  | { kind: "library"; name: string }
  | {
      kind: "record";
      id: string;
      origin: string;
      name: string;
      reason: string;
      problems?: readonly BeltProblem[];
    };

export type LibrarySearchSnapshot = {
  candidates: BeltCandidate[];
  unreadable: UnreadableLibraryBelt[];
};

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const MAX_TASKS = 20;

function isBeltOrigin(value: unknown): value is BeltOrigin {
  return value === "saved" || value === "imported";
}

function parseTask(raw: string): Task | undefined {
  const match = /^([A-Za-z]+)\s+(.+)$/.exec(raw.trim());
  if (!match) return undefined;
  const verb = match[1]!.toLowerCase();
  const object = match[2]!.trim();
  if (
    verb.length === 0 ||
    verb.length > 120 ||
    object.length === 0 ||
    object.length > 120
  ) {
    return undefined;
  }
  return { verb, object };
}

function parseTasks(values: readonly string[] | undefined): Task[] | undefined {
  if (!values || values.length === 0) return undefined;
  const tasks: Task[] = [];
  for (const value of values) {
    if (tasks.length >= MAX_TASKS) break;
    const task = parseTask(value);
    if (task) tasks.push(task);
  }
  return tasks.length > 0 ? tasks : undefined;
}

export async function readLibrarySearchSnapshot(
  library: BeltLibraryReader,
): Promise<LibrarySearchSnapshot> {
  const listing = await library.list();
  const candidates: BeltCandidate[] = [];
  const unreadable: UnreadableLibraryBelt[] = listing.unreadable.map(
    (name) => ({ kind: "library", name }),
  );

  for (const record of listing.entries) {
    if (!isBeltOrigin(record.origin)) {
      unreadable.push({
        kind: "record",
        id: record.id,
        origin: String(record.origin),
        name: record.name,
        reason: "Invalid belt origin.",
      });
      continue;
    }

    const mode = record.origin === "saved" ? "local" : "portable";
    const parsed = readBelt(record.text, mode);
    if (!parsed.ok) {
      unreadable.push({
        kind: "record",
        id: record.id,
        origin: record.origin,
        name: record.name,
        reason: "Belt text could not be read.",
        problems: parsed.problems,
      });
      continue;
    }

    const { belt } = parsed;
    if (belt.name !== record.name || belt.version !== record.version) {
      unreadable.push({
        kind: "record",
        id: record.id,
        origin: record.origin,
        name: record.name,
        reason: "Belt identity or version does not match library record.",
      });
      continue;
    }

    const candidateEntry: IndexEntry = {
      id: record.id,
      name: belt.name,
      version: belt.version,
      kind: { value: "belt", origin: "stated" },
      sources: { value: [record.origin], origin: "stated" },
      private: true,
      mayBeSaved: false,
    };

    if (belt.description !== undefined && belt.description.trim().length > 0) {
      candidateEntry.description = belt.description;
    }

    const tasks = parseTasks(belt.tasks);
    if (tasks !== undefined) {
      candidateEntry.tasks = { value: tasks, origin: "stated" };
    }

    if (belt.category !== undefined && CATEGORY_SET.has(belt.category)) {
      candidateEntry.category = {
        value: belt.category as Category,
        origin: "stated",
      };
    }

    try {
      candidates.push({
        source: record.origin,
        entry: checkIndexEntry(candidateEntry),
      });
    } catch (error) {
      unreadable.push({
        kind: "record",
        id: record.id,
        origin: record.origin,
        name: record.name,
        reason:
          error instanceof Error
            ? error.message
            : "Index entry validation failed.",
      });
    }
  }

  return { candidates, unreadable };
}
