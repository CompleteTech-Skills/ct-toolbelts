import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  checkIndexEntry,
  indexLegacyHomePrefixes,
  isHomeListing,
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
  /** Original privacy of unresolved prefixes, which all() always withholds. */
  homePrefixes?(): ScopedEntry[];
  shareable(): IndexEntry[];
}

const SUPPORTED_FORMAT_VERSION = 1;

type ScopedEntry = { scope: string; entry: IndexEntry };
type Observation = {
  entry: IndexEntry;
  format: "url" | "untrimmed" | "current";
};
type ScopedObservation = Observation & { scope: string };
type LegacyFormat = Exclude<Observation["format"], "current">;
type LegacyFormats = Map<string, Map<string, LegacyFormat>>;
type Scopes = Map<string, Map<string, IndexEntry>>;
type StoredRecord = ScopedEntry & { legacyFormat?: LegacyFormat };
type StoredFile = { version: 1; records: StoredRecord[] };

type ReadResult = {
  scopes: Scopes;
  formats: LegacyFormats;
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

function observation(input: IndexEntry, legacyFormat?: unknown): Observation {
  const entry = upgradeLegacyListing(input);
  // A migrated display prefix still has only the original URL-only evidence.
  if (isLegacyHomePrefix(entry)) return { entry, format: "url" };
  if (input.id === entry.id) {
    const format =
      (legacyFormat === "url" || legacyFormat === "untrimmed") &&
      isHomeListing(entry)
        ? legacyFormat
        : "current";
    return { entry, format };
  }
  return { entry, format: input.id === LEGACY_HOME_ID ? "url" : "untrimmed" };
}

function readScopes(
  text: string | undefined,
  observed?: ScopedEntry[],
): ReadResult {
  const scopes: Scopes = new Map();
  const home: ScopedObservation[] = [];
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
            formats: new Map(),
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
              const candidate = record as {
                scope?: unknown;
                entry?: unknown;
                legacyFormat?: unknown;
              };
              if (
                typeof candidate.scope !== "string" ||
                candidate.scope.length === 0
              )
                continue;
              const { scope } = candidate;
              const { entry, format } = observation(
                checkIndexEntry(candidate.entry),
                candidate.legacyFormat,
              );
              if (!entry.mayBeSaved) continue;
              observed?.push({ scope, entry });
              let byId = scopes.get(scope);
              if (!byId) scopes.set(scope, (byId = new Map()));
              if (isHomeListing(entry)) home.push({ scope, entry, format });
              else byId.set(entry.id, entry);
            } catch {
              // Damaged records are independent; retain the valid records around them.
            }
          }
        }
      }
    }
  } catch {
    // A damaged index is rebuilt from the next successful source refresh.
    return {
      status: "supported",
      scopes,
      formats: new Map(),
      parseFailed: true,
    };
  }
  const formats = reconcileHomeListings(scopes, home, "snapshot");
  protectLegacyPrefixes(scopes);
  return { status: "supported", scopes, formats };
}

const formatPriority = { url: 0, untrimmed: 1, current: 2 };

function updateSaved(
  prior: Observation | undefined,
  incoming: Observation,
): Observation {
  if (!prior) return incoming;
  const [first, last] =
    formatPriority[incoming.format] >= formatPriority[prior.format]
      ? [prior, incoming]
      : [incoming, prior];
  if (first.entry.version !== last.entry.version) return last;
  return {
    entry: mergeEntries([first.entry, last.entry]),
    format: last.format,
  };
}

function reconcileHomeListings(
  scopes: Scopes,
  observations: readonly ScopedObservation[],
  mode: "snapshot" | "update",
): LegacyFormats {
  const formats: LegacyFormats = new Map();
  const groups = new Map<string, ScopedObservation[]>();
  for (const record of observations) {
    const group = groups.get(record.entry.id) ?? [];
    group.push(record);
    groups.set(record.entry.id, group);
  }
  for (const [id, group] of groups) {
    const saved = new Map<string, Observation>();
    const temporary = new Map<string, IndexEntry>();
    let preferred: Observation | undefined;
    let isPrivate = false;
    for (const record of group) {
      const { scope, entry, format } = record;
      isPrivate ||= entry.private;
      // A search scope has its own lifetime. Never merge its text into storage.
      if (!entry.mayBeSaved) {
        const prior = temporary.get(scope);
        temporary.set(
          scope,
          prior && prior.version === entry.version
            ? mergeEntries([prior, entry])
            : entry,
        );
        continue;
      }

      // Only a live update can retire a different scope's metadata. File order
      // across scopes says nothing about when their versions were observed.
      const wins =
        !preferred ||
        formatPriority[format] >= formatPriority[preferred.format];
      if (
        mode === "update" &&
        preferred &&
        preferred.entry.version !== entry.version
      ) {
        if (!wins) continue;
        saved.clear();
      }
      if (wins) preferred = record;
      saved.set(scope, updateSaved(saved.get(scope), record));
    }
    for (const [scope, entry] of temporary) {
      if (!saved.has(scope))
        scopes.get(scope)!.set(id, { ...entry, private: isPrivate });
    }
    for (const [scope, { entry, format }] of saved) {
      if (entry.version !== preferred?.entry.version) continue;
      scopes.get(scope)!.set(id, { ...entry, private: isPrivate });
      if (format === "current") continue;
      let byId = formats.get(scope);
      if (!byId) formats.set(scope, (byId = new Map()));
      byId.set(id, format);
    }
  }
  return formats;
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

  // Either side can have only a display prefix. Retain each possible saved
  // match separately unless the batch replaces that particular identity.
  const incoming = new Set<string>();
  for (const { entry } of inputs) {
    if (temporary.has(entry.id) && isLegacyHomePrefix(entry))
      incoming.add(entry.name);
  }
  const matches = legacyHomeMatcher(incoming);
  const prefixes = new Map<string, IndexEntry>();
  for (const prior of previous.values()) {
    if (!prior.mayBeSaved || saved.has(prior.id)) continue;
    if (matches(prior.id)) current.set(prior.id, prior);
    if (isLegacyHomePrefix(prior)) prefixes.set(prior.name, prior);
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
        // Keep both old and current home IDs in observation order. Reducing
        // current IDs first would lose intermediate version changes.
        const home: ScopedObservation[] = [];
        for (const [scope, values] of next) {
          for (const [id, entry] of values) {
            if (isHomeListing(entry)) {
              const format = latest.formats.get(scope)?.get(id) ?? "current";
              home.push({ scope, entry, format });
              values.delete(id);
            } else addMember(id, values);
          }
        }
        for (const { scope, checked } of prepared) {
          const previous =
            replace && !discardPrevious ? base.get(scope) : undefined;
          const current = next.get(scope)!;
          for (const { entry, format } of checked) {
            const priorPrivate = previous?.get(entry.id)?.private === true;
            if (isHomeListing(entry)) {
              home.push({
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
        const formats = reconcileHomeListings(next, home, "update");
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
              .map((entry) => ({
                scope: name,
                entry,
                legacyFormat: formats.get(name)?.get(entry.id),
              })),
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
    homePrefixes: () =>
      [...scopes].flatMap(([scope, entries]) =>
        [...entries.values()]
          .filter(isLegacyHomePrefix)
          .map((entry) => ({ scope, entry: copy(entry) })),
      ),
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
