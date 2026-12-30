import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import {
  combineSearchResults,
  type CombinedSearchResults,
} from "./combined-search-results.ts";
import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

type SourcePage = {
  results: SourceListing[];
  more: boolean;
};

/** Keeps the latest page from each source for one search query. */
export class CrossPageListings {
  private readonly pages = new Map<string, SourcePage>();
  private readonly skippedBySource = new Map<string, SkippedSource>();

  /** Adds or replaces the source pages returned by one search batch. */
  add(batch: SearchAllResult<SourceListing>): CombinedSearchResults {
    for (const found of batch.found) {
      this.pages.set(found.source, {
        results: found.results.map(cloneListing),
        more: found.more,
      });
      this.skippedBySource.delete(found.source);
    }
    for (const skipped of batch.skipped) {
      this.skippedBySource.set(skipped.source, { ...skipped });
    }
    return this.snapshot();
  }

  /** Recomputes merged identity and current paging from all retained source pages. */
  snapshot(): CombinedSearchResults {
    const search: SearchAllResult<SourceListing> = {
      found: [...this.pages]
        .sort(([left], [right]) => compare(left, right))
        .map(([source, page]) => ({
          source,
          results: page.results.map(cloneListing),
          more: page.more,
        })),
      skipped: [...this.skippedBySource.values()].map((entry) => ({
        ...entry,
      })),
    };
    return combineSearchResults(search);
  }
}

const cloneListing = (listing: SourceListing): SourceListing =>
  structuredClone(listing);

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
