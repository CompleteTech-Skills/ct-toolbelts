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

type ListingState = {
  pages: ReadonlyMap<string, SourcePage>;
  skippedBySource: ReadonlyMap<string, SkippedSource>;
};

/** Keeps the latest page from each source for one search query. */
export class CrossPageListings {
  private state: ListingState = {
    pages: new Map(),
    skippedBySource: new Map(),
  };

  /** Publishes the whole batch only after copying and merging succeed. */
  add(batch: SearchAllResult<SourceListing>): CombinedSearchResults {
    const pages = new Map(this.state.pages);
    const skippedBySource = new Map(this.state.skippedBySource);
    for (const found of batch.found) {
      pages.set(found.source, {
        results: found.results.map(cloneListing),
        more: found.more,
      });
      skippedBySource.delete(found.source);
    }
    for (const skipped of batch.skipped) {
      skippedBySource.set(skipped.source, { ...skipped });
    }

    const next = { pages, skippedBySource };
    const combined = combinePages(next);
    this.state = next;
    return combined;
  }

  /** Recomputes merged identity and current paging from all retained source pages. */
  snapshot(): CombinedSearchResults {
    return combinePages(this.state);
  }
}

function combinePages({
  pages,
  skippedBySource,
}: ListingState): CombinedSearchResults {
  return combineSearchResults({
    found: [...pages]
      .sort(([left], [right]) => compare(left, right))
      .map(([source, page]) => ({
        source,
        results: page.results.map(cloneListing),
        more: page.more,
      })),
    skipped: [...skippedBySource.values()],
  });
}

const cloneListing = (listing: SourceListing): SourceListing =>
  structuredClone(listing);

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
