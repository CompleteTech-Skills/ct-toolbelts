import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import {
  entriesFromSearchResults,
  ingestSearchBatch,
  type SearchBatchPermissions,
} from "./index-search-batches.ts";
import type { CombinedSearchResults } from "./combined-search-results.ts";
import {
  openLocalIndex,
  type IndexFile,
  type LocalIndex,
} from "./local-index.ts";

export type BatchEntryChange = {
  id: string;
  before?: IndexEntry;
  after: IndexEntry;
  freshHandle?: IndexEntry;
  visibility: "session-only" | "recoverable";
};

export type IndexBatchWriteReconciliation = {
  newlyDiscoverable: BatchEntryChange[];
  updated: BatchEntryChange[];
  unchanged: BatchEntryChange[];
  rejected: { skill: string; reason: string }[];
  skipped: CombinedSearchResults["skipped"];
  moreSources: string[];
};

function sameEntry(left: IndexEntry, right: IndexEntry): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Ingest one search page and report checked before, after, and reopened entries. */
export async function ingestSearchBatchWithReconciliation(
  index: LocalIndex,
  file: IndexFile,
  scope: string,
  combined: CombinedSearchResults,
  permissions: SearchBatchPermissions,
): Promise<IndexBatchWriteReconciliation> {
  const candidates = entriesFromSearchResults(combined, permissions);
  const before = new Map(
    candidates.map((entry) => [entry.id, index.get(entry.id)]),
  );
  const result = await ingestSearchBatch(index, scope, combined, permissions);
  const ids = [...new Set(result.entries.map((entry) => entry.id))].sort();
  const fresh = await openLocalIndex(file);
  const newlyDiscoverable: BatchEntryChange[] = [];
  const updated: BatchEntryChange[] = [];
  const unchanged: BatchEntryChange[] = [];

  for (const id of ids) {
    const prior = before.get(id);
    const after = index.get(id);
    if (after === undefined) continue;
    const recovered = fresh.get(id);
    const row: BatchEntryChange = {
      id,
      ...(prior === undefined ? {} : { before: checkIndexEntry(prior) }),
      after: checkIndexEntry(after),
      ...(recovered === undefined
        ? {}
        : { freshHandle: checkIndexEntry(recovered) }),
      visibility: recovered === undefined ? "session-only" : "recoverable",
    };
    if (row.before === undefined) newlyDiscoverable.push(row);
    else if (sameEntry(row.before, row.after)) unchanged.push(row);
    else updated.push(row);
  }

  return {
    newlyDiscoverable,
    updated,
    unchanged,
    rejected: result.rejected,
    skipped: result.skipped,
    moreSources: result.moreSources,
  };
}
