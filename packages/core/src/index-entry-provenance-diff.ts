import {
  checkIndexEntry,
  type IndexEntry,
  type FieldOrigin,
} from "./index-entry.ts";

type ValueChange =
  | { added: unknown }
  | { removed: unknown }
  | { changed: { before: unknown; after: unknown } }
  | { added?: unknown[]; removed?: unknown[] };

type EntryField =
  "tasks" | "category" | "useCases" | "kind" | "provider" | "sources";

type IndexEntryProvenanceDiff = {
  id: string;
  values: Partial<Record<EntryField, ValueChange>>;
  origins: Partial<Record<EntryField, { from: FieldOrigin; to: FieldOrigin }>>;
};

const fields: readonly EntryField[] = [
  "tasks",
  "category",
  "useCases",
  "kind",
  "provider",
  "sources",
];

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function listDifference(
  before: unknown[],
  after: unknown[],
): ValueChange | undefined {
  const beforeCounts = new Map<string, number>();
  const afterCounts = new Map<string, number>();
  const values = new Map<string, unknown>();
  for (const value of before) {
    const key = JSON.stringify(value);
    beforeCounts.set(key, (beforeCounts.get(key) ?? 0) + 1);
    values.set(key, value);
  }
  for (const value of after) {
    const key = JSON.stringify(value);
    afterCounts.set(key, (afterCounts.get(key) ?? 0) + 1);
    values.set(key, value);
  }

  const added: unknown[] = [];
  const removed: unknown[] = [];
  for (const [key, count] of afterCounts) {
    for (let index = beforeCounts.get(key) ?? 0; index < count; index++) {
      added.push(values.get(key));
    }
  }
  for (const [key, count] of beforeCounts) {
    for (let index = afterCounts.get(key) ?? 0; index < count; index++) {
      removed.push(values.get(key));
    }
  }
  if (added.length === 0 && removed.length === 0) return undefined;
  return {
    ...(added.length > 0 ? { added } : {}),
    ...(removed.length > 0 ? { removed } : {}),
  };
}

function fieldValue(entry: IndexEntry, field: EntryField): unknown {
  const value = entry[field];
  if (value === undefined) return undefined;
  return value.value;
}

function fieldOrigin(
  entry: IndexEntry,
  field: EntryField,
): FieldOrigin | undefined {
  const value = entry[field];
  return value?.origin;
}

export function diffIndexEntryProvenance(
  beforeInput: unknown,
  afterInput: unknown,
): IndexEntryProvenanceDiff {
  const before = checkIndexEntry(beforeInput);
  const after = checkIndexEntry(afterInput);
  if (before.id !== after.id) {
    throw new TypeError("index entries must have the same id");
  }

  const values: IndexEntryProvenanceDiff["values"] = {};
  const origins: IndexEntryProvenanceDiff["origins"] = {};
  for (const field of fields) {
    const beforeValue = fieldValue(before, field);
    const afterValue = fieldValue(after, field);
    if (beforeValue === undefined && afterValue !== undefined) {
      values[field] = { added: afterValue };
    } else if (beforeValue !== undefined && afterValue === undefined) {
      values[field] = { removed: beforeValue };
    } else if (Array.isArray(beforeValue) && Array.isArray(afterValue)) {
      const change = listDifference(beforeValue, afterValue);
      if (change !== undefined) values[field] = change;
    } else if (
      beforeValue !== undefined &&
      afterValue !== undefined &&
      !sameValue(beforeValue, afterValue)
    ) {
      values[field] = { changed: { before: beforeValue, after: afterValue } };
    }

    const from = fieldOrigin(before, field);
    const to = fieldOrigin(after, field);
    if (from !== undefined && to !== undefined && from !== to) {
      origins[field] = { from, to };
    }
  }

  return { id: before.id, values, origins };
}
