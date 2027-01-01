import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type IndexEntry,
} from "./index-entry.ts";
import { searchIndex, type IndexQuery } from "./index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type LocalIndex,
  type ScopeReplacement,
} from "./local-index.ts";

export const DEFAULT_REBUILD_ENTRY_COUNT = 10_000;

export type NamedIndexQuery = {
  label: string;
  query: IndexQuery;
};

export type IndexEntryCounts = {
  total: number;
  scopeCount: number;
  privateCount: number;
  shareableCount: number;
  byKind: {
    tool: number;
    skill: number;
    belt: number;
  };
};

export type PhaseMeasurement = {
  elapsedMs: number;
  storedBytes: number;
  counts: IndexEntryCounts;
};

export type ReconstructionMeasurement = PhaseMeasurement & {
  deletedPreviousFile: boolean;
};

export type QueryMeasurement = {
  label: string;
  elapsedMs: number;
  totalHits: number;
  hiddenTotal: number;
  orderedHitIds: string[];
};

export type QuerySetMeasurement = {
  totalElapsedMs: number;
  results: QueryMeasurement[];
};

export type QueryHitDifference = {
  label: string;
  beforeTotalHits: number;
  afterTotalHits: number;
  beforeHiddenTotal: number;
  afterHiddenTotal: number;
  beforeOrderedHitIds: string[];
  afterOrderedHitIds: string[];
};

export type IndexRebuildCostBreakdown = {
  initialCreation: PhaseMeasurement;
  reopening: PhaseMeasurement;
  querySet: QuerySetMeasurement;
  reconstruction: ReconstructionMeasurement;
  reconstructedReopening: PhaseMeasurement;
  reconstructedQuerySet: QuerySetMeasurement;
  sameStoredBytes: boolean;
  sameCounts: boolean;
  allQueriesMatch: boolean;
  queryDifferences: QueryHitDifference[];
};

export type MeasureIndexRebuildCostOptions = {
  entryCount?: number;
  scopes?: readonly ScopeReplacement[];
  queries?: readonly NamedIndexQuery[];
  clock?: () => number;
};

const KINDS = ["tool", "skill", "belt"] as const;
const SCOPES = [
  "synthetic:tools",
  "synthetic:skills",
  "synthetic:belts",
] as const;
const TASK_VERBS = [
  "search",
  "check",
  "measure",
  "summarize",
  "build",
] as const;
const TASK_OBJECTS = [
  "local index entries",
  "release notes",
  "project files",
  "test results",
  "tool metadata",
] as const;
const USE_CASES = [
  "offline lookup",
  "workspace audit",
  "catalog refresh",
  "rebuild check",
] as const;

export const DEFAULT_REBUILD_QUERIES: readonly NamedIndexQuery[] = [
  {
    label: "text-token",
    query: { text: "rebuildprobe", limit: 20 },
  },
  {
    label: "kind-tool",
    query: { filters: { kind: "tool" }, limit: 20 },
  },
  {
    label: "kind-skill-category",
    query: {
      filters: { kind: "skill", category: "testing-and-quality" },
      limit: 20,
    },
  },
  {
    label: "kind-belt-task",
    query: {
      text: "catalog",
      filters: { kind: "belt", task: "measure" },
      limit: 20,
    },
  },
  {
    label: "use-case-offline",
    query: {
      text: "index",
      filters: { useCase: "offline lookup" },
      limit: 20,
    },
  },
];

function syntheticCategory(index: number): Category {
  return CATEGORIES[index % CATEGORIES.length]!;
}

/** Build a deterministic mix of tools, skills, and belts across known scopes. */
export function createSyntheticRebuildFixture(
  entryCount: number = DEFAULT_REBUILD_ENTRY_COUNT,
): ScopeReplacement[] {
  if (!Number.isInteger(entryCount) || entryCount < 1) {
    throw new RangeError("entryCount must be a positive integer");
  }

  const buckets = new Map<string, IndexEntry[]>();
  for (const scope of SCOPES) {
    buckets.set(scope, []);
  }

  for (let i = 0; i < entryCount; i++) {
    const kind = KINDS[i % KINDS.length]!;
    const scope = SCOPES[i % SCOPES.length]!;
    const padded = String(i).padStart(5, "0");
    const id = `${kind}:rebuild-${padded}`;
    const category = syntheticCategory(i);
    const verb = TASK_VERBS[i % TASK_VERBS.length]!;
    const object = TASK_OBJECTS[i % TASK_OBJECTS.length]!;
    const useCase = USE_CASES[i % USE_CASES.length]!;
    const isPrivate = i % 10 === 0;

    const entry = checkIndexEntry({
      id,
      name: `Rebuildprobe ${kind} ${padded}`,
      description: `Synthetic ${kind} fixture entry ${i} for offline index rebuild measurement`,
      version: "1.0.0",
      kind: { value: kind, origin: "stated" },
      category: { value: category, origin: "stated" },
      tasks: {
        value: [{ verb, object }],
        origin: "worked-out",
      },
      useCases: {
        value: [useCase],
        origin: "stated",
      },
      sources: {
        value: [isPrivate ? "synthetic-private" : "synthetic-public"],
        origin: "stated",
      },
      sourceTags: [isPrivate ? "private" : "public", "rebuild-fixture"],
      private: isPrivate,
      mayBeSaved: true,
    });

    buckets.get(scope)!.push(entry);
  }

  return SCOPES.filter((scope) => buckets.get(scope)!.length > 0).map(
    (scope) => ({
      scope,
      entries: buckets.get(scope)!,
    }),
  );
}

function countEntries(index: LocalIndex, scopeCount: number): IndexEntryCounts {
  const entries = index.all();
  const byKind = { tool: 0, skill: 0, belt: 0 };
  let privateCount = 0;
  for (const entry of entries) {
    byKind[entry.kind.value] += 1;
    if (entry.private) privateCount += 1;
  }
  return {
    total: entries.length,
    scopeCount,
    privateCount,
    shareableCount: index.shareable().length,
    byKind,
  };
}

async function fileBytes(filename: string): Promise<number> {
  const info = await stat(filename);
  return info.size;
}

async function fileExists(filename: string): Promise<boolean> {
  try {
    await stat(filename);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function runQuerySet(
  entries: readonly IndexEntry[],
  queries: readonly NamedIndexQuery[],
  clock: () => number,
): QuerySetMeasurement {
  const results: QueryMeasurement[] = [];
  let totalElapsedMs = 0;

  for (const item of queries) {
    const start = clock();
    const result = searchIndex(entries, item.query);
    const end = clock();
    const elapsedMs = end - start;
    totalElapsedMs += elapsedMs;
    results.push({
      label: item.label,
      elapsedMs,
      totalHits: result.total,
      hiddenTotal: result.hidden.total,
      orderedHitIds: result.hits.map((hit) => hit.id),
    });
  }

  return { totalElapsedMs, results };
}

function sameStringList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function compareQuerySets(
  before: QuerySetMeasurement,
  after: QuerySetMeasurement,
): QueryHitDifference[] {
  const differences: QueryHitDifference[] = [];
  for (let i = 0; i < before.results.length; i++) {
    const first = before.results[i]!;
    const second = after.results[i]!;
    if (
      first.totalHits !== second.totalHits ||
      first.hiddenTotal !== second.hiddenTotal ||
      !sameStringList(first.orderedHitIds, second.orderedHitIds)
    ) {
      differences.push({
        label: first.label,
        beforeTotalHits: first.totalHits,
        afterTotalHits: second.totalHits,
        beforeHiddenTotal: first.hiddenTotal,
        afterHiddenTotal: second.hiddenTotal,
        beforeOrderedHitIds: [...first.orderedHitIds],
        afterOrderedHitIds: [...second.orderedHitIds],
      });
    }
  }
  return differences;
}

function sameCounts(a: IndexEntryCounts, b: IndexEntryCounts): boolean {
  return (
    a.total === b.total &&
    a.scopeCount === b.scopeCount &&
    a.privateCount === b.privateCount &&
    a.shareableCount === b.shareableCount &&
    a.byKind.tool === b.byKind.tool &&
    a.byKind.skill === b.byKind.skill &&
    a.byKind.belt === b.byKind.belt
  );
}

/**
 * Measure creating, reopening, querying, deleting, and reconstructing the
 * real file-backed local index using synthetic inputs in a temporary directory.
 */
export async function measureIndexRebuildCost(
  options: MeasureIndexRebuildCostOptions = {},
): Promise<IndexRebuildCostBreakdown> {
  const clock = options.clock ?? (() => performance.now());
  if (typeof clock !== "function") {
    throw new TypeError("clock must be a function");
  }

  const scopes =
    options.scopes ??
    createSyntheticRebuildFixture(
      options.entryCount ?? DEFAULT_REBUILD_ENTRY_COUNT,
    );
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new TypeError("scopes must be a non-empty array");
  }

  const queries = options.queries ?? DEFAULT_REBUILD_QUERIES;
  if (!Array.isArray(queries) || queries.length === 0) {
    throw new TypeError("queries must be a non-empty array");
  }

  const root = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "ct-index-rebuild-cost-"),
  );
  const filename = path.join(root, "local-index.json");

  try {
    const scopeCount = scopes.length;

    const createStart = clock();
    let created: LocalIndex | undefined = await openLocalIndex(
      nodeIndexFile(filename),
    );
    await created.replaceScopes(scopes);
    const createEnd = clock();
    const initialCreation: PhaseMeasurement = {
      elapsedMs: createEnd - createStart,
      storedBytes: await fileBytes(filename),
      counts: countEntries(created, scopeCount),
    };
    created = undefined;

    const reopenStart = clock();
    const reopened = await openLocalIndex(nodeIndexFile(filename));
    const reopenEnd = clock();
    const reopening: PhaseMeasurement = {
      elapsedMs: reopenEnd - reopenStart,
      storedBytes: await fileBytes(filename),
      counts: countEntries(reopened, scopeCount),
    };

    const querySet = runQuerySet(reopened.all(), queries, clock);

    await rm(filename, { force: true });
    const deletedPreviousFile = !(await fileExists(filename));

    const rebuildStart = clock();
    let rebuilt: LocalIndex | undefined = await openLocalIndex(
      nodeIndexFile(filename),
    );
    await rebuilt.replaceScopes(scopes);
    const rebuildEnd = clock();
    const reconstruction: ReconstructionMeasurement = {
      deletedPreviousFile,
      elapsedMs: rebuildEnd - rebuildStart,
      storedBytes: await fileBytes(filename),
      counts: countEntries(rebuilt, scopeCount),
    };
    rebuilt = undefined;

    const rebuiltReopenStart = clock();
    const rebuiltReopened = await openLocalIndex(nodeIndexFile(filename));
    const rebuiltReopenEnd = clock();
    const reconstructedReopening: PhaseMeasurement = {
      elapsedMs: rebuiltReopenEnd - rebuiltReopenStart,
      storedBytes: await fileBytes(filename),
      counts: countEntries(rebuiltReopened, scopeCount),
    };

    const reconstructedQuerySet = runQuerySet(
      rebuiltReopened.all(),
      queries,
      clock,
    );

    const queryDifferences = compareQuerySets(querySet, reconstructedQuerySet);

    return {
      initialCreation,
      reopening,
      querySet,
      reconstruction,
      reconstructedReopening,
      reconstructedQuerySet,
      sameStoredBytes:
        initialCreation.storedBytes === reconstruction.storedBytes,
      sameCounts: sameCounts(initialCreation.counts, reconstruction.counts),
      allQueriesMatch: queryDifferences.length === 0,
      queryDifferences,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
