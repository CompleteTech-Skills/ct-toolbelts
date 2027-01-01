import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "./merged-skill-origin.ts";
import type {
  ListingMergeEvidence,
  MergedListingWitnesses,
} from "./merge-listing-witnesses.ts";
import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type OriginalSkillFolder = { repo: string; path: string };

export type OriginEvidenceLocation<L extends MergeableListing> = {
  source: string;
  listingUrl: string;
  listing: L;
  evidence: ListingMergeEvidence[];
  connectedThrough: string[];
};

export type MergedOriginEvidenceResult<L extends MergeableListing> = {
  merged: MergedListing<L>;
  origin: MergedSkillOrigin<L>;
  direct: OriginEvidenceLocation<L>[];
  indirect: OriginEvidenceLocation<L>[];
  ambiguous: OriginEvidenceLocation<L>[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function location<L extends MergeableListing>(
  listing: L,
  evidence: ListingMergeEvidence[],
  connectedThrough: string[],
): OriginEvidenceLocation<L> {
  return {
    source: listing.source,
    listingUrl: listing.listingUrl,
    listing,
    connectedThrough: [...connectedThrough],
    evidence: [...evidence].sort(
      (left, right) =>
        compare(left.kind, right.kind) ||
        compare(left.listingUrl, right.listingUrl),
    ),
  };
}

/** Find merged results that cite a folder, preserving direct, indirect, and ambiguous evidence. */
export function lookupMergedResultsByOriginFolder<L extends MergeableListing>(
  mergedListings: readonly MergedListing<L>[],
  witnesses: readonly MergedListingWitnesses<L>[],
  folder: OriginalSkillFolder,
): MergedOriginEvidenceResult<L>[] {
  const normalizedRepo = folder.repo.toLowerCase();
  const witnessById = new Map(witnesses.map((group) => [group.id, group]));
  const directListings = mergedListings.flatMap((merged) =>
    merged.listings
      .filter(
        (listing) =>
          listing.repo?.toLowerCase() === normalizedRepo &&
          listing.path === folder.path,
      )
      .map((listing) => ({ merged, listing })),
  );
  if (directListings.length === 0) return [];

  const targetHashes = new Set(
    directListings.flatMap(({ listing }) =>
      listing.contentHash === undefined || listing.contentHash === ""
        ? []
        : [listing.contentHash],
    ),
  );
  const destinationsByHash = new Map<string, Set<string>>();
  for (const merged of mergedListings) {
    for (const listing of merged.listings) {
      if (listing.contentHash === undefined || listing.contentHash === "")
        continue;
      if (listing.repo !== undefined && listing.path !== undefined) {
        const destinations =
          destinationsByHash.get(listing.contentHash) ?? new Set<string>();
        destinations.add(
          JSON.stringify([listing.repo.toLowerCase(), listing.path]),
        );
        destinationsByHash.set(listing.contentHash, destinations);
      }
    }
  }

  const results: MergedOriginEvidenceResult<L>[] = [];
  for (const merged of mergedListings) {
    const group = witnessById.get(merged.id);
    if (group === undefined) continue;
    const direct = group.witnesses
      .filter(
        ({ listing }) =>
          listing.repo?.toLowerCase() === normalizedRepo &&
          listing.path === folder.path,
      )
      .map(({ listing, evidence, connectedThrough }) =>
        location(listing, evidence, connectedThrough),
      );
    const indirect = group.witnesses
      .filter(({ listing, connectedThrough }) => {
        if (
          listing.repo?.toLowerCase() === normalizedRepo &&
          listing.path === folder.path
        )
          return false;
        return connectedThrough.length > 0;
      })
      .map(({ listing, evidence, connectedThrough }) =>
        location(listing, evidence, connectedThrough),
      );
    if (direct.length > 0 || indirect.length > 0) {
      results.push({
        merged,
        origin: resolveOrigin(merged),
        direct: sortLocations(direct),
        indirect: sortLocations(indirect),
        ambiguous: [],
      });
    }
  }

  for (const merged of mergedListings) {
    const group = witnessById.get(merged.id);
    if (group === undefined) continue;
    const ambiguous = group.witnesses
      .filter(({ listing }) => {
        if (listing.repo !== undefined || listing.contentHash === undefined)
          return false;
        return (
          targetHashes.has(listing.contentHash) &&
          (destinationsByHash.get(listing.contentHash)?.size ?? 0) > 1
        );
      })
      .map(({ listing, evidence, connectedThrough }) =>
        location(listing, evidence, connectedThrough),
      );
    if (ambiguous.length === 0) continue;
    const existing = results.find((result) => result.merged.id === merged.id);
    if (existing !== undefined) existing.ambiguous = sortLocations(ambiguous);
    else
      results.push({
        merged,
        origin: resolveOrigin(merged),
        direct: [],
        indirect: [],
        ambiguous: sortLocations(ambiguous),
      });
  }
  return results.sort((left, right) =>
    compare(left.merged.id, right.merged.id),
  );
}

function resolveOrigin<L extends MergeableListing>(
  merged: MergedListing<L>,
): MergedSkillOrigin<L> {
  return resolveMergedSkillOrigin(merged);
}

function sortLocations<L extends MergeableListing>(
  locations: OriginEvidenceLocation<L>[],
): OriginEvidenceLocation<L>[] {
  return locations.sort(
    (left, right) =>
      compare(left.source, right.source) ||
      compare(left.listingUrl, right.listingUrl),
  );
}
