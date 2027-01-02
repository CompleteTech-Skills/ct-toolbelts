// Bridges the version 1 public belt list (from buildBeltList) to the
// IndexEntry array expected by createPublicBeltIndex.
// Listing a belt adds no approval, trust, rank, or starter privilege.

import type { BeltListEntry } from "./belt-list.ts";
import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type IndexEntry,
  type Task,
} from "./index-entry.ts";
import { checkPublicBelt, isPublicBeltFileName } from "./public-belt-file.ts";

const CATEGORY_SET: ReadonlySet<string> = new Set(CATEGORIES);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const BELT_FILE_PREFIX = "belts/";
const TASK_RE = /^([a-z]+)\s+([\s\S]+)$/;
const PUBLIC_LIST_SOURCE = "public-belt-list";

function plainObject(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new TypeError(`${label} must be a plain object`);
  }
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) {
    throw new TypeError(`${label} has an unknown key`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): void {
  for (const key of Object.getOwnPropertyNames(record)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${label} has unknown key ${key}`);
    }
  }
  for (const key of allowed) {
    if (!Object.hasOwn(record, key)) {
      throw new TypeError(`${label}.${key} is required`);
    }
  }
}

function requireDenseArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array`);
  }
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) {
      throw new TypeError(`${label}[${i}] is missing`);
    }
  }
  return value;
}

function parseBeltTask(raw: string): Task | undefined {
  const match = TASK_RE.exec(raw.trim());
  if (!match) return undefined;
  const verb = match[1]!;
  const object = match[2]!.trim();
  if (verb.length === 0 || verb.length > 120) return undefined;
  if (object.length === 0 || object.length > 120) return undefined;
  return { verb, object };
}

/**
 * Parse a version 1 public belt list JSON document into validated IndexEntry
 * records suitable for createPublicBeltIndex({ parse }).
 */
export function parsePublicBeltList(text: string): IndexEntry[] {
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch {
    throw new TypeError("public belt list is not valid JSON");
  }

  const envelope = plainObject(decoded, "public belt list");
  exactKeys(envelope, ["list_version", "belts"], "public belt list");
  if (envelope.list_version !== 1) {
    throw new TypeError(
      `unsupported public belt list version: ${String(envelope.list_version)}`,
    );
  }

  const rawBelts = requireDenseArray(envelope.belts, "public belt list.belts");
  const seenLower = new Set<string>();
  return rawBelts.map((value, index) =>
    parseListEntry(value, index, seenLower),
  );
}

// One decision per original position, including blank labels that search omits.
type TaskConversion =
  | { kind: "task"; raw: string; task: Task }
  | { kind: "source-tag"; raw: string }
  | { kind: "blank" };

/** @internal Convert one builder record with the same checks as a one-belt list. */
export function convertPublicBeltWithTaskTrace(record: BeltListEntry) {
  const trace: TaskConversion[] = [];
  const entry = parseListEntry(record, 0, new Set(), trace);
  return { entry, trace };
}

function parseListEntry(
  value: unknown,
  index: number,
  seenLower: Set<string>,
  trace?: TaskConversion[],
): IndexEntry {
  const label = `public belt list.belts[${index}]`;
  const record = plainObject(value, label);
  exactKeys(record, ["file", "sha256", "belt"], label);

  if (
    typeof record.file !== "string" ||
    !record.file.startsWith(BELT_FILE_PREFIX)
  ) {
    throw new TypeError(`${label}.file must start with "${BELT_FILE_PREFIX}"`);
  }
  const fileName = record.file.slice(BELT_FILE_PREFIX.length);
  if (!isPublicBeltFileName(fileName)) {
    throw new TypeError(`${label}.file is not a valid public belt file name`);
  }

  const lowerFile = fileName.toLowerCase();
  if (seenLower.has(lowerFile)) {
    throw new TypeError(`${label}.file duplicates another belt ignoring case`);
  }
  seenLower.add(lowerFile);

  if (typeof record.sha256 !== "string" || !SHA256_HEX_RE.test(record.sha256)) {
    throw new TypeError(`${label}.sha256 must be a 64-character hex digest`);
  }

  plainObject(record.belt, `${label}.belt`);
  const checked = checkPublicBelt(fileName, JSON.stringify(record.belt));
  if (!checked.ok) {
    const detail = checked.problems
      .map((problem) => `${problem.field}: ${problem.message}`)
      .join("; ");
    throw new TypeError(`${label}.belt is invalid: ${detail}`);
  }

  const belt = checked.belt;
  const entry: IndexEntry = {
    id: `belt:${JSON.stringify(["public-list", record.file])}`,
    name: belt.name,
    version: belt.version,
    kind: { value: "belt", origin: "stated" },
    sources: { value: [PUBLIC_LIST_SOURCE], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };

  if (belt.description !== undefined && belt.description.trim().length > 0) {
    entry.description = belt.description;
  }

  if (belt.tasks !== undefined) {
    const parsedTasks: Task[] = [];
    const incompatibleTasks: string[] = [];
    for (const rawTask of belt.tasks) {
      const parsed = parseBeltTask(rawTask);
      if (parsed !== undefined) {
        parsedTasks.push(parsed);
        trace?.push({ kind: "task", raw: rawTask, task: parsed });
      } else if (rawTask.trim().length > 0) {
        incompatibleTasks.push(rawTask);
        trace?.push({ kind: "source-tag", raw: rawTask });
      } else {
        trace?.push({ kind: "blank" });
      }
    }
    if (parsedTasks.length > 0) {
      entry.tasks = { value: parsedTasks, origin: "stated" };
    }
    if (incompatibleTasks.length > 0) {
      entry.sourceTags = incompatibleTasks;
    }
  }

  if (belt.category !== undefined && belt.category.trim().length > 0) {
    entry.sourceCategories = [belt.category];
    if (CATEGORY_SET.has(belt.category)) {
      entry.category = {
        value: belt.category as Category,
        origin: "stated",
      };
    }
  }

  return checkIndexEntry(entry);
}
