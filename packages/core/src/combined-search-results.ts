import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";
import { mergeListings, type MergedListing } from "./merge-listings.ts";

export type CombinedSearchResults = {
  /** Merged identity and all original listings, including their source fields. */
  results: MergedListing<SourceListing>[];
  /** Sources whose successful response says another page is available. */
  moreSources: string[];
  /** All failed or timed out sources, with the coordinator's reason. */
  skipped: SkippedSource[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Combines parallel source replies without changing the listing match rules. */
export function combineSearchResults(
  search: SearchAllResult<SourceListing>,
): CombinedSearchResults {
  const listings: SourceListing[] = [];
  const moreSources: string[] = [];
  for (const source of search.found) {
    listings.push(...source.results);
    if (source.more) moreSources.push(source.source);
  }

  return {
    results: mergeListings(listings),
    moreSources: [...new Set(moreSources)].sort(compare),
    skipped: search.skipped
      .map((entry) => ({ ...entry }))
      .sort(
        (left, right) =>
          compare(left.source, right.source) ||
          compare(left.reason, right.reason) ||
          compare(left.message, right.message),
      ),
  };
}
