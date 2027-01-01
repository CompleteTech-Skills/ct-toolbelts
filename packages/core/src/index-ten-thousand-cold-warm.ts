import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { searchIndex, type IndexQuery } from "./index-search.ts";
import { type IndexEntry } from "./index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type LocalIndex,
} from "./local-index.ts";

const ENTRY_COUNT = 10_000;
const SCOPE = "cold-warm-profile";
const QUERY_MIX: readonly IndexQuery[] = [
  { text: "syntheticindex", limit: 50 },
  { text: "groupzero", limit: 50 },
  { text: "private marker", limit: 50 },
];
const REPLACEMENT_COUNT = 250;
const DELETION_COUNT = 100;

export type SearchSample = {
  query: string;
  total: number;
  orderedIds: string[];
  privateMarkers: boolean[];
};

export type IndexTenThousandScenario = {
  bytesBeforeRead: number;
  bytesAfterRead: number;
  entryCount: number;
  openingMs: number;
  firstQueryMs: number;
  repeatedQueryMs: number;
  first: SearchSample[];
  repeated: SearchSample[];
};

export type IndexTenThousandColdWarmReport = {
  nodeVersion: string;
  entryCount: number;
  querySamplesPerPass: number;
  reopenSamples: number;
  queryMix: string[];
  fresh: IndexTenThousandScenario;
  replacedAndDeleted: IndexTenThousandScenario;
  equivalentResults: boolean;
};

type Options = { clock?: () => number };

function entry(index: number, version = "1"): IndexEntry {
  const id = `coldwarm-${String(index).padStart(5, "0")}`;
  return {
    id,
    name: `syntheticindex ${id}`,
    description: `Deterministic synthetic index groupzero item ${index}`,
    version,
    kind: { value: index % 3 === 0 ? "tool" : "skill", origin: "stated" },
    category: {
      value: index % 2 === 0 ? "testing-and-quality" : "research-and-search",
      origin: "stated",
    },
    tasks: {
      value: [{ verb: "measure", object: `synthetic index item ${index}` }],
      origin: "worked-out",
    },
    useCases: { value: [`groupzero cohort ${index % 7}`], origin: "stated" },
    sources: { value: ["synthetic-local"], origin: "stated" },
    sourceTags: [index % 10 === 0 ? "private marker" : "public marker"],
    private: index % 10 === 0,
    mayBeSaved: true,
  };
}

async function seedFresh(filename: string): Promise<void> {
  const index = await openLocalIndex(nodeIndexFile(filename));
  await index.replaceScope(
    SCOPE,
    Array.from({ length: ENTRY_COUNT }, (_, i) => entry(i)),
  );
}

async function seedReplacedAndDeleted(filename: string): Promise<void> {
  const index = await openLocalIndex(nodeIndexFile(filename));
  const starting = Array.from(
    { length: ENTRY_COUNT + DELETION_COUNT },
    (_, i) => entry(i),
  );
  await index.replaceScope(SCOPE, starting);
  await index.refresh(
    SCOPE,
    starting.map((value, i) => (i < REPLACEMENT_COUNT ? entry(i, "2") : value)),
  );
  await index.refresh(SCOPE, starting.slice(0, ENTRY_COUNT));
}

function sample(index: LocalIndex): SearchSample[] {
  const entries = index.all();
  const privateIds = new Set(
    entries.filter((value) => value.private).map((value) => value.id),
  );
  return QUERY_MIX.map((query) => {
    const result = searchIndex(entries, query);
    const orderedIds = result.hits.map((hit) => hit.id);
    return {
      query: query.text ?? "",
      total: result.total,
      orderedIds,
      privateMarkers: orderedIds.map((id) => privateIds.has(id)),
    };
  });
}

async function measure(
  filename: string,
  clock: () => number,
): Promise<IndexTenThousandScenario> {
  const bytesBeforeRead = (await stat(filename)).size;
  const openingStart = clock();
  const index = await openLocalIndex(nodeIndexFile(filename));
  const opened = clock();
  const first = sample(index);
  const firstFinished = clock();
  const repeated = sample(index);
  const repeatedFinished = clock();
  const bytesAfterRead = (await stat(filename)).size;
  return {
    bytesBeforeRead,
    bytesAfterRead,
    entryCount: index.all().length,
    openingMs: opened - openingStart,
    firstQueryMs: firstFinished - opened,
    repeatedQueryMs: repeatedFinished - firstFinished,
    first,
    repeated,
  };
}

function equal(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Measure open, first-pass and repeated-pass local searches over synthetic data. */
export async function profileIndexTenThousandColdWarm(
  options: Options = {},
): Promise<IndexTenThousandColdWarmReport> {
  const clock = options.clock ?? (() => performance.now());
  const folder = await mkdtemp(
    path.join(os.tmpdir(), "index-ten-thousand-cold-warm-"),
  );
  try {
    const freshPath = path.join(folder, "fresh.json");
    const churnedPath = path.join(folder, "replaced-and-deleted.json");
    await seedFresh(freshPath);
    await seedReplacedAndDeleted(churnedPath);
    const fresh = await measure(freshPath, clock);
    const replacedAndDeleted = await measure(churnedPath, clock);
    const equivalentResults =
      equal(fresh.first, fresh.repeated) &&
      equal(replacedAndDeleted.first, replacedAndDeleted.repeated) &&
      equal(fresh.first, replacedAndDeleted.first);
    return {
      nodeVersion: process.version,
      entryCount: ENTRY_COUNT,
      querySamplesPerPass: QUERY_MIX.length,
      reopenSamples: 2,
      queryMix: QUERY_MIX.map((query) => query.text ?? ""),
      fresh,
      replacedAndDeleted,
      equivalentResults,
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
