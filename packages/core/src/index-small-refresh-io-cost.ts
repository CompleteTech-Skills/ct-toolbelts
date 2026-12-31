import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { CATEGORIES, checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type IndexFile,
  type ScopeReplacement,
} from "./local-index.ts";

export const DEFAULT_LARGE_ENTRY_COUNT = 10_000;
export const DEFAULT_SCOPE_COUNT = 10;

export type IndexFileIoMetrics = {
  readCount: number;
  replaceCount: number;
  lockCount: number;
  bytesRead: number;
  bytesWritten: number;
  /** Cumulative UTF-8 bytes read and written across measured operations. */
  cumulativeBytes: number;
  /** UTF-8 byte length of the last successfully observed file text. */
  lastStoredBytes: number;
};

export type MeteredIndexFile = {
  file: IndexFile;
  metrics(): IndexFileIoMetrics;
  reset(): void;
};

export type SmallRefreshFixtureOptions = {
  /** Total initial entries across all scopes. Defaults to 10,000. */
  entryCount?: number;
  /** Number of initial scopes to populate (minimum 4). Defaults to 10. */
  scopeCount?: number;
};

export type SmallRefreshFixture = {
  initialScopes: ScopeReplacement[];
  replacements: ScopeReplacement[];
};

export type RefreshCorrectionSummary = {
  initialScopes: number;
  initialRecordCount: number;
  initialStoredBytes: number;
  unchangedScopeCount: number;
  changedScopeCount: number;
  replacementCount: number;
  changedRecordCount: number;
  addedRecordCount: number;
  updatedRecordCount: number;
  deletedRecordCount: number;
  privateOverlapIdCount: number;
};

export type RefreshStrategyMeasurement = {
  strategy: "separate-replaceScope" | "batched-replaceScopes";
  io: IndexFileIoMetrics;
  /** Final UTF-8 bytes stored in the underlying IndexFile after publish. */
  finalStoredBytes: number;
  /** Count of saved records present in the final stored JSON payload. */
  finalStoredRecordCount: number;
  reopenedVisibleCount: number;
  reopenedShareableCount: number;
};

export type RefreshIoSavings = {
  readCount: number;
  replaceCount: number;
  lockCount: number;
  bytesRead: number;
  bytesWritten: number;
  cumulativeBytes: number;
};

export type SmallRefreshIoComparison = {
  correction: RefreshCorrectionSummary;
  separate: RefreshStrategyMeasurement;
  batched: RefreshStrategyMeasurement;
  /** separate minus batched metrics; positive values favor replaceScopes. */
  savings: RefreshIoSavings;
  visibleEntriesMatch: boolean;
  shareableEntriesMatch: boolean;
  finalStoredBytesMatch: boolean;
  privateOverlapProtected: boolean;
};

export type CompareSmallRefreshIoOptions = {
  initialScopes: readonly ScopeReplacement[];
  replacements: readonly ScopeReplacement[];
  /** Optional custom file factory for isolated runs; defaults to in-memory files. */
  createBackingFile?: (label: "separate" | "batched") => IndexFile;
};

function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function assertValidScopeList(
  list: readonly ScopeReplacement[],
  label: string,
): { scope: string; entries: IndexEntry[] }[] {
  if (!Array.isArray(list)) {
    throw new TypeError(`${label} must be an array`);
  }
  const seen = new Set<string>();
  const validated: { scope: string; entries: IndexEntry[] }[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError(`${label} item must be an object`);
    }
    if (typeof item.scope !== "string" || item.scope.trim().length === 0) {
      throw new TypeError(`${label} scope must be a non-empty string`);
    }
    if (seen.has(item.scope)) {
      throw new TypeError(`duplicate scope in ${label}: ${item.scope}`);
    }
    if (!Array.isArray(item.entries)) {
      throw new TypeError(`${label} entries must be an array`);
    }
    seen.add(item.scope);
    validated.push({
      scope: item.scope,
      entries: item.entries.map((entry: IndexEntry) => checkIndexEntry(entry)),
    });
  }
  return validated;
}

function countStoredRecords(text: string | undefined): number {
  if (text === undefined) return 0;
  try {
    const parsed: unknown = JSON.parse(text);
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return 0;
    }
    const records = (parsed as { records?: unknown }).records;
    return Array.isArray(records) ? records.length : 0;
  } catch {
    return 0;
  }
}

/**
 * Wrap an IndexFile to count read/replace/lock calls and actual UTF-8 bytes
 * transferred. Optional `withLock` is preserved only when the base file has it.
 */
export function createMeteredIndexFile(base: IndexFile): MeteredIndexFile {
  if (
    base === null ||
    typeof base !== "object" ||
    typeof base.read !== "function" ||
    typeof base.replace !== "function"
  ) {
    throw new TypeError("base must be an IndexFile with read() and replace()");
  }

  let readCount = 0;
  let replaceCount = 0;
  let lockCount = 0;
  let bytesRead = 0;
  let bytesWritten = 0;
  let lastStoredBytes = 0;

  const file: IndexFile = {
    async read() {
      readCount += 1;
      const text = await base.read();
      const bytes = text === undefined ? 0 : utf8ByteLength(text);
      bytesRead += bytes;
      lastStoredBytes = bytes;
      return text;
    },
    async replace(text: string) {
      replaceCount += 1;
      const bytes = utf8ByteLength(text);
      await base.replace(text);
      bytesWritten += bytes;
      lastStoredBytes = bytes;
    },
  };

  if (base.withLock) {
    const baseWithLock = base.withLock.bind(base);
    file.withLock = async <T>(operation: () => Promise<T>): Promise<T> => {
      lockCount += 1;
      return baseWithLock(operation);
    };
  }

  return {
    file,
    metrics(): IndexFileIoMetrics {
      return {
        readCount,
        replaceCount,
        lockCount,
        bytesRead,
        bytesWritten,
        cumulativeBytes: bytesRead + bytesWritten,
        lastStoredBytes,
      };
    },
    reset(): void {
      readCount = 0;
      replaceCount = 0;
      lockCount = 0;
      bytesRead = 0;
      bytesWritten = 0;
    },
  };
}

function createMemoryIndexFile(initialText?: string): IndexFile {
  let content = initialText;
  let lockTail: Promise<void> = Promise.resolve();
  return {
    async read() {
      return content;
    },
    async replace(text: string) {
      content = text;
    },
    async withLock<T>(operation: () => Promise<T>): Promise<T> {
      const previous = lockTail;
      let release!: () => void;
      lockTail = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      try {
        return await operation();
      } finally {
        release();
      }
    },
  };
}

function buildSyntheticEntry(
  id: string,
  version: string,
  index: number,
  isPrivate: boolean,
  note: string,
): IndexEntry {
  const kind = (["tool", "skill", "belt"] as const)[index % 3]!;
  const category = CATEGORIES[index % CATEGORIES.length]!;
  return checkIndexEntry({
    id,
    name: `Synthetic ${kind} ${index}`,
    description: `Synthetic fixture entry ${index} — ${note}`,
    version,
    kind: { value: kind, origin: "stated" },
    category: { value: category, origin: "stated" },
    sources: {
      value: [isPrivate ? "synthetic-private" : "synthetic-public"],
      origin: "stated",
    },
    sourceTags: [isPrivate ? "private" : "public", "small-refresh-io"],
    private: isPrivate,
    mayBeSaved: true,
  });
}

/**
 * Create a deterministic synthetic fixture with unchanged scopes, a small
 * update, an addition, a deletion, and a private/public cross-scope overlap.
 */
export function createSmallRefreshFixture(
  options: SmallRefreshFixtureOptions = {},
): SmallRefreshFixture {
  const entryCount = options.entryCount ?? DEFAULT_LARGE_ENTRY_COUNT;
  const scopeCount = options.scopeCount ?? DEFAULT_SCOPE_COUNT;

  if (!Number.isInteger(entryCount) || entryCount < 4) {
    throw new RangeError("entryCount must be an integer >= 4");
  }
  if (!Number.isInteger(scopeCount) || scopeCount < 4) {
    throw new RangeError("scopeCount must be an integer >= 4");
  }
  if (scopeCount > entryCount) {
    throw new RangeError("scopeCount cannot exceed entryCount");
  }

  const scopeNames = Array.from(
    { length: scopeCount },
    (_, i) => `synthetic:scope-${String(i).padStart(2, "0")}`,
  );
  const buckets = new Map<string, IndexEntry[]>();
  for (const name of scopeNames) {
    buckets.set(name, []);
  }

  for (let i = 0; i < entryCount; i++) {
    const scope = scopeNames[i % scopeCount]!;
    const padded = String(i).padStart(5, "0");
    const entry = buildSyntheticEntry(
      `entry:refresh-${padded}`,
      "1.0.0",
      i,
      false,
      "baseline café data",
    );
    buckets.get(scope)!.push(entry);
  }

  const initialScopes: ScopeReplacement[] = scopeNames.map((scope) => ({
    scope,
    entries: buckets.get(scope)!,
  }));

  // Replace 3 scopes so at least 1 (typically 7 of 10) remains unchanged:
  // - scope-00: update the first entry (version bump + non-ASCII note)
  // - scope-01: add a new synthetic entry and publish a private copy of an entry
  //             that lives as public in the unchanged last scope (private overlap)
  // - scope-02: delete the first entry
  const scope0 = scopeNames[0]!;
  const scope1 = scopeNames[1]!;
  const scope2 = scopeNames[2]!;
  const unchangedOverlapSource = buckets.get(scopeNames[scopeCount - 1]!)![0]!;

  const scope0Updated = [...buckets.get(scope0)!];
  scope0Updated[0] = buildSyntheticEntry(
    scope0Updated[0]!.id,
    "1.1.0",
    0,
    false,
    "corrected café metadata",
  );

  const scope1Added = [
    ...buckets.get(scope1)!,
    buildSyntheticEntry(
      `entry:refresh-added`,
      "1.0.0",
      entryCount + 1,
      false,
      "newly added entry",
    ),
    buildSyntheticEntry(
      unchangedOverlapSource.id,
      unchangedOverlapSource.version ?? "1.0.0",
      entryCount + 2,
      true,
      "private overlap copy",
    ),
  ];

  const scope2Deleted = buckets.get(scope2)!.slice(1);

  const replacements: ScopeReplacement[] = [
    { scope: scope0, entries: scope0Updated },
    { scope: scope1, entries: scope1Added },
    { scope: scope2, entries: scope2Deleted },
  ];

  return { initialScopes, replacements };
}

function summarizeCorrections(
  initialScopes: readonly { scope: string; entries: IndexEntry[] }[],
  replacements: readonly { scope: string; entries: IndexEntry[] }[],
  initialStoredBytes: number,
  initialRecordCount: number,
): { summary: RefreshCorrectionSummary; privateOverlapIds: Set<string> } {
  const initialByScope = new Map<string, Map<string, IndexEntry>>();
  const scopesById = new Map<string, Set<string>>();
  const privateIds = new Set<string>();

  const trackEntry = (scope: string, entry: IndexEntry) => {
    let scopeSet = scopesById.get(entry.id);
    if (!scopeSet) scopesById.set(entry.id, (scopeSet = new Set()));
    scopeSet.add(scope);
    if (entry.private) privateIds.add(entry.id);
  };

  for (const { scope, entries } of initialScopes) {
    const map = new Map<string, IndexEntry>();
    for (const entry of entries) {
      map.set(entry.id, entry);
      trackEntry(scope, entry);
    }
    initialByScope.set(scope, map);
  }

  let addedRecordCount = 0;
  let updatedRecordCount = 0;
  let deletedRecordCount = 0;
  let changedScopeCount = 0;
  const replacedScopeNames = new Set<string>();

  for (const { scope, entries } of replacements) {
    replacedScopeNames.add(scope);
    const before = initialByScope.get(scope) ?? new Map<string, IndexEntry>();
    const after = new Map<string, IndexEntry>();
    for (const entry of entries) {
      after.set(entry.id, entry);
      trackEntry(scope, entry);
    }

    let scopeDelta = 0;
    for (const [id, entry] of after) {
      const prior = before.get(id);
      if (!prior) {
        addedRecordCount += 1;
        scopeDelta += 1;
      } else if (!isDeepStrictEqual(prior, entry)) {
        updatedRecordCount += 1;
        scopeDelta += 1;
      }
    }
    for (const id of before.keys()) {
      if (!after.has(id)) {
        deletedRecordCount += 1;
        scopeDelta += 1;
      }
    }
    if (scopeDelta > 0) changedScopeCount += 1;
  }

  const unchangedScopeCount = initialScopes.filter(
    (item) => !replacedScopeNames.has(item.scope),
  ).length;

  const privateOverlapIds = new Set<string>();
  for (const id of privateIds) {
    if ((scopesById.get(id)?.size ?? 0) > 1) {
      privateOverlapIds.add(id);
    }
  }

  return {
    summary: {
      initialScopes: initialScopes.length,
      initialRecordCount,
      initialStoredBytes,
      unchangedScopeCount,
      changedScopeCount,
      replacementCount: replacements.length,
      changedRecordCount:
        addedRecordCount + updatedRecordCount + deletedRecordCount,
      addedRecordCount,
      updatedRecordCount,
      deletedRecordCount,
      privateOverlapIdCount: privateOverlapIds.size,
    },
    privateOverlapIds,
  };
}

function arePrivateOverlapsProtected(
  visible: readonly IndexEntry[],
  shareable: readonly IndexEntry[],
  privateOverlapIds: ReadonlySet<string>,
): boolean {
  const shareableIds = new Set(shareable.map((entry) => entry.id));
  const visibleById = new Map(visible.map((entry) => [entry.id, entry]));
  for (const id of privateOverlapIds) {
    const entry = visibleById.get(id);
    if (entry && !entry.private) return false;
    if (shareableIds.has(id)) return false;
  }
  return true;
}

/**
 * Measure and compare separate replaceScope calls against a single batched
 * replaceScopes call for the same corrections, then reopen both results and
 * verify identical visible and shareable entries.
 */
export async function compareSmallRefreshIoCost(
  options: CompareSmallRefreshIoOptions,
): Promise<SmallRefreshIoComparison> {
  if (
    options === null ||
    typeof options !== "object" ||
    Array.isArray(options)
  ) {
    throw new TypeError("options must be an object");
  }

  const initialScopes = assertValidScopeList(
    options.initialScopes,
    "initialScopes",
  );
  const replacements = assertValidScopeList(
    options.replacements,
    "replacements",
  );

  // Seed once to obtain the canonical initial UTF-8 payload.
  const seedFile = createMemoryIndexFile();
  const seedIndex = await openLocalIndex(seedFile);
  if (initialScopes.length > 0) {
    await seedIndex.replaceScopes(initialScopes);
  }
  const seedText = await seedFile.read();
  const initialStoredBytes =
    seedText === undefined ? 0 : utf8ByteLength(seedText);
  const initialRecordCount = countStoredRecords(seedText);

  const createBacking =
    options.createBackingFile ?? (() => createMemoryIndexFile());
  const separateBacking = createBacking("separate");
  const batchedBacking = createBacking("batched");
  if (seedText !== undefined) {
    await separateBacking.replace(seedText);
    await batchedBacking.replace(seedText);
  }

  const separateMetered = createMeteredIndexFile(separateBacking);
  const batchedMetered = createMeteredIndexFile(batchedBacking);

  const separateIndex = await openLocalIndex(separateMetered.file);
  const batchedIndex = await openLocalIndex(batchedMetered.file);

  // Measure only the publication traffic for the correction phase.
  separateMetered.reset();
  batchedMetered.reset();

  for (const replacement of replacements) {
    await separateIndex.replaceScope(replacement.scope, replacement.entries);
  }
  const separateIo = separateMetered.metrics();

  await batchedIndex.replaceScopes(replacements);
  const batchedIo = batchedMetered.metrics();

  const separateFinalText = await separateBacking.read();
  const batchedFinalText = await batchedBacking.read();

  const separateReopened = await openLocalIndex(separateBacking);
  const batchedReopened = await openLocalIndex(batchedBacking);

  const separateVisible = separateReopened.all();
  const batchedVisible = batchedReopened.all();
  const separateShareable = separateReopened.shareable();
  const batchedShareable = batchedReopened.shareable();

  const { summary: correction, privateOverlapIds } = summarizeCorrections(
    initialScopes,
    replacements,
    initialStoredBytes,
    initialRecordCount,
  );

  const separateFinalBytes =
    separateFinalText === undefined ? 0 : utf8ByteLength(separateFinalText);
  const batchedFinalBytes =
    batchedFinalText === undefined ? 0 : utf8ByteLength(batchedFinalText);

  return {
    correction,
    separate: {
      strategy: "separate-replaceScope",
      io: separateIo,
      finalStoredBytes: separateFinalBytes,
      finalStoredRecordCount: countStoredRecords(separateFinalText),
      reopenedVisibleCount: separateVisible.length,
      reopenedShareableCount: separateShareable.length,
    },
    batched: {
      strategy: "batched-replaceScopes",
      io: batchedIo,
      finalStoredBytes: batchedFinalBytes,
      finalStoredRecordCount: countStoredRecords(batchedFinalText),
      reopenedVisibleCount: batchedVisible.length,
      reopenedShareableCount: batchedShareable.length,
    },
    savings: {
      readCount: separateIo.readCount - batchedIo.readCount,
      replaceCount: separateIo.replaceCount - batchedIo.replaceCount,
      lockCount: separateIo.lockCount - batchedIo.lockCount,
      bytesRead: separateIo.bytesRead - batchedIo.bytesRead,
      bytesWritten: separateIo.bytesWritten - batchedIo.bytesWritten,
      cumulativeBytes: separateIo.cumulativeBytes - batchedIo.cumulativeBytes,
    },
    visibleEntriesMatch: isDeepStrictEqual(separateVisible, batchedVisible),
    shareableEntriesMatch: isDeepStrictEqual(
      separateShareable,
      batchedShareable,
    ),
    finalStoredBytesMatch: separateFinalBytes === batchedFinalBytes,
    privateOverlapProtected:
      arePrivateOverlapsProtected(
        separateVisible,
        separateShareable,
        privateOverlapIds,
      ) &&
      arePrivateOverlapsProtected(
        batchedVisible,
        batchedShareable,
        privateOverlapIds,
      ),
  };
}

/**
 * Convenience runner that executes the comparison against real temporary
 * nodeIndexFile instances on disk and removes the temporary folder afterward.
 */
export async function runSmallRefreshIoCostWithTempFiles(
  options: SmallRefreshFixtureOptions = {},
): Promise<SmallRefreshIoComparison> {
  const fixture = createSmallRefreshFixture(options);
  const root = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "ct-index-small-refresh-io-"),
  );
  try {
    return await compareSmallRefreshIoCost({
      initialScopes: fixture.initialScopes,
      replacements: fixture.replacements,
      createBackingFile: (label) =>
        nodeIndexFile(path.join(root, `${label}.json`)),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
