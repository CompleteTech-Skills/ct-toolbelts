import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { searchIndex } from "./index-search.ts";
import { type IndexEntry } from "./index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type LocalIndex,
} from "./local-index.ts";

const ENTRY_COUNT = 10_000;
const QUERY = "indexreopenprobe";
const CHURN_COUNT = 250;

export type IndexReopenTiming = {
  openingMs: number;
  firstQueryMs: number;
  repeatedQueryMs: number;
};

export type IndexReopenMeasurement = {
  storedBytes: number;
  entryCount: number;
  privateEntryCount: number;
  shareableEntryCount: number;
  privateReturnedIds: string[];
  returnedIds: string[];
  timing: IndexReopenTiming;
};

export type IndexReopenProfile = {
  query: string;
  fresh: IndexReopenMeasurement;
  replacedAndRemoved: IndexReopenMeasurement;
  equivalentResults: boolean;
};

type ProfileOptions = {
  clock?: () => number;
};

function deterministicEntry(index: number, version = "1"): IndexEntry {
  const id = `profile-${String(index).padStart(5, "0")}`;
  return {
    id,
    name: `${QUERY} ${id}`,
    description: `Deterministic mixed local index entry ${index}`,
    version,
    kind: { value: index % 3 === 0 ? "tool" : "skill", origin: "stated" },
    category: {
      value: index % 2 === 0 ? "testing-and-quality" : "research-and-search",
      origin: "stated",
    },
    tasks: {
      value: [{ verb: "measure", object: `index entry ${index}` }],
      origin: "worked-out",
    },
    useCases: {
      value: [`offline profile ${index % 7}`],
      origin: "stated",
    },
    sources: {
      value: [index % 2 === 0 ? "synthetic-public" : "synthetic-local"],
      origin: "stated",
    },
    sourceTags: [index % 2 === 0 ? "public" : "private"],
    private: index % 10 === 0,
    mayBeSaved: true,
  };
}

async function seedIndex(
  file: ReturnType<typeof nodeIndexFile>,
  withChurn: boolean,
): Promise<void> {
  let index: LocalIndex | undefined = await openLocalIndex(file);
  const initial = Array.from({ length: ENTRY_COUNT }, (_, i) =>
    deterministicEntry(i),
  );
  await index.replaceScope("profile", initial);
  if (withChurn) {
    await index.add(
      "profile",
      Array.from({ length: CHURN_COUNT }, (_, i) => deterministicEntry(i, "2")),
    );
    await index.add(
      "profile",
      Array.from({ length: CHURN_COUNT }, (_, i) =>
        deterministicEntry(ENTRY_COUNT + i, "temporary"),
      ),
    );
    await index.refresh(
      "profile",
      Array.from({ length: ENTRY_COUNT }, (_, i) =>
        deterministicEntry(i, i < CHURN_COUNT ? "2" : "1"),
      ),
    );
  }
  // The measured open must not reuse the seeded in-memory index.
  index = undefined;
}

async function measure(
  filename: string,
  clock: () => number,
): Promise<IndexReopenMeasurement> {
  const file = nodeIndexFile(filename);
  const bytes = (await stat(filename)).size;
  const start = clock();
  const index = await openLocalIndex(file);
  const opened = clock();
  const entries = index.all();
  const first = searchIndex(entries, { text: QUERY, limit: 50 });
  const firstFinished = clock();
  const repeated = searchIndex(entries, { text: QUERY, limit: 50 });
  const repeatedFinished = clock();
  const privateIds = new Set(
    entries.filter((entry) => entry.private).map((entry) => entry.id),
  );
  return {
    storedBytes: bytes,
    entryCount: entries.length,
    privateEntryCount: privateIds.size,
    shareableEntryCount: index.shareable().length,
    privateReturnedIds: first.hits
      .map((hit) => hit.id)
      .filter((id) => privateIds.has(id)),
    returnedIds: first.hits.map((hit) => hit.id),
    timing: {
      openingMs: opened - start,
      firstQueryMs: firstFinished - opened,
      repeatedQueryMs: repeatedFinished - firstFinished,
    },
  };
}

function sameResults(a: readonly string[], b: readonly string[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Build synthetic temporary indexes and profile each cold reopen and its first searches. */
export async function profileIndexReopen(
  options: ProfileOptions = {},
): Promise<IndexReopenProfile> {
  const clock = options.clock ?? (() => performance.now());
  const folder = await mkdtemp(path.join(os.tmpdir(), "index-reopen-profile-"));
  try {
    const freshPath = path.join(folder, "fresh.json");
    const churnedPath = path.join(folder, "replaced-and-removed.json");
    await seedIndex(nodeIndexFile(freshPath), false);
    await seedIndex(nodeIndexFile(churnedPath), true);
    const fresh = await measure(freshPath, clock);
    const replacedAndRemoved = await measure(churnedPath, clock);
    return {
      query: QUERY,
      fresh,
      replacedAndRemoved,
      equivalentResults: sameResults(
        fresh.returnedIds,
        replacedAndRemoved.returnedIds,
      ),
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
