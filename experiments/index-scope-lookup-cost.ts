import { deepStrictEqual } from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type IndexEntry,
} from "../packages/core/src/index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type LocalIndex,
  type ScopeReplacement,
} from "../packages/core/src/local-index.ts";

export const DEFAULT_ENTRY_COUNT = 10_000;
export const DEFAULT_SCOPE_COUNTS = [1, 4, 16, 64] as const;
export const DEFAULT_BATCH_SIZE = 200;
export const DEFAULT_SHARED_COPY_COUNT = 100;

const ENTRY_KINDS = ["skill", "belt", "tool"] as const;

export type ScopeLookupCostOptions = {
  entryCount?: number;
  scopeCounts?: readonly number[];
  batchSize?: number;
  sharedCopyCount?: number;
  clock?: () => number;
};

export type LookupBatchMeasurement = {
  lookups: number;
  hits: number;
  totalMs: number;
  meanMs: number;
};

export type LookupPhaseResult = {
  metadataVerified: true;
  present: LookupBatchMeasurement;
  missing: LookupBatchMeasurement;
  excludedScope: LookupBatchMeasurement;
};

export type ScopeStageResult = {
  scopeCount: number;
  distinctEntries: number;
  sharedCopyCount: number;
  persistedRecordCount: number;
  persistedUtf8Bytes: number;
  reopenedPersistedUtf8Bytes: number;
  sharedOutsideScopeChecked: number;
  metadataVerified: true;
  initial: LookupPhaseResult;
  reopened: LookupPhaseResult;
};

export type ScopeLookupCostReport = {
  entryCount: number;
  scopeCounts: number[];
  batchSize: number;
  sharedCopyCountRequested: number;
  stages: ScopeStageResult[];
};

export type ExcludedScopeLookup = {
  scope: string;
  id: string;
};

export type ScopedCorpusFixture = {
  scopeCount: number;
  distinctEntryCount: number;
  sharedCopyCount: number;
  persistedRecordCount: number;
  replacements: ScopeReplacement[];
  primaryScopeById: Map<string, string>;
  sharedEntryIds: string[];
  nonSharedEntryIds: string[];
  expectedGet: Map<string, IndexEntry>;
  expectedOutsidePrimary: Map<string, IndexEntry>;
};

function scopeNameFor(index: number): string {
  return `scope-${String(index).padStart(3, "0")}`;
}

function makeBaseEntry(number: number, primaryScope: string): IndexEntry {
  const kind = ENTRY_KINDS[number % ENTRY_KINDS.length]!;
  const category: Category = CATEGORIES[number % CATEGORIES.length]!;
  const padded = String(number).padStart(5, "0");
  return checkIndexEntry({
    id: `${kind}:lookup-${padded}`,
    name: `Lookup Fixture Entry ${padded}`,
    description: `Deterministic ${kind} entry ${padded} assigned to ${primaryScope}.`,
    version: "1.0.0",
    kind: { value: kind, origin: "stated" },
    category: { value: category, origin: "stated" },
    tasks: {
      value: [{ verb: "lookup", object: `${kind} entry ${padded}` }],
      origin: "stated",
    },
    provider: { value: `provider-${number % 7}`, origin: "stated" },
    sources: { value: [`synthetic:${primaryScope}`], origin: "stated" },
    sourceTags: [kind, "scope-lookup-fixture"],
    private: number % 20 === 0,
    mayBeSaved: true,
  });
}

function makeSharedCopy(base: IndexEntry, secondaryScope: string): IndexEntry {
  return checkIndexEntry({
    ...structuredClone(base),
    sources: {
      value: [`synthetic:shared:${secondaryScope}`],
      origin: "stated",
    },
  });
}

function expectedMergedEntry(copies: readonly IndexEntry[]): IndexEntry {
  const merged = structuredClone(copies[0]!);
  const sources = new Set<string>();
  let isPrivate = false;
  for (const entry of copies) {
    isPrivate ||= entry.private;
    for (const source of entry.sources.value) sources.add(source);
    for (const key of Object.keys(entry) as (keyof IndexEntry)[]) {
      if (
        key === "id" ||
        key === "private" ||
        key === "mayBeSaved" ||
        key === "sources"
      )
        continue;
      const value = entry[key];
      if (value !== undefined) {
        (merged as unknown as Record<string, unknown>)[key] =
          structuredClone(value);
      }
    }
  }
  merged.sources = {
    value: [...sources].slice(0, 20),
    origin: copies.at(-1)!.sources.origin,
  };
  merged.private = isPrivate;
  merged.mayBeSaved = copies.some((entry) => entry.mayBeSaved);
  return merged;
}

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

function validateCorpusCounts(
  entryCount: number,
  scopeCount: number,
  sharedCopyCount: number,
): void {
  assertPositiveInt(entryCount, "entryCount");
  assertPositiveInt(scopeCount, "scopeCount");
  if (scopeCount > entryCount) {
    throw new RangeError("scopeCount must not exceed entryCount");
  }
  if (!Number.isSafeInteger(sharedCopyCount) || sharedCopyCount < 0) {
    throw new RangeError("sharedCopyCount must be a non-negative safe integer");
  }
  if (sharedCopyCount > entryCount) {
    throw new RangeError("sharedCopyCount must not exceed entryCount");
  }
  if (scopeCount > 1 && sharedCopyCount === entryCount) {
    throw new RangeError(
      "sharedCopyCount must leave an unshared entry for excluded-scope lookups",
    );
  }
}

/**
 * Distribute `entryCount` distinct synthetic entries across `scopeCount` populated scopes.
 * When `scopeCount > 1`, `sharedCopyCount` entries receive a second copy in an
 * adjacent scope. At least one entry stays unshared for excluded-scope lookups.
 */
export function buildScopedCorpus(
  entryCount: number,
  scopeCount: number,
  sharedCopyCount: number,
): ScopedCorpusFixture {
  validateCorpusCounts(entryCount, scopeCount, sharedCopyCount);

  const buckets: IndexEntry[][] = Array.from({ length: scopeCount }, () => []);
  const primaryScopeById = new Map<string, string>();
  const copiesById = new Map<string, { scope: string; entry: IndexEntry }[]>();
  const effectiveShared = scopeCount > 1 ? sharedCopyCount : 0;
  const sharedEntryIds: string[] = [];
  const nonSharedEntryIds: string[] = [];

  for (let number = 0; number < entryCount; number++) {
    const primaryIndex = number % scopeCount;
    const primaryScope = scopeNameFor(primaryIndex);
    const entry = makeBaseEntry(number, primaryScope);
    buckets[primaryIndex]!.push(entry);
    primaryScopeById.set(entry.id, primaryScope);

    const copies = [{ scope: primaryScope, entry }];
    if (effectiveShared > 0 && sharedEntryIds.length < effectiveShared) {
      const secondaryIndex = (primaryIndex + 1) % scopeCount;
      const secondaryScope = scopeNameFor(secondaryIndex);
      const copy = makeSharedCopy(entry, secondaryScope);
      buckets[secondaryIndex]!.push(copy);
      copies.push({ scope: secondaryScope, entry: copy });
      sharedEntryIds.push(entry.id);
    } else {
      nonSharedEntryIds.push(entry.id);
    }
    copiesById.set(entry.id, copies);
  }

  // Build expected merged results following local-index scope iteration order.
  const expectedGet = new Map<string, IndexEntry>();
  const expectedOutsidePrimary = new Map<string, IndexEntry>();
  const bucketOrder = new Map<string, number>();
  for (let index = 0; index < scopeCount; index++) {
    bucketOrder.set(scopeNameFor(index), index);
  }

  for (const [id, copies] of copiesById) {
    const ordered = [...copies].sort(
      (a, b) => bucketOrder.get(a.scope)! - bucketOrder.get(b.scope)!,
    );
    expectedGet.set(id, expectedMergedEntry(ordered.map((item) => item.entry)));
    const primaryScope = primaryScopeById.get(id)!;
    const outside = ordered
      .filter((item) => item.scope !== primaryScope)
      .map((item) => item.entry);
    if (outside.length > 0) {
      expectedOutsidePrimary.set(id, expectedMergedEntry(outside));
    }
  }

  const replacements: ScopeReplacement[] = buckets.map((entries, index) => ({
    scope: scopeNameFor(index),
    entries,
  }));
  const persistedRecordCount = replacements.reduce(
    (sum, item) => sum + item.entries.length,
    0,
  );

  return {
    scopeCount,
    distinctEntryCount: entryCount,
    sharedCopyCount: effectiveShared,
    persistedRecordCount,
    replacements,
    primaryScopeById,
    sharedEntryIds,
    nonSharedEntryIds,
    expectedGet,
    expectedOutsidePrimary,
  };
}

function buildPresentBatch(
  corpus: ScopedCorpusFixture,
  batchSize: number,
): string[] {
  const orderedIds = [...corpus.expectedGet.keys()];
  const sharedCount = Math.min(
    corpus.sharedEntryIds.length,
    Math.max(1, Math.floor(batchSize / 4)),
  );
  const ids: string[] = [];
  for (let i = 0; i < sharedCount && ids.length < batchSize; i++) {
    ids.push(corpus.sharedEntryIds[i]!);
  }
  let cursor = 0;
  while (ids.length < batchSize) {
    const stride = Math.max(1, Math.floor(orderedIds.length / batchSize));
    const candidate = orderedIds[(cursor * stride) % orderedIds.length]!;
    ids.push(candidate);
    cursor++;
  }
  return ids;
}

function buildMissingBatch(batchSize: number): string[] {
  return Array.from(
    { length: batchSize },
    (_, i) => `skill:missing-${String(i).padStart(5, "0")}`,
  );
}

function buildExcludedScopeBatch(
  corpus: ScopedCorpusFixture,
  batchSize: number,
): ExcludedScopeLookup[] {
  const lookups: ExcludedScopeLookup[] = [];
  const stride = Math.max(
    1,
    Math.floor(corpus.nonSharedEntryIds.length / batchSize),
  );
  for (let i = 0; i < batchSize; i++) {
    const id =
      corpus.nonSharedEntryIds[(i * stride) % corpus.nonSharedEntryIds.length]!;
    const scope = corpus.primaryScopeById.get(id)!;
    lookups.push({ scope, id });
  }
  return lookups;
}

function verifyMetadata(
  index: LocalIndex,
  corpus: ScopedCorpusFixture,
  presentBatch: readonly string[],
  missingBatch: readonly string[],
  excludedBatch: readonly ExcludedScopeLookup[],
  label: string,
): number {
  for (const id of presentBatch) {
    const actual = index.get(id);
    const expected = corpus.expectedGet.get(id);
    deepStrictEqual(
      actual,
      expected,
      `Metadata mismatch (${label}) for get(${id}) in ${corpus.scopeCount} scopes`,
    );
  }
  for (const id of missingBatch) {
    const actual = index.get(id);
    if (actual !== undefined) {
      throw new Error(
        `Expected undefined (${label}) for missing get(${id}) in ${corpus.scopeCount} scopes`,
      );
    }
  }
  for (const { scope, id } of excludedBatch) {
    const actual = index.getOutsideScope(scope, id);
    if (actual !== undefined) {
      throw new Error(
        `Expected undefined (${label}) for getOutsideScope(${scope}, ${id}) in ${corpus.scopeCount} scopes`,
      );
    }
  }
  for (const id of corpus.sharedEntryIds) {
    const primaryScope = corpus.primaryScopeById.get(id)!;
    const actual = index.getOutsideScope(primaryScope, id);
    const expected = corpus.expectedOutsidePrimary.get(id);
    deepStrictEqual(
      actual,
      expected,
      `Metadata mismatch (${label}) for shared getOutsideScope(${primaryScope}, ${id}) in ${corpus.scopeCount} scopes`,
    );
  }
  return corpus.sharedEntryIds.length;
}

function measureBatch(
  lookups: number,
  clock: () => number,
  run: () => number,
): LookupBatchMeasurement {
  const started = clock();
  const hits = run();
  const totalMs = clock() - started;
  return {
    lookups,
    hits,
    totalMs,
    meanMs: totalMs / lookups,
  };
}

function measurePhase(
  index: LocalIndex,
  corpus: ScopedCorpusFixture,
  presentBatch: readonly string[],
  missingBatch: readonly string[],
  excludedBatch: readonly ExcludedScopeLookup[],
  clock: () => number,
  label: string,
): { phase: LookupPhaseResult; sharedOutsideScopeChecked: number } {
  const sharedOutsideScopeChecked = verifyMetadata(
    index,
    corpus,
    presentBatch,
    missingBatch,
    excludedBatch,
    label,
  );
  const present = measureBatch(presentBatch.length, clock, () => {
    let hits = 0;
    for (const id of presentBatch) {
      if (index.get(id) !== undefined) hits++;
    }
    return hits;
  });
  const missing = measureBatch(missingBatch.length, clock, () => {
    let hits = 0;
    for (const id of missingBatch) {
      if (index.get(id) !== undefined) hits++;
    }
    return hits;
  });
  const excludedScope = measureBatch(excludedBatch.length, clock, () => {
    let hits = 0;
    for (const { scope, id } of excludedBatch) {
      if (index.getOutsideScope(scope, id) !== undefined) hits++;
    }
    return hits;
  });
  return {
    phase: {
      metadataVerified: true,
      present,
      missing,
      excludedScope,
    },
    sharedOutsideScopeChecked,
  };
}

function validateOptions(options: ScopeLookupCostOptions) {
  const entryCount = options.entryCount ?? DEFAULT_ENTRY_COUNT;
  const scopeCounts = [...(options.scopeCounts ?? DEFAULT_SCOPE_COUNTS)];
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const sharedCopyCount =
    options.sharedCopyCount ??
    Math.min(DEFAULT_SHARED_COPY_COUNT, entryCount - 1);
  const clock = options.clock ?? (() => performance.now());

  assertPositiveInt(batchSize, "batchSize");
  if (scopeCounts.length === 0) {
    throw new RangeError("scopeCounts must be a non-empty array");
  }
  const seen = new Set<number>();
  for (const count of scopeCounts) {
    validateCorpusCounts(entryCount, count, sharedCopyCount);
    if (seen.has(count)) {
      throw new RangeError(`duplicate scope count: ${count}`);
    }
    seen.add(count);
  }
  return { entryCount, scopeCounts, batchSize, sharedCopyCount, clock };
}

/**
 * Measure individual local index `get` and `getOutsideScope` lookup costs as
 * a fixed corpus is distributed across increasing numbers of scopes.
 */
export async function runScopeLookupCostExperiment(
  options: ScopeLookupCostOptions = {},
): Promise<ScopeLookupCostReport> {
  const { entryCount, scopeCounts, batchSize, sharedCopyCount, clock } =
    validateOptions(options);

  const base = await realpath(os.tmpdir());
  const directory = await realpath(
    await mkdtemp(path.join(base, "ct-index-scope-lookup-")),
  );
  try {
    const stages: ScopeStageResult[] = [];
    for (const scopeCount of scopeCounts) {
      const corpus = buildScopedCorpus(entryCount, scopeCount, sharedCopyCount);
      const presentBatch = buildPresentBatch(corpus, batchSize);
      const missingBatch = buildMissingBatch(batchSize);
      const excludedBatch = buildExcludedScopeBatch(corpus, batchSize);

      const filename = path.join(directory, `index-${scopeCount}-scopes.json`);
      const index = await openLocalIndex(nodeIndexFile(filename));
      await index.replaceScopes(corpus.replacements);
      const persistedUtf8Bytes = Buffer.byteLength(
        await readFile(filename, "utf8"),
        "utf8",
      );

      const initialResult = measurePhase(
        index,
        corpus,
        presentBatch,
        missingBatch,
        excludedBatch,
        clock,
        "initial",
      );

      const reopenedIndex = await openLocalIndex(nodeIndexFile(filename));
      const reopenedPersistedUtf8Bytes = Buffer.byteLength(
        await readFile(filename, "utf8"),
        "utf8",
      );
      if (reopenedPersistedUtf8Bytes !== persistedUtf8Bytes) {
        throw new Error(
          `Persisted UTF-8 bytes changed on reopen for ${scopeCount} scopes`,
        );
      }

      const reopenedResult = measurePhase(
        reopenedIndex,
        corpus,
        presentBatch,
        missingBatch,
        excludedBatch,
        clock,
        "reopened",
      );

      stages.push({
        scopeCount,
        distinctEntries: corpus.distinctEntryCount,
        sharedCopyCount: corpus.sharedCopyCount,
        persistedRecordCount: corpus.persistedRecordCount,
        persistedUtf8Bytes,
        reopenedPersistedUtf8Bytes,
        sharedOutsideScopeChecked: reopenedResult.sharedOutsideScopeChecked,
        metadataVerified: true,
        initial: initialResult.phase,
        reopened: reopenedResult.phase,
      });
      void initialResult.sharedOutsideScopeChecked;
    }

    return {
      entryCount,
      scopeCounts,
      batchSize,
      sharedCopyCountRequested: sharedCopyCount,
      stages,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function formatScopeLookupCostMarkdown(
  report: ScopeLookupCostReport,
): string {
  const lines = [
    "# Local index scope lookup cost",
    "",
    `- Corpus: ${report.entryCount} distinct entries`,
    `- Scope counts: ${report.scopeCounts.join(", ")}`,
    `- Lookup batch size: ${report.batchSize} per category`,
    `- Shared copies requested (when scope count > 1): ${report.sharedCopyCountRequested}`,
    "- Metadata verified before timings: yes (initial and reopened)",
    "",
    "| Scopes | Shared copies | Persisted records | UTF-8 bytes | Phase | Present total/mean (ms) | Missing total/mean (ms) | Excluded-scope total/mean (ms) |",
    "| ---: | ---: | ---: | ---: | --- | ---: | ---: | ---: |",
  ];
  for (const stage of report.stages) {
    for (const [phaseName, phase] of [
      ["initial", stage.initial],
      ["reopened", stage.reopened],
    ] as const) {
      lines.push(
        `| ${stage.scopeCount} | ${stage.sharedCopyCount} | ${stage.persistedRecordCount} | ${stage.persistedUtf8Bytes} | ${phaseName} | ${phase.present.totalMs.toFixed(3)} / ${phase.present.meanMs.toFixed(4)} | ${phase.missing.totalMs.toFixed(3)} / ${phase.missing.meanMs.toFixed(4)} | ${phase.excludedScope.totalMs.toFixed(3)} / ${phase.excludedScope.meanMs.toFixed(4)} |`,
      );
    }
  }
  lines.push(
    "",
    "Note: Timings reflect this single local run only and make no claims about other machines.",
  );
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const report = await runScopeLookupCostExperiment();
  process.stdout.write(formatScopeLookupCostMarkdown(report));
}

const currentFile = path.resolve(fileURLToPath(import.meta.url));
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryFile === currentFile) {
  await main();
}
