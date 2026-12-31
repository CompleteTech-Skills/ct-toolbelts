import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  checkIndexEntry,
  indexLegacyHomePrefixes,
  isLegacyHomePrefix,
  legacyHomeMatcher,
  LEGACY_HOME_ID,
  upgradeLegacyListing,
  type IndexEntry,
} from "./index-entry.ts";
import { openLockFile } from "./lock-file.ts";

export type IndexFile = {
  read(): Promise<string | undefined>;
  replace(text: string): Promise<void>;
  /** Serialize a complete read/merge/replace transaction when supported. */
  withLock?<T>(operation: () => Promise<T>): Promise<T>;
};

export type ScopeReplacement = {
  scope: string;
  entries: readonly IndexEntry[];
};

export interface LocalIndex {
  add(scope: string, entries: readonly IndexEntry[]): Promise<void>;
  /** Replace the complete contents of a successfully read source scope. */
  refresh(scope: string, entries: readonly IndexEntry[]): Promise<void>;
  /** Replace a complete scope without retaining its previous saved entries. */
  replaceScope(scope: string, entries: readonly IndexEntry[]): Promise<void>;
  /** Replace multiple complete scopes together in one publication. */
  replaceScopes(replacements: readonly ScopeReplacement[]): Promise<void>;
  get(id: string): IndexEntry | undefined;
  getOutsideScope(scope: string, id: string): IndexEntry | undefined;
  all(): IndexEntry[];
  shareable(): IndexEntry[];
}

const SUPPORTED_FORMAT_VERSION = 1;

type ScopedEntry = { scope: string; entry: IndexEntry };
type Observation = {
  entry: IndexEntry;
  format: "url" | "untrimmed" | "current";
};
type ScopedObservation = Observation & { scope: string };
type LegacyKey = { scope: string; id: string; format: Observation["format"] };
type Scopes = Map<string, Map<string, IndexEntry>>;
type StoredFile = { version: 1; records: ScopedEntry[] };

type ReadResult = {
  scopes: Scopes;
  legacy: LegacyKey[];
} & (
  | { status: "supported"; parseFailed?: boolean }
  | { status: "unsupported"; version: unknown }
);

function formatVersion(version: unknown): string {
  if (version === undefined) return "undefined";
  try {
    return JSON.stringify(version) ?? String(version);
  } catch {
    return String(version);
  }
}

function observation(input: IndexEntry): Observation {
  const entry = upgradeLegacyListing(input);
  // A migrated display prefix still has only the original URL-only evidence.
  if (isLegacyHomePrefix(entry)) return { entry, format: "url" };
  if (input.id === entry.id) return { entry, format: "current" };
  return { entry, format: input.id === LEGACY_HOME_ID ? "url" : "untrimmed" };
}

function readScopes(
  text: string | undefined,
  observed?: ScopedEntry[],
): ReadResult {
  const scopes: Scopes = new Map();
  const legacy: ScopedObservation[] = [];
  try {
    if (text !== undefined) {
      const parsed: unknown = JSON.parse(text);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        !Array.isArray(parsed)
      ) {
        const envelope = parsed as { version?: unknown; records?: unknown };
        if (
          Object.hasOwn(envelope, "version") &&
          envelope.version !== SUPPORTED_FORMAT_VERSION
        ) {
          return {
            status: "unsupported",
            version: envelope.version,
            scopes,
            legacy: [],
          };
        }
        const records = envelope.records;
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
              const { scope } = candidate;
              const { entry, format } = observation(
                checkIndexEntry(candidate.entry),
              );
              if (!entry.mayBeSaved) continue;
              observed?.push({ scope, entry });
              let byId = scopes.get(scope);
              if (!byId) scopes.set(scope, (byId = new Map()));
              if (format === "current") byId.set(entry.id, entry);
              else legacy.push({ scope, entry, format });
            } catch {
              // Damaged records are independent; retain the valid records around them.
            }
          }
        }
      }
    }
  } catch {
    // A damaged index is rebuilt from the next successful source refresh.
    return { status: "supported", scopes, legacy: [], parseFailed: true };
  }
  const retained = reconcileLegacyListings(scopes, legacy);
  protectLegacyPrefixes(scopes);
  return { status: "supported", scopes, legacy: retained };
}

function reconcileLegacyListings(
  scopes: Scopes,
  legacy: ScopedObservation[],
): LegacyKey[] {
  if (legacy.length === 0) return [];
  const retained: LegacyKey[] = [];

  // Process URL-only records first, then untrimmed named IDs and finally
  // canonical names. Pick the preferred saved version across all scopes.
  legacy.sort(
    (a, b) => Number(b.format === "url") - Number(a.format === "url"),
  );
  const groups = new Map<string, ScopedObservation[]>();
  for (const record of legacy) {
    const group = groups.get(record.entry.id) ?? [];
    group.push(record);
    groups.set(record.entry.id, group);
  }
  for (const [scope, byId] of scopes) {
    for (const [id, entry] of byId) {
      const group = groups.get(id);
      if (!group) continue;
      group.push({ scope, entry, format: "current" });
      byId.delete(id);
    }
  }
  for (const group of groups.values()) {
    const preferred =
      group.findLast(({ entry }) => entry.mayBeSaved) ?? group.at(-1)!;
    const isPrivate = group.some(({ entry }) => entry.private);
    const original = new Map<string, LegacyKey>();
    for (const { scope, entry, format } of group) {
      if (entry.version !== preferred.entry.version) continue;
      const byId = scopes.get(scope)!;
      const current = byId.get(entry.id);
      // Never persist text from a temporary observation.
      if (current?.mayBeSaved && !entry.mayBeSaved) continue;
      const merged =
        current?.mayBeSaved === entry.mayBeSaved
          ? mergeEntries([current, entry])
          : entry;
      byId.set(entry.id, { ...merged, private: isPrivate });
      // A canonical key in memory does not imply a named record on disk.
      if (format === "current") original.delete(scope);
      else original.set(scope, { scope, id: entry.id, format });
    }
    retained.push(...original.values());
  }
  return retained;
}

// Refresh keeps saved metadata only when the entire batch has no saveable
// replacement for that identity. Temporary observations still affect privacy.
function retainSavedCopies(
  current: Map<string, IndexEntry>,
  previous: Map<string, IndexEntry> | undefined,
  inputs: readonly Observation[],
): void {
  if (!previous || !inputs.some(({ entry }) => !entry.mayBeSaved)) return;
  const saved = new Set<string>();
  const temporary = new Set<string>();
  for (const { entry } of inputs) {
    (entry.mayBeSaved ? saved : temporary).add(entry.id);
  }
  for (const id of saved) temporary.delete(id);
  for (const id of temporary) {
    const prior = previous.get(id);
    if (prior?.mayBeSaved) current.set(id, prior);
  }
  if (temporary.size === 0) return;

  // A shortened display name is ambiguous. Keep the saved prefix separate
  // when a possible full name has no durable replacement.
  const prefixes = new Map<string, IndexEntry>();
  for (const prior of previous.values()) {
    if (prior.mayBeSaved && isLegacyHomePrefix(prior) && !saved.has(prior.id))
      prefixes.set(prior.name, prior);
  }
  if (prefixes.size === 0) return;
  const find = indexLegacyHomePrefixes(prefixes.keys());
  for (const id of temporary) {
    for (const name of find(id)) {
      const prior = prefixes.get(name)!;
      current.set(prior.id, prior);
    }
  }
}

function protectLegacyPrefixes(
  scopes: Map<string, Map<string, IndexEntry>>,
  previous?: Map<string, Map<string, IndexEntry>>,
): void {
  const prefixes = new Set<string>();
  for (const source of previous ? [previous, scopes] : [scopes]) {
    for (const entries of source.values()) {
      for (const entry of entries.values()) {
        if (entry.private && isLegacyHomePrefix(entry))
          prefixes.add(entry.name);
      }
    }
  }
  if (prefixes.size === 0) return;
  const matches = legacyHomeMatcher(prefixes);
  for (const entries of scopes.values()) {
    for (const [id, entry] of entries) {
      if (!entry.private && matches(id))
        entries.set(id, { ...entry, private: true });
    }
  }
}

function cloneScopes(
  source: Map<string, Map<string, IndexEntry>>,
): Map<string, Map<string, IndexEntry>> {
  return new Map(
    [...source].map(([scope, entries]) => [scope, new Map(entries)]),
  );
}

function reconcileMemory(
  latest: Map<string, Map<string, IndexEntry>>,
  memory: Map<string, Map<string, IndexEntry>>,
): Map<string, Map<string, IndexEntry>> {
  const result = cloneScopes(latest);
  for (const [scope, entries] of memory) {
    for (const entry of entries.values()) {
      if (entry.mayBeSaved) continue;
      let target = result.get(scope);
      if (!target) result.set(scope, (target = new Map()));
      const saved = target.get(entry.id);
      target.set(
        entry.id,
        saved ? { ...saved, private: entry.private || saved.private } : entry,
      );
    }
  }
  return result;
}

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

function mergeForRead(entries: readonly IndexEntry[]): IndexEntry {
  const merged = mergeEntries(entries);
  // Withhold unresolved records until rebuilt. Preserve their original
  // privacy on disk so a public prefix cannot hide distinct full names.
  if (isLegacyHomePrefix(merged)) merged.private = true;
  return merged;
}

function allEntries(scopes: Scopes): IndexEntry[] {
  const byId = new Map<string, IndexEntry[]>();
  for (const entries of scopes.values())
    for (const entry of entries.values()) {
      const list = byId.get(entry.id) ?? [];
      list.push(entry);
      byId.set(entry.id, list);
    }
  return [...byId.values()]
    .map(mergeForRead)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Keep original scope membership for privacy, even for discarded versions. */
export function readIndexSnapshot(text: string | undefined): {
  entries: IndexEntry[];
  records: (ScopedEntry & { recovered: boolean })[];
  parseFailed: boolean;
} {
  const observed: ScopedEntry[] = [];
  const result = readScopes(text, observed);
  return {
    entries: allEntries(result.scopes),
    records: observed.map(({ scope, entry }) => ({
      scope,
      entry,
      recovered: result.scopes.get(scope)?.has(entry.id) === true,
    })),
    parseFailed: result.status === "supported" && result.parseFailed === true,
  };
}

export async function openLocalIndex(file: IndexFile): Promise<LocalIndex> {
  const initial = readScopes(await file.read());
  const scopes = initial.scopes;
  let openedSupported = initial.status === "supported";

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
  const validate = (entries: readonly IndexEntry[]): Observation[] => {
    if (!Array.isArray(entries))
      throw new TypeError("entries must be an array");
    return entries.map((input) => observation(checkIndexEntry(input)));
  };
  const changeMany = async (
    replacements: readonly ScopeReplacement[],
    replace: boolean,
    discardPrevious = false,
  ): Promise<void> => {
    if (!Array.isArray(replacements))
      throw new TypeError("replacements must be an array");
    const seen = new Set<string>();
    const prepared: { scope: string; checked: Observation[] }[] = [];
    for (const replacement of replacements) {
      if (
        replacement === null ||
        typeof replacement !== "object" ||
        Array.isArray(replacement)
      ) {
        throw new TypeError("replacement must be an object");
      }
      const { scope, entries } = replacement;
      if (typeof scope !== "string" || scope.trim().length === 0)
        throw new TypeError("scope must be a non-empty string");
      if (seen.has(scope))
        throw new TypeError(`duplicate scope in batch: ${scope}`);
      seen.add(scope);
      prepared.push({ scope, checked: validate(entries) });
    }
    if (prepared.length === 0) return;
    const operation = tail.then(async () => {
      const transaction = async () => {
        const latest = readScopes(await file.read());
        if (latest.status === "unsupported" && openedSupported) {
          throw new Error(
            `Incompatible local index format version ${formatVersion(latest.version)}; expected ${SUPPORTED_FORMAT_VERSION}. Existing index file was left intact.`,
          );
        }
        const base = reconcileMemory(latest.scopes, scopes);
        const next = cloneScopes(base);
        const membersById = new Map<string, Set<Map<string, IndexEntry>>>();
        const addMember = (
          id: string,
          values: Map<string, IndexEntry>,
        ): void => {
          let members = membersById.get(id);
          if (!members) membersById.set(id, (members = new Set()));
          members.add(values);
        };
        const removeMember = (
          id: string,
          values: Map<string, IndexEntry>,
        ): void => {
          const members = membersById.get(id);
          if (!members) return;
          members.delete(values);
          if (members.size === 0) membersById.delete(id);
        };
        for (const { scope, checked } of prepared) {
          const current = next.get(scope) ?? new Map<string, IndexEntry>();
          if (replace) {
            current.clear();
            if (!discardPrevious) {
              retainSavedCopies(current, base.get(scope), checked);
            }
          }
          next.set(scope, current);
        }
        // Compare retained records in their original format, before new
        // observations of the same format, until the migration is written.
        const legacy: ScopedObservation[] = [];
        for (const { scope, id, format } of latest.legacy) {
          const current = next.get(scope)!;
          const entry = current.get(id);
          if (entry) {
            legacy.push({ scope, entry, format });
            current.delete(entry.id);
          }
        }
        for (const values of next.values()) {
          for (const id of values.keys()) addMember(id, values);
        }
        for (const { scope, checked } of prepared) {
          const previous =
            replace && !discardPrevious ? base.get(scope) : undefined;
          const current = next.get(scope)!;
          for (const { entry, format } of checked) {
            const priorPrivate = previous?.get(entry.id)?.private === true;
            if (format !== "current") {
              legacy.push({
                scope,
                format,
                entry: { ...entry, private: entry.private || priorPrivate },
              });
              continue;
            }
            const existing = current.get(entry.id);
            let nextEntry = entry;
            if (!entry.mayBeSaved && existing?.mayBeSaved) {
              nextEntry = existing;
            } else if (
              existing &&
              existing.version === entry.version &&
              existing.mayBeSaved === entry.mayBeSaved
            ) {
              nextEntry = mergeEntries([existing, entry]);
            }

            const members = membersById.get(entry.id);
            let protectSaved =
              !entry.mayBeSaved && existing?.mayBeSaved === true;
            if (!entry.mayBeSaved && !protectSaved && members) {
              for (const values of members) {
                if (values.get(entry.id)?.mayBeSaved) {
                  protectSaved = true;
                  break;
                }
              }
            }
            let isPrivate =
              entry.private || priorPrivate || existing?.private === true;
            if (members) {
              for (const values of members) {
                const other = values.get(entry.id);
                if (!other) continue;
                isPrivate ||= other.private;
                if (!protectSaved && other.version !== entry.version) {
                  values.delete(entry.id);
                  removeMember(entry.id, values);
                } else if (isPrivate && !other.private) {
                  values.set(entry.id, { ...other, private: true });
                }
              }
            }
            current.set(entry.id, { ...nextEntry, private: isPrivate });
            addMember(entry.id, current);
          }
        }
        reconcileLegacyListings(next, legacy);
        protectLegacyPrefixes(
          next,
          replace && !discardPrevious ? base : undefined,
        );
        for (const { scope } of prepared) {
          if (next.get(scope)?.size === 0) next.delete(scope);
        }
        const records: StoredFile["records"] = [...next].flatMap(
          ([name, values]) =>
            [...values.values()]
              .filter((entry) => entry.mayBeSaved)
              .map((entry) => ({ scope: name, entry })),
        );
        await file.replace(
          JSON.stringify({
            version: SUPPORTED_FORMAT_VERSION,
            records,
          } satisfies StoredFile),
        );
        openedSupported = true;
        scopes.clear();
        for (const [name, values] of next) scopes.set(name, values);
      };
      await (file.withLock ? file.withLock(transaction) : transaction());
    });
    tail = operation.catch(() => undefined);
    await operation;
  };
  const change = (
    scope: string,
    entries: readonly IndexEntry[],
    replace: boolean,
    discardPrevious = false,
  ): Promise<void> =>
    changeMany([{ scope, entries }], replace, discardPrevious);
  const all = (): IndexEntry[] => allEntries(scopes);
  return {
    add: (scope, entries) => change(scope, entries, false),
    refresh: (scope, entries) => change(scope, entries, true),
    replaceScope: (scope, entries) => change(scope, entries, true, true),
    replaceScopes: (replacements) => changeMany(replacements, true, true),
    get: (id) => {
      const entries = [...scopes.values()]
        .map((values) => values.get(id))
        .filter((entry): entry is IndexEntry => entry !== undefined);
      return entries.length === 0 ? undefined : mergeForRead(entries);
    },
    getOutsideScope: (scope, id) => {
      const entries = [...scopes]
        .filter(([name]) => name !== scope)
        .map(([, values]) => values.get(id))
        .filter(
          (entry): entry is IndexEntry =>
            entry !== undefined && entry.mayBeSaved,
        );
      return entries.length === 0 ? undefined : mergeForRead(entries);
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
    async withLock(operation) {
      const folder = path.dirname(filename);
      await mkdir(folder, { recursive: true });
      const lock = `${filename}.lock`;
      const handle = await openLockFile(lock);
      try {
        await handle.close();
        return await operation();
      } finally {
        await rm(lock, { force: true });
      }
    },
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
        `.${path.basename(filename)}.${randomUUID()}.tmp`,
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
