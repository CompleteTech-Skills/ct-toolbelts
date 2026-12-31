import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { CombinedSearchResults } from "./combined-search-results.ts";
import {
  entriesFromSearchResults,
  type SearchBatchPermissions,
} from "./index-search-batches.ts";
import type { LocalIndex } from "./local-index.ts";
import { mergeListings } from "./merge-listings.ts";

export type MixedRetentionBatchResult = {
  /** Each source's contribution can be withdrawn with index.refresh(scope, []). */
  batches: { source: string; scope: string; ids: string[] }[];
  unresolvedSources: string[];
  moreSources: string[];
  skipped: CombinedSearchResults["skipped"];
};

function bySource(
  combined: CombinedSearchResults,
): Map<string, SourceListing[]> {
  const groups = new Map<string, SourceListing[]>();
  for (const { listings } of combined.results) {
    for (const listing of listings) {
      const { source } = listing;
      if (typeof source !== "string" || !source.trim()) {
        throw new TypeError("listing source must be a non-empty string");
      }
      const group = groups.get(source);
      if (group) group.push(listing);
      else groups.set(source, [listing]);
    }
  }
  return groups;
}

/**
 * Add a partial page, using exact source keys from the caller. Missing sources
 * remain unresolved. Validate and convert the entire page before the first
 * write. Each source is committed independently, as in ingestSearchBatch.
 */
export async function ingestMixedRetentionBatch(
  index: LocalIndex,
  scope: string,
  combined: CombinedSearchResults,
  permissionsBySource: ReadonlyMap<string, SearchBatchPermissions>,
): Promise<MixedRetentionBatchResult> {
  if (typeof scope !== "string" || !scope.trim()) {
    throw new TypeError("scope must be a non-empty string");
  }
  if (
    !Array.isArray(combined.results) ||
    !Array.isArray(combined.moreSources) ||
    !Array.isArray(combined.skipped)
  ) {
    throw new TypeError("expected a combined search page");
  }
  const result: MixedRetentionBatchResult = {
    batches: [],
    unresolvedSources: [],
    moreSources: [...combined.moreSources],
    skipped: combined.skipped.map((item) => ({ ...item })),
  };
  const groups = bySource(combined);
  const privateIds = new Set<string>();
  const prepared = [];
  for (const source of [...groups.keys()].sort()) {
    if (!permissionsBySource.has(source)) {
      result.unresolvedSources.push(source);
      continue;
    }
    const permissions = permissionsBySource.get(source);
    if (
      !permissions ||
      !Object.hasOwn(permissions, "mayBeSaved") ||
      !Object.hasOwn(permissions, "private")
    ) {
      throw new TypeError(
        "each source needs explicit mayBeSaved and private permissions",
      );
    }
    // Rebuild even the display name and origin. The page-level merge may
    // have inferred a folder from a different site's listing.
    const entries = entriesFromSearchResults(
      {
        results: mergeListings(groups.get(source)!),
        moreSources: [],
        skipped: [],
      },
      permissions,
    );
    if (!entries.length) continue;
    for (const entry of entries) {
      if (entry.private) privateIds.add(entry.id);
    }
    const mayBeSaved = permissions.mayBeSaved;
    prepared.push({
      source,
      scope: `search:${JSON.stringify([scope, source, mayBeSaved])}`,
      mayBeSaved,
      entries,
    });
  }

  // Saved versions go first so a conflicting temporary version cannot
  // displace a saved entry or be lost when the saved version arrives.
  prepared.sort((a, b) => Number(b.mayBeSaved) - Number(a.mayBeSaved));
  for (const { source, scope, entries } of prepared) {
    for (const entry of entries) {
      // Protect the first publication even if a later source write fails.
      if (privateIds.has(entry.id)) entry.private = true;
      if (!entry.mayBeSaved) continue;
      // Match ingestSearchBatch's version rule. Only consult saved copies,
      // since index.get() can include fields supplied solely in memory.
      const saved = index.getOutsideScope(scope, entry.id);
      if (!saved?.mayBeSaved) continue;
      if (saved.version === undefined) delete entry.version;
      else entry.version = saved.version;
    }
    await index.add(scope, entries);
    result.batches.push({
      source,
      scope,
      ids: entries.map((entry) => entry.id),
    });
  }
  return result;
}
