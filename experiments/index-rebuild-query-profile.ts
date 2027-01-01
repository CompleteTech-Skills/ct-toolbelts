import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  searchIndex,
  type IndexQuery,
} from "../packages/core/src/index-search.ts";
import type { IndexEntry } from "../packages/core/src/index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const SCOPE_ORDER = ["search", "belt", "server"] as const;
type ScopeName = (typeof SCOPE_ORDER)[number];

export type RebuildQueryProfileOptions = {
  entryCount?: number;
  clock?: () => number;
  warmRepeats?: number;
};

export type RebuildQueryProfile = {
  entryCount: number;
  scopeOrder: ScopeName[];
  originalResults: { query: string; total: number; ids: string[] }[];
  recovery: {
    elapsedMs: number;
    scopes: {
      scope: ScopeName;
      indexedEntries: number;
      resultCounts: number[];
    }[];
    recoveredAfterScope: ScopeName;
  };
  storageBytes: number;
  warmQueryMs: {
    query: string;
    repeats: number;
    totalMs: number;
    meanMs: number;
  }[];
  answerEquality: true;
};

const queries: { label: string; query: IndexQuery }[] = [
  { label: "common", query: { text: "rebuild common" } },
  { label: "belt", query: { text: "belt workflow" } },
  { label: "server", query: { text: "server connector" } },
];

function fixtureEntry(number: number): IndexEntry {
  const kind = number % 3 === 0 ? "belt" : number % 3 === 1 ? "tool" : "skill";
  const scopeTag =
    kind === "belt"
      ? "belt workflow"
      : kind === "tool"
        ? "server connector"
        : "search skill";
  return {
    id: `${kind}:rebuild-${String(number).padStart(5, "0")}`,
    name: `Rebuild common ${scopeTag} ${number}`,
    description: `Deterministic ${scopeTag} entry ${number}`,
    version: "1.0.0",
    kind: { value: kind, origin: "stated" },
    category: {
      value: number % 2 ? "software-development" : "testing-and-quality",
      origin: "stated",
    },
    tasks: { value: [{ verb: "rebuild", object: scopeTag }], origin: "stated" },
    useCases: { value: [`${scopeTag} recovery`], origin: "stated" },
    sources: { value: [`synthetic-${kind}`], origin: "stated" },
    sourceTags: [kind, "rebuild"],
    private: false,
    mayBeSaved: true,
  };
}

function scopesFor(
  entries: readonly IndexEntry[],
): Map<ScopeName, IndexEntry[]> {
  const scopes = new Map<ScopeName, IndexEntry[]>(
    SCOPE_ORDER.map((scope) => [scope, []]),
  );
  for (const [number, entry] of entries.entries()) {
    if (entry.kind.value === "skill" || number % 10 === 0)
      scopes.get("search")!.push(entry);
    if (entry.kind.value === "belt" || number % 10 === 0)
      scopes.get("belt")!.push(entry);
    if (entry.kind.value === "tool" || number % 10 === 0)
      scopes.get("server")!.push(entry);
  }
  return scopes;
}

function answers(entries: readonly IndexEntry[]) {
  return queries.map(({ label, query }) => {
    const result = searchIndex(entries, query);
    return {
      query: label,
      total: result.total,
      ids: result.hits.map(({ id }) => id),
    };
  });
}

function sameAnswers(
  a: ReturnType<typeof answers>,
  b: ReturnType<typeof answers>,
): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Measure how quickly fixed search answers return while a fresh local index is rebuilt. */
export async function profileIndexRebuildQueries(
  options: RebuildQueryProfileOptions = {},
): Promise<RebuildQueryProfile> {
  const entryCount = options.entryCount ?? 10_000;
  const warmRepeats = options.warmRepeats ?? 5;
  const clock = options.clock ?? (() => performance.now());
  if (!Number.isSafeInteger(entryCount) || entryCount < 1)
    throw new RangeError("entryCount must be a positive integer");
  if (!Number.isSafeInteger(warmRepeats) || warmRepeats < 1)
    throw new RangeError("warmRepeats must be a positive integer");
  const base = await realpath(os.tmpdir());
  const directory = await realpath(
    await mkdtemp(path.join(base, "ct-index-rebuild-profile-")),
  );
  try {
    const original = Array.from({ length: entryCount }, (_, number) =>
      fixtureEntry(number),
    );
    const originalResults = answers(original);
    const scopeEntries = scopesFor(original);
    const filename = path.join(directory, "rebuilt-index.json");
    const index = await openLocalIndex(nodeIndexFile(filename));
    const started = clock();
    const stages: RebuildQueryProfile["recovery"]["scopes"] = [];
    let recoveredAfterScope: ScopeName | undefined;
    for (const scope of SCOPE_ORDER) {
      await index.replaceScope(`profile:${scope}`, scopeEntries.get(scope)!);
      const currentAnswers = answers(index.all());
      stages.push({
        scope,
        indexedEntries: index.all().length,
        resultCounts: currentAnswers.map(({ total }) => total),
      });
      if (sameAnswers(originalResults, currentAnswers)) {
        recoveredAfterScope = scope;
        break;
      }
    }
    if (!recoveredAfterScope)
      throw new Error("fixed query results did not recover");
    const elapsedMs = clock() - started;
    const finalAnswers = answers(index.all());
    if (!sameAnswers(originalResults, finalAnswers))
      throw new Error("recovered answers differ from original results");
    const storageBytes = (await stat(filename)).size;
    const warmQueryMs = queries.map(({ label, query }) => {
      const start = clock();
      for (let repeat = 0; repeat < warmRepeats; repeat++)
        searchIndex(index.all(), query);
      const totalMs = clock() - start;
      return {
        query: label,
        repeats: warmRepeats,
        totalMs,
        meanMs: totalMs / warmRepeats,
      };
    });
    return {
      entryCount,
      scopeOrder: [...SCOPE_ORDER],
      originalResults,
      recovery: { elapsedMs, scopes: stages, recoveredAfterScope },
      storageBytes,
      warmQueryMs,
      answerEquality: true,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
