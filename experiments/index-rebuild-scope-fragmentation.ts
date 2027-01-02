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
  searchIndex,
  type IndexQuery,
} from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type ScopeReplacement,
} from "../packages/core/src/local-index.ts";

export const DEFAULT_ENTRY_COUNT = 10_000;
export const DEFAULT_SCOPE_COUNTS = [2, 10, 100, 1_000] as const;
export const DEFAULT_QUERY_REPEATS = 5;

const ENTRY_KINDS = ["skill", "tool", "belt"] as const;
const ENTRY_VERSIONS = ["1.0.0", "1.1.0", "2.0.0", "2.1.0", "3.0.0"] as const;

export type NamedIndexQuery = {
  readonly label: string;
  readonly query: IndexQuery;
};

export const DEFAULT_QUERIES: readonly NamedIndexQuery[] = [
  {
    label: "common",
    query: { text: "fragment common", limit: 20 },
  },
  {
    label: "skill-workflow",
    query: { text: "workflow", filters: { kind: "skill" }, limit: 20 },
  },
  {
    label: "belt-connector",
    query: { text: "connector", filters: { kind: "belt" }, limit: 20 },
  },
  {
    label: "tool-testing",
    query: {
      text: "index",
      filters: { kind: "tool", category: "testing-and-quality" },
      limit: 20,
    },
  },
  {
    label: "multi-term",
    query: { text: "synthetic workflow connector", limit: 20 },
  },
];

export type ScopeFragmentationOptions = {
  entryCount?: number;
  scopeCounts?: readonly number[];
  queryRepeats?: number;
  queries?: readonly NamedIndexQuery[];
  clock?: () => number;
  onTempDirectory?: (directory: string) => void;
};

export type WorkloadSummary = {
  distinctEntries: number;
  recordCount: number;
  privateCount: number;
  shareableCount: number;
  versionCounts: Record<string, number>;
};

export type FragmentedWorkload = {
  scopeCount: number;
  minScopeSize: number;
  maxScopeSize: number;
  replacements: ScopeReplacement[];
  summary: WorkloadSummary;
};

export type QueryTiming = {
  label: string;
  repeats: number;
  totalMs: number;
  meanMs: number;
  totalHits: number;
  returnedIds: string[];
};

export type ScopeFragmentationStage = {
  scopeCount: number;
  minScopeSize: number;
  maxScopeSize: number;
  distinctEntries: number;
  persistedRecordCount: number;
  privateCount: number;
  shareableCount: number;
  serializedBytes: number;
  reopenedSerializedBytes: number;
  reopenMs: number;
  collectAllMs: number;
  queryTimings: QueryTiming[];
  equivalenceVerified: true;
};

export type ScopeFragmentationReport = {
  entryCount: number;
  scopeCounts: number[];
  queryRepeats: number;
  workload: WorkloadSummary;
  stages: ScopeFragmentationStage[];
  equivalenceVerified: true;
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

function scopeNameFor(index: number): string {
  // Fixed-width names keep scope-name byte length identical across layouts.
  return `scope-${String(index).padStart(4, "0")}`;
}

function makeSyntheticEntry(number: number): IndexEntry {
  const kind = ENTRY_KINDS[number % ENTRY_KINDS.length]!;
  const version = ENTRY_VERSIONS[number % ENTRY_VERSIONS.length]!;
  const category: Category = CATEGORIES[number % CATEGORIES.length]!;
  const isPrivate = number % 5 === 0;
  const padded = String(number).padStart(5, "0");
  const topic =
    kind === "skill"
      ? "workflow"
      : kind === "belt"
        ? "connector"
        : "index check";
  return checkIndexEntry({
    id: `${kind}:frag-${padded}`,
    name: `Fragment common ${topic} ${padded}`,
    description: `Synthetic ${kind} entry ${padded} at version ${version} for scope fragmentation measurement.`,
    version,
    kind: { value: kind, origin: "stated" },
    category: { value: category, origin: "stated" },
    tasks: {
      value: [{ verb: "measure", object: `${topic} ${kind}` }],
      origin: "stated",
    },
    useCases: {
      value: [`synthetic ${topic} lookup`],
      origin: "stated",
    },
    provider: { value: `provider-${number % 7}`, origin: "stated" },
    sources: { value: [`synthetic:catalog-${number % 11}`], origin: "stated" },
    sourceTags: [kind, "fragmentation", `v-${version}`],
    private: isPrivate,
    mayBeSaved: true,
  });
}

function summarizeEntries(entries: readonly IndexEntry[]): WorkloadSummary {
  const versionCounts: Record<string, number> = {};
  let privateCount = 0;
  for (const entry of entries) {
    if (entry.private) privateCount += 1;
    const version = entry.version ?? "unspecified";
    versionCounts[version] = (versionCounts[version] ?? 0) + 1;
  }
  const sortedVersionCounts: Record<string, number> = {};
  for (const key of Object.keys(versionCounts).sort(compareCodeUnits)) {
    sortedVersionCounts[key] = versionCounts[key]!;
  }
  return {
    distinctEntries: entries.length,
    recordCount: entries.length,
    privateCount,
    shareableCount: entries.length - privateCount,
    versionCounts: sortedVersionCounts,
  };
}

/**
 * Generate the canonical synthetic entry set sorted by entry ID.
 * Entry contents do not depend on which scope layout stores them.
 */
export function buildCanonicalEntries(entryCount: number): IndexEntry[] {
  assertPositiveInt(entryCount, "entryCount");
  const entries = Array.from({ length: entryCount }, (_, number) =>
    makeSyntheticEntry(number),
  );
  entries.sort((a, b) => compareCodeUnits(a.id, b.id));
  return entries;
}

/**
 * Partition the same canonical entries across `scopeCount` non-empty scopes.
 * Every distinct entry appears in exactly one scope so total record count,
 * entry values, version distribution, and privacy mix stay fixed.
 */
export function partitionEntriesIntoScopes(
  entries: readonly IndexEntry[],
  scopeCount: number,
): FragmentedWorkload {
  assertPositiveInt(scopeCount, "scopeCount");
  if (entries.length === 0) {
    throw new RangeError("entries must not be empty");
  }
  if (scopeCount > entries.length) {
    throw new RangeError("scopeCount must not exceed entryCount");
  }
  const buckets: IndexEntry[][] = Array.from({ length: scopeCount }, () => []);
  for (let index = 0; index < entries.length; index++) {
    const bucketIndex = index % scopeCount;
    buckets[bucketIndex]!.push(entries[index]!);
  }
  const replacements: ScopeReplacement[] = buckets.map((bucket, index) => ({
    scope: scopeNameFor(index),
    entries: bucket,
  }));
  const sizes = buckets.map((bucket) => bucket.length);
  return {
    scopeCount,
    minScopeSize: Math.min(...sizes),
    maxScopeSize: Math.max(...sizes),
    replacements,
    summary: summarizeEntries(entries),
  };
}

function validateOptions(options: ScopeFragmentationOptions) {
  const entryCount = options.entryCount ?? DEFAULT_ENTRY_COUNT;
  const scopeCounts = [...(options.scopeCounts ?? DEFAULT_SCOPE_COUNTS)];
  const queryRepeats = options.queryRepeats ?? DEFAULT_QUERY_REPEATS;
  const queries = options.queries ?? DEFAULT_QUERIES;
  const clock = options.clock ?? (() => performance.now());

  assertPositiveInt(entryCount, "entryCount");
  assertPositiveInt(queryRepeats, "queryRepeats");
  if (scopeCounts.length === 0) {
    throw new RangeError("scopeCounts must be a non-empty array");
  }
  if (queries.length === 0) {
    throw new RangeError("queries must be a non-empty array");
  }
  const seenScopes = new Set<number>();
  for (const count of scopeCounts) {
    assertPositiveInt(count, "scopeCount");
    if (count > entryCount) {
      throw new RangeError("scopeCount must not exceed entryCount");
    }
    if (seenScopes.has(count)) {
      throw new RangeError(`duplicate scope count: ${count}`);
    }
    seenScopes.add(count);
  }
  const seenLabels = new Set<string>();
  for (const item of queries) {
    if (typeof item.label !== "string" || item.label.trim().length === 0) {
      throw new TypeError("query label must be a non-empty string");
    }
    if (seenLabels.has(item.label)) {
      throw new RangeError(`duplicate query label: ${item.label}`);
    }
    seenLabels.add(item.label);
  }
  return {
    entryCount,
    scopeCounts,
    queryRepeats,
    queries,
    clock,
    onTempDirectory: options.onTempDirectory,
  };
}

function expectedQueryAnswers(
  entries: readonly IndexEntry[],
  queries: readonly NamedIndexQuery[],
): { label: string; total: number; ids: string[] }[] {
  return queries.map(({ label, query }) => {
    const result = searchIndex(entries, query);
    return {
      label,
      total: result.total,
      ids: result.hits.map((hit) => hit.id),
    };
  });
}

/**
 * Measure serialized size, reopen time, full collection rebuild (`all()`),
 * and query time for the same fixed corpus stored in different numbers of scopes.
 */
export async function runScopeFragmentationExperiment(
  options: ScopeFragmentationOptions = {},
): Promise<ScopeFragmentationReport> {
  const {
    entryCount,
    scopeCounts,
    queryRepeats,
    queries,
    clock,
    onTempDirectory,
  } = validateOptions(options);

  const canonical = buildCanonicalEntries(entryCount);
  const canonicalIds = canonical.map((entry) => entry.id);
  const canonicalShareable = canonical.filter((entry) => !entry.private);
  const expectedAnswers = expectedQueryAnswers(canonical, queries);
  const workload = summarizeEntries(canonical);

  const base = await realpath(os.tmpdir());
  const directory = await realpath(
    await mkdtemp(path.join(base, "ct-index-scope-frag-")),
  );
  onTempDirectory?.(directory);

  try {
    const stages: ScopeFragmentationStage[] = [];
    for (const scopeCount of scopeCounts) {
      const partitioned = partitionEntriesIntoScopes(canonical, scopeCount);
      deepStrictEqual(
        partitioned.summary,
        workload,
        `Workload summary mismatch for ${scopeCount} scopes`,
      );

      const filename = path.join(directory, `index-${scopeCount}-scopes.json`);
      const writer = await openLocalIndex(nodeIndexFile(filename));
      await writer.replaceScopes(partitioned.replacements);

      const rawBefore = await readFile(filename, "utf8");
      const serializedBytes = Buffer.byteLength(rawBefore, "utf8");

      const reopenStart = clock();
      const reopened = await openLocalIndex(nodeIndexFile(filename));
      const reopenMs = clock() - reopenStart;

      const rawAfter = await readFile(filename, "utf8");
      const reopenedSerializedBytes = Buffer.byteLength(rawAfter, "utf8");
      if (reopenedSerializedBytes !== serializedBytes) {
        throw new Error(
          `Serialized UTF-8 bytes changed on reopen for ${scopeCount} scopes`,
        );
      }

      const collectStart = clock();
      const collection = reopened.all();
      const collectAllMs = clock() - collectStart;

      const shareable = reopened.shareable();

      // Verify identical visible IDs, merged fields, and shareable results before timing queries.
      deepStrictEqual(
        collection.map((entry) => entry.id),
        canonicalIds,
        `Visible IDs mismatch for ${scopeCount} scopes`,
      );
      deepStrictEqual(
        collection,
        canonical,
        `Merged entry fields mismatch for ${scopeCount} scopes`,
      );
      deepStrictEqual(
        shareable,
        canonicalShareable,
        `Shareable entries mismatch for ${scopeCount} scopes`,
      );

      const queryTimings: QueryTiming[] = queries.map(({ label, query }, i) => {
        const expected = expectedAnswers[i]!;
        let lastTotal = 0;
        let lastIds: string[] = [];
        const queryStart = clock();
        for (let repeat = 0; repeat < queryRepeats; repeat++) {
          const result = searchIndex(collection, query);
          lastTotal = result.total;
          lastIds = result.hits.map((hit) => hit.id);
        }
        const totalMs = clock() - queryStart;
        deepStrictEqual(
          { label, total: lastTotal, ids: lastIds },
          expected,
          `Query answer mismatch for ${label} in ${scopeCount} scopes`,
        );
        return {
          label,
          repeats: queryRepeats,
          totalMs,
          meanMs: totalMs / queryRepeats,
          totalHits: lastTotal,
          returnedIds: lastIds,
        };
      });

      stages.push({
        scopeCount,
        minScopeSize: partitioned.minScopeSize,
        maxScopeSize: partitioned.maxScopeSize,
        distinctEntries: workload.distinctEntries,
        persistedRecordCount: workload.recordCount,
        privateCount: workload.privateCount,
        shareableCount: workload.shareableCount,
        serializedBytes,
        reopenedSerializedBytes,
        reopenMs,
        collectAllMs,
        queryTimings,
        equivalenceVerified: true,
      });
    }

    return {
      entryCount,
      scopeCounts,
      queryRepeats,
      workload,
      stages,
      equivalenceVerified: true,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function formatScopeFragmentationMarkdown(
  report: ScopeFragmentationReport,
): string {
  const versionText = Object.entries(report.workload.versionCounts)
    .map(([version, count]) => `${version}=${count}`)
    .join(", ");
  const lines = [
    "# Local index scope fragmentation measurement",
    "",
    `- Distinct entries: ${report.workload.distinctEntries}`,
    `- Persisted records per layout: ${report.workload.recordCount}`,
    `- Privacy mix: ${report.workload.privateCount} private, ${report.workload.shareableCount} shareable`,
    `- Version distribution: ${versionText}`,
    `- Scope counts: ${report.scopeCounts.join(", ")}`,
    `- Query repeats: ${report.queryRepeats}`,
    `- Equivalence verified (visible IDs, merged fields, shareable results, query answers): ${report.equivalenceVerified ? "yes" : "no"}`,
    "",
    "| Scopes | Records/scope | Serialized bytes | Reopen (ms) | all() (ms) | Queries mean total (ms) |",
    "| ---: | --- | ---: | ---: | ---: | ---: |",
  ];
  for (const stage of report.stages) {
    const scopeSize =
      stage.minScopeSize === stage.maxScopeSize
        ? `${stage.minScopeSize}`
        : `${stage.minScopeSize}-${stage.maxScopeSize}`;
    const meanQuerySum = stage.queryTimings.reduce(
      (sum, item) => sum + item.meanMs,
      0,
    );
    lines.push(
      `| ${stage.scopeCount} | ${scopeSize} | ${stage.serializedBytes} | ${stage.reopenMs.toFixed(3)} | ${stage.collectAllMs.toFixed(3)} | ${meanQuerySum.toFixed(3)} |`,
    );
  }
  lines.push(
    "",
    "## Per-query timings (mean ms)",
    "",
    "| Query | Hits | " +
      report.stages.map((s) => `${s.scopeCount} scopes`).join(" | ") +
      " |",
    "| --- | ---: | " + report.stages.map(() => "---:").join(" | ") + " |",
  );
  const firstQueries = report.stages[0]?.queryTimings ?? [];
  for (let i = 0; i < firstQueries.length; i++) {
    const label = firstQueries[i]!.label;
    const hits = firstQueries[i]!.totalHits;
    const values = report.stages.map((stage) =>
      stage.queryTimings[i]!.meanMs.toFixed(3),
    );
    lines.push(`| ${label} | ${hits} | ${values.join(" | ")} |`);
  }
  lines.push(
    "",
    "Note: Timings reflect this single local run only and make no claims about other machines.",
  );
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const report = await runScopeFragmentationExperiment();
  process.stdout.write(formatScopeFragmentationMarkdown(report));
}

const currentFile = path.resolve(fileURLToPath(import.meta.url));
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryFile === currentFile) {
  await main();
}
