import type { MergeableListing, MergedListing } from "./merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "./merged-skill-origin.ts";

export type ListingAttributionObservation = {
  source: string;
  listingUrl: string;
  attribution:
    | "repository-and-path"
    | "repository-only"
    | "matching-content"
    | "unresolved";
  repo?: string;
  path?: string;
};

export type ListingAttributionRow = {
  id: string;
  name: string;
  origin: MergedSkillOrigin;
  observations: ListingAttributionObservation[];
};

/** Project merged listings into stable, per-observation origin evidence rows. */
export function listingAttributionRows<L extends MergeableListing>(
  mergedListings: readonly MergedListing<L>[],
): ListingAttributionRow[] {
  const repositoryHashes = new Set(
    mergedListings.flatMap((merged) =>
      merged.listings.flatMap((listing) =>
        listing.repo !== undefined && listing.contentHash
          ? [listing.contentHash]
          : [],
      ),
    ),
  );

  return mergedListings.map((merged) => ({
    id: merged.id,
    name: merged.name,
    origin: resolveMergedSkillOrigin(merged),
    observations: merged.listings.map((listing) => {
      if (listing.repo !== undefined) {
        return {
          source: listing.source,
          listingUrl: listing.listingUrl,
          attribution:
            listing.path === undefined
              ? ("repository-only" as const)
              : ("repository-and-path" as const),
          repo: listing.repo,
          ...(listing.path === undefined ? {} : { path: listing.path }),
        };
      }
      return {
        source: listing.source,
        listingUrl: listing.listingUrl,
        attribution:
          listing.contentHash !== undefined &&
          listing.contentHash !== "" &&
          repositoryHashes.has(listing.contentHash)
            ? ("matching-content" as const)
            : ("unresolved" as const),
      };
    }),
  }));
}
