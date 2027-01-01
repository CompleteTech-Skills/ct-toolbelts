import type { MergeableListing, MergedListing } from "./merge-listings.ts";
import { explainListingMergeWitnesses } from "./merge-listing-witnesses.ts";

export type MergeLabelVersionWitness<L extends MergeableListing> = {
  readonly source: string;
  readonly listingUrl: string;
  readonly name: string;
  readonly sourceVersion: string | null;
  readonly evidence: readonly {
    readonly listingUrl: string;
    readonly kind:
      | "repository-folder"
      | "repository-ref"
      | "repository-name"
      | "content-hash";
  }[];
  readonly connectedThrough: readonly string[];
  readonly listing: L;
};

export type MergeLabelVersionCorrelation<L extends MergeableListing> = {
  readonly id: string;
  readonly primaryName: string;
  readonly origin: Readonly<{ repo: string; path?: string }> | null;
  readonly foundOn: readonly string[];
  readonly witnesses: readonly MergeLabelVersionWitness<L>[];
};

type VersionedListing = MergeableListing & { sourceVersion?: string };

/** Keep each supplied label and version attached to its original merge witness. */
export function explainMergeLabelVersionCorrelation<L extends VersionedListing>(
  listings: readonly L[],
  mergedListings: readonly MergedListing<L>[],
): readonly MergeLabelVersionCorrelation<L>[] {
  const witnessed = explainListingMergeWitnesses(listings, mergedListings);
  return Object.freeze(
    witnessed.map((group) =>
      Object.freeze({
        id: group.id,
        primaryName: group.name,
        origin:
          group.origin === null
            ? null
            : Object.freeze({
                repo: group.origin.repo,
                ...(group.origin.path !== undefined
                  ? { path: group.origin.path }
                  : {}),
              }),
        foundOn: Object.freeze(
          [
            ...new Set(group.witnesses.map(({ listing }) => listing.source)),
          ].sort(),
        ),
        witnesses: Object.freeze(
          group.witnesses.map(({ listing, evidence, connectedThrough }) =>
            Object.freeze({
              source: listing.source,
              listingUrl: listing.listingUrl,
              name: listing.name,
              sourceVersion: listing.sourceVersion ?? null,
              evidence: Object.freeze(
                evidence.map((item) => Object.freeze({ ...item })),
              ),
              connectedThrough: Object.freeze([...connectedThrough]),
              listing,
            }),
          ),
        ),
      }),
    ),
  );
}
