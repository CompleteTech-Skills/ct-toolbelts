import { isDeepStrictEqual } from "node:util";
import type { CombinedSearchResults } from "./combined-search-results.ts";
import type { IndexEntry } from "./index-entry.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
} from "./index-search-batches.ts";
import { searchAllIndexHits } from "./index-search.ts";
import {
  createMeteredIndexFile,
  type MeteredIndexFile,
} from "./index-small-refresh-io-cost.ts";
import { openLocalIndex, type IndexFile } from "./local-index.ts";
import { mergeListings } from "./merge-listings.ts";

export type IncrementalWriteOptions = {
  /** Two distinct, unused scratch files reserved for this run. */
  pagedFile: IndexFile;
  batchFile: IndexFile;
  entryCount: number;
  pageSize: number;
  refreshCount: number;
};

type WriteTotals = {
  replacements: number;
  bytesWritten: number;
  retainedBytes: number;
};

type Phase = WriteTotals & { searchHits: number };

export type IndexIncrementalWriteProfile = {
  /** Cumulative totals after each successive page. */
  pages: (WriteTotals & { entries: number })[];
  paged: Phase;
  batch: Phase;
  /** Separate measurements on the populated paged file. */
  refresh: Phase;
  repeat: Phase;
};

const permissions = { mayBeSaved: true, private: false };
const source = "synthetic";
const newVersion = "1.0.1-rc.1";

function fixture(count: number, sourceVersion: string): CombinedSearchResults {
  const listings = Array.from({ length: count }, (_, i) => {
    const number = String(i).padStart(5, "0");
    return {
      source,
      name: `Café ${number}`,
      listingUrl: `https://example.test/${number}`,
      sourceVersion,
      scores: [],
    };
  });
  return { results: mergeListings(listings), moreSources: [], skipped: [] };
}

function totals(meter: MeteredIndexFile): WriteTotals {
  const { replaceCount, bytesWritten, lastStoredBytes } = meter.metrics();
  return {
    replacements: replaceCount,
    bytesWritten,
    retainedBytes: lastStoredBytes,
  };
}

async function measure(
  file: IndexFile,
  { results }: CombinedSearchResults,
  expected: readonly IndexEntry[],
  pageSize: number,
  pages?: IndexIncrementalWriteProfile["pages"],
): Promise<Phase> {
  const meter = createMeteredIndexFile(file);
  const index = await openLocalIndex(meter.file);
  for (let start = 0; start < results.length; start += pageSize) {
    const end = Math.min(start + pageSize, results.length);
    const page = {
      results: results.slice(start, end),
      moreSources: end < results.length ? [source] : [],
      skipped: [],
    };
    const { entries, rejected } = await ingestSearchBatch(
      index,
      "search",
      page,
      permissions,
    );
    if (rejected.length || entries.length !== page.results.length) {
      throw new Error("Incomplete synthetic search batch");
    }
    pages?.push({ entries: end, ...totals(meter) });
  }

  // The reopen reads back the retained byte count, even for a no-op write.
  const reopened = (await openLocalIndex(meter.file)).all();
  if (!isDeepStrictEqual(reopened, expected)) {
    throw new Error("Reopened index differs from the synthetic entries");
  }
  // Every name has the same match weight, so hits should follow the padded IDs.
  const { hits } = searchAllIndexHits(reopened, "café", {});
  if (
    hits.length !== expected.length ||
    hits.some((hit, i) => hit.id !== expected[i].id)
  ) {
    throw new Error("Reopened search results differ from the expected IDs");
  }
  return { ...totals(meter), searchHits: hits.length };
}

/** Measure logical UTF-8 payloads at the IndexFile boundary for synthetic searches. */
export async function runIndexIncrementalWriteProfile({
  pagedFile,
  batchFile,
  entryCount,
  pageSize,
  refreshCount,
}: IncrementalWriteOptions): Promise<IndexIncrementalWriteProfile> {
  if (!Number.isInteger(entryCount) || entryCount < 1 || entryCount > 10_000) {
    throw new RangeError("entryCount must be an integer from 1 to 10000");
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError("pageSize must be a positive integer");
  }
  if (
    !Number.isInteger(refreshCount) ||
    refreshCount < 1 ||
    refreshCount > entryCount
  ) {
    throw new RangeError(
      "refreshCount must be an integer from 1 to entryCount",
    );
  }
  if (
    pagedFile === batchFile ||
    (await pagedFile.read()) !== undefined ||
    (await batchFile.read()) !== undefined
  ) {
    throw new Error("The profile requires two distinct empty files");
  }

  const initial = fixture(entryCount, "1.0.0");
  const expected = entriesFromSearchResults(initial, permissions);
  if (expected.length !== entryCount)
    throw new Error("Incomplete synthetic fixture");

  const pages: IndexIncrementalWriteProfile["pages"] = [];
  const paged = await measure(pagedFile, initial, expected, pageSize, pages);
  // Two handles can point to the same initially absent file.
  if ((await batchFile.read()) !== undefined) {
    throw new Error("The batch needs distinct storage from the paged run");
  }
  const batch = await measure(batchFile, initial, expected, entryCount);

  const changes = fixture(refreshCount, newVersion);
  const updated = expected.map((entry, i) =>
    i < refreshCount ? { ...entry, version: newVersion } : entry,
  );
  const refresh = await measure(pagedFile, changes, updated, refreshCount);
  const repeat = await measure(pagedFile, changes, updated, refreshCount);
  return { pages, paged, batch, refresh, repeat };
}
