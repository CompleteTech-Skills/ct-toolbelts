import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";

export type IndexFile = {
  read(): Promise<string | undefined>;
  replace(text: string): Promise<void>;
};

export interface LocalIndex {
  add(scope: string, entries: readonly IndexEntry[]): Promise<void>;
  /** Replace the complete contents of a successfully read source scope. */
  refresh(scope: string, entries: readonly IndexEntry[]): Promise<void>;
  get(id: string): IndexEntry | undefined;
  all(): IndexEntry[];
  shareable(): IndexEntry[];
}

type ScopedEntry = { scope: string; entry: IndexEntry };
type StoredFile = { version: 1; records: ScopedEntry[] };

function copy(entry: IndexEntry): IndexEntry {
  return checkIndexEntry(entry);
}

function mergeEntries(entries: readonly IndexEntry[]): IndexEntry {
  // Prefer saveable metadata when a site result shares an ID with a saved copy.
  const ordered = [...entries].sort(
    (a, b) => Number(a.mayBeSaved) - Number(b.mayBeSaved),
  );
  const merged = copy(ordered[0]!);
  const sourceValues = new Set<string>();
  let isPrivate = false;
  for (const entry of ordered) {
    isPrivate ||= entry.private;
    for (const source of entry.sources.value) sourceValues.add(source);
    for (const key of Object.keys(entry) as (keyof IndexEntry)[]) {
      if (
        key === "id" ||
        key === "private" ||
        key === "mayBeSaved" ||
        key === "sources"
      )
        continue;
      const value = entry[key];
      if (value !== undefined)
        (merged as unknown as Record<string, unknown>)[key] =
          structuredClone(value);
    }
  }
  merged.sources = {
    // The entry schema permits at most 20 source labels. Keep the first labels
    // in stable scope/entry order so every merged read remains valid.
    value: [...sourceValues].slice(0, 20),
    origin: ordered.at(-1)!.sources.origin,
  };
  merged.private = isPrivate;
  merged.mayBeSaved = ordered.some((entry) => entry.mayBeSaved);
  return merged;
}

export async function openLocalIndex(file: IndexFile): Promise<LocalIndex> {
  const scopes = new Map<string, Map<string, IndexEntry>>();
  const text = await file.read();
  try {
    if (text !== undefined) {
      const parsed: unknown = JSON.parse(text);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        const records = (parsed as { records?: unknown }).records;
        if (Array.isArray(records)) {
          for (const record of records) {
            try {
              if (
                record === null ||
                typeof record !== "object" ||
                Array.isArray(record)
              )
                continue;
              const candidate = record as { scope?: unknown; entry?: unknown };
              if (
                typeof candidate.scope !== "string" ||
                candidate.scope.length === 0
              )
                continue;
              const entry = checkIndexEntry(candidate.entry);
              if (!entry.mayBeSaved) continue;
              let byId = scopes.get(candidate.scope);
              if (!byId) scopes.set(candidate.scope, (byId = new Map()));
              byId.set(entry.id, entry);
            } catch {
              // Damaged records are independent; retain the valid records around them.
            }
          }
        }
      }
    }
  } catch {
    // A missing or damaged index is rebuilt from the next successful source refresh.
  }

  let tail: Promise<void> = Promise.resolve();
  const snapshot = (): ScopedEntry[] =>
    [...scopes].flatMap(([scope, byId]) =>
      [...byId.values()]
        .filter((entry) => entry.mayBeSaved)
        .map((entry) => ({ scope, entry })),
    );
  const commit = (
    next: Map<string, Map<string, IndexEntry>>,
  ): Promise<void> => {
    const operation = tail.then(async () => {
      const records: StoredFile["records"] = [...next].flatMap(
        ([scope, byId]) =>
          [...byId.values()]
            .filter((entry) => entry.mayBeSaved)
            .map((entry) => ({ scope, entry })),
      );
      await file.replace(
        JSON.stringify({ version: 1, records } satisfies StoredFile),
      );
      scopes.clear();
      for (const [scope, byId] of next) scopes.set(scope, byId);
    });
    tail = operation.catch(() => undefined);
    return operation;
  };
  const validate = (entries: readonly IndexEntry[]): IndexEntry[] => {
    if (!Array.isArray(entries))
      throw new TypeError("entries must be an array");
    return entries.map((entry) => checkIndexEntry(entry));
  };
  const change = async (
    scope: string,
    entries: readonly IndexEntry[],
    replace: boolean,
  ): Promise<void> => {
    if (typeof scope !== "string" || scope.trim().length === 0)
      throw new TypeError("scope must be a non-empty string");
    const checked = validate(entries);
    const operation = tail.then(async () => {
      const next = new Map(
        [...scopes].map(([name, values]) => [name, new Map(values)]),
      );
      const previous = new Map(next.get(scope));
      const current = replace
        ? new Map<string, IndexEntry>()
        : new Map(previous);
      next.set(scope, current);
      for (const entry of checked) {
        const sameId = [...next.values()]
          .map((values) => values.get(entry.id))
          .filter((existing): existing is IndexEntry => existing !== undefined);
        const priorInScope = previous.get(entry.id);
        if (priorInScope && !sameId.includes(priorInScope))
          sameId.push(priorInScope);
        const hasSavedCopy = sameId.some((existing) => existing.mayBeSaved);
        if (!entry.mayBeSaved && hasSavedCopy) {
          // Search-only results can enrich other scopes, but cannot replace a saved copy.
          const priorSaved = previous.get(entry.id);
          if (current.get(entry.id)?.mayBeSaved) {
            // Keep a saved entry already written earlier in this batch.
          } else if (priorSaved?.mayBeSaved) current.set(entry.id, priorSaved);
          else if (!current.has(entry.id)) current.set(entry.id, entry);
          if (entry.private) {
            for (const values of next.values()) {
              const existing = values.get(entry.id);
              if (existing)
                values.set(entry.id, { ...existing, private: true });
            }
          }
          continue;
        }
        const replacesVersion = sameId.some(
          (existing) => existing.version !== entry.version,
        );
        const nextEntry = copy(entry);
        if (replacesVersion) {
          for (const values of next.values()) values.delete(entry.id);
        }
        if (nextEntry.private) {
          for (const values of next.values()) {
            const existing = values.get(entry.id);
            if (existing) values.set(entry.id, { ...existing, private: true });
          }
        }
        nextEntry.private ||= sameId.some((existing) => existing.private);
        const sameScopeEntry =
          current.get(entry.id) ?? (!replace ? priorInScope : undefined);
        current.set(
          entry.id,
          sameScopeEntry &&
            sameScopeEntry.version === entry.version &&
            sameScopeEntry.mayBeSaved === nextEntry.mayBeSaved
            ? mergeEntries([sameScopeEntry, nextEntry])
            : nextEntry,
        );
      }
      if (current.size > 0) next.set(scope, current);
      else next.delete(scope);
      const records: StoredFile["records"] = [...next].flatMap(
        ([name, values]) =>
          [...values.values()]
            .filter((entry) => entry.mayBeSaved)
            .map((entry) => ({ scope: name, entry })),
      );
      await file.replace(
        JSON.stringify({ version: 1, records } satisfies StoredFile),
      );
      scopes.clear();
      for (const [name, values] of next) scopes.set(name, values);
    });
    tail = operation.catch(() => undefined);
    await operation;
  };
  const all = (): IndexEntry[] => {
    const byId = new Map<string, IndexEntry[]>();
    for (const entries of scopes.values())
      for (const entry of entries.values()) {
        const list = byId.get(entry.id) ?? [];
        list.push(entry);
        byId.set(entry.id, list);
      }
    return [...byId.values()]
      .map(mergeEntries)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  };
  return {
    add: (scope, entries) => change(scope, entries, false),
    refresh: (scope, entries) => change(scope, entries, true),
    get: (id) => {
      const entries = [...scopes.values()]
        .map((values) => values.get(id))
        .filter((entry): entry is IndexEntry => entry !== undefined);
      return entries.length === 0 ? undefined : mergeEntries(entries);
    },
    all,
    shareable: () =>
      all()
        .filter((entry) => !entry.private)
        .map(copy),
  };
}

export function nodeIndexFile(filename: string): IndexFile {
  return {
    async read() {
      try {
        return await readFile(filename, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return undefined;
        throw error;
      }
    },
    async replace(text) {
      const folder = path.dirname(filename);
      await mkdir(folder, { recursive: true });
      const temporary = path.join(
        folder,
        `.${path.basename(filename)}.${process.pid}.${Date.now()}.tmp`,
      );
      try {
        // node:sqlite is intentionally avoided because Node 22 emits an experimental warning for it.
        await writeFile(temporary, text, {
          encoding: "utf8",
          mode: 0o600,
          flag: "wx",
        });
        await rename(temporary, filename);
      } catch (error) {
        const { rm } = await import("node:fs/promises");
        await rm(temporary, { force: true });
        throw error;
      }
    },
  };
}
