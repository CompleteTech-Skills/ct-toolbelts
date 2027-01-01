import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type IndexEntry } from "./index-entry.ts";
import { searchIndex, type IndexQuery } from "./index-search.ts";
import { nodeIndexFile, openLocalIndex } from "./local-index.ts";

const ENTRY_COUNT = 10_000;

export type QueryLatencySummary = {
  label: string;
  query: IndexQuery;
  hits: number;
  total: number;
  hidden: number;
  medianMs: number;
  p95Ms: number;
};

export type IndexQueryLatencyProfile = {
  fixtureEntries: number;
  iterations: number;
  readEntriesMs: number;
  queries: QueryLatencySummary[];
  reopenedResultsMatch: boolean;
};

type ProfileOptions = { iterations?: number; clock?: () => number };

function syntheticEntry(index: number): IndexEntry {
  const id = `query-profile-${String(index).padStart(5, "0")}`;
  return {
    id,
    name: `${index % 10 === 0 ? "pageprobe " : ""}latencyprobe ${id}`,
    description: `Synthetic offline query workload entry ${index}`,
    kind: { value: index % 2 === 0 ? "skill" : "tool", origin: "stated" },
    category: {
      value: index % 4 === 0 ? "testing-and-quality" : "research-and-search",
      origin: "stated",
    },
    tasks: {
      value: [
        { verb: index % 5 === 0 ? "measure" : "review", object: "latency" },
      ],
      origin: "stated",
    },
    useCases: {
      value: [index % 3 === 0 ? "offline query" : "local lookup"],
      origin: "stated",
    },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

const workloads: readonly { label: string; query: IndexQuery }[] = [
  { label: "plain text", query: { text: "latencyprobe", limit: 20 } },
  {
    label: "combined filters",
    query: {
      text: "latencyprobe",
      filters: {
        kind: "skill",
        category: "testing-and-quality",
        task: "measure latency",
        useCase: "offline query",
      },
      limit: 20,
    },
  },
  {
    label: "hidden-only match",
    query: { text: "latencyprobe", filters: { kind: "belt" }, limit: 20 },
  },
  {
    label: "later page",
    query: { text: "pageprobe", limit: 20, offset: 100 },
  },
];

function percentile(sorted: readonly number[], fraction: number): number {
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)]!;
}

function summarize(
  label: string,
  query: IndexQuery,
  entries: readonly IndexEntry[],
  iterations: number,
  clock: () => number,
): QueryLatencySummary {
  const durations: number[] = [];
  let result = searchIndex(entries, query);
  for (let iteration = 0; iteration < iterations; iteration++) {
    const start = clock();
    result = searchIndex(entries, query);
    durations.push(clock() - start);
  }
  durations.sort((a, b) => a - b);
  return {
    label,
    query,
    hits: result.hits.length,
    total: result.total,
    hidden: result.hidden.total,
    medianMs: percentile(durations, 0.5),
    p95Ms: percentile(durations, 0.95),
  };
}

/** Measure deterministic searches in memory and verify the same results after reopening. */
export async function profileIndexQueryLatency(
  options: ProfileOptions = {},
): Promise<IndexQueryLatencyProfile> {
  const iterations = options.iterations ?? 25;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 10_000)
    throw new RangeError("iterations must be an integer from 1 to 10000");
  const clock = options.clock ?? (() => performance.now());
  const folder = await mkdtemp(path.join(os.tmpdir(), "index-query-profile-"));
  try {
    const index = await openLocalIndex(
      nodeIndexFile(path.join(folder, "index.json")),
    );
    await index.replaceScope(
      "synthetic-query-profile",
      Array.from({ length: ENTRY_COUNT }, (_, position) =>
        syntheticEntry(position),
      ),
    );
    const readStart = clock();
    const entries = index.all();
    const readEntriesMs = clock() - readStart;
    const before = workloads.map(({ label, query }) =>
      searchIndex(entries, query),
    );
    const queries = workloads.map(({ label, query }) =>
      summarize(label, query, entries, iterations, clock),
    );
    const reopened = await openLocalIndex(
      nodeIndexFile(path.join(folder, "index.json")),
    );
    const after = workloads.map(({ query }) =>
      searchIndex(reopened.all(), query),
    );
    return {
      fixtureEntries: entries.length,
      iterations,
      readEntriesMs,
      queries,
      reopenedResultsMatch: JSON.stringify(before) === JSON.stringify(after),
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
