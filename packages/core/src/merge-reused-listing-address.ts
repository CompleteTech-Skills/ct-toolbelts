import { mergeListings, type MergeableListing } from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";

export type ReusedListingFolder = {
  repo: string;
  path: string;
};

export type ReusedListingResult = {
  id: string;
  names: string[];
  folders: ReusedListingFolder[];
};

export type ReusedListingAddress = {
  source: string;
  listingUrl: string;
  status: "same-origin" | "confirmed-differences" | "unresolved";
  results: ReusedListingResult[];
};

/** Stable key for an exact source and listing URL pair. */
export function reusedListingAddressKey(
  source: string,
  listingUrl: string,
): string {
  return JSON.stringify([source, listingUrl]);
}

/**
 * Find source listing addresses that point to multiple distinct merged results.
 * Names and folders come from preserved listings; this report never selects an
 * installation target.
 */
export function mergeReusedListingAddresses<L extends MergeableListing>(
  listings: readonly L[],
): Map<string, ReusedListingAddress> {
  const merged = mergeListings(listings);
  const addresses = new Map<
    string,
    Map<
      string,
      {
        merged: (typeof merged)[number];
        names: Set<string>;
        folders: Map<string, ReusedListingFolder>;
      }
    >
  >();

  for (const result of merged) {
    for (const listing of result.listings) {
      const key = reusedListingAddressKey(listing.source, listing.listingUrl);
      let candidates = addresses.get(key);
      if (candidates === undefined) {
        candidates = new Map();
        addresses.set(key, candidates);
      }
      let candidate = candidates.get(result.id);
      if (candidate === undefined) {
        candidate = { merged: result, names: new Set(), folders: new Map() };
        candidates.set(result.id, candidate);
      }
      candidate.names.add(listing.name);
      if (listing.repo !== undefined && listing.path !== undefined) {
        const folder = { repo: listing.repo.toLowerCase(), path: listing.path };
        candidate.folders.set(
          JSON.stringify([folder.repo, folder.path]),
          folder,
        );
      }
    }
  }

  const output = new Map<string, ReusedListingAddress>();
  for (const [key, candidates] of [...addresses].sort(([a], [b]) =>
    compare(a, b),
  )) {
    if (candidates.size < 2) continue;
    const results = [...candidates.values()]
      .sort((left, right) => compare(left.merged.id, right.merged.id))
      .map((candidate) => {
        const resolved = resolveMergedSkillOrigin(candidate.merged);
        const folders = new Map(candidate.folders);
        if (resolved.status === "resolved") {
          const folder = { repo: resolved.repo, path: resolved.path };
          folders.set(JSON.stringify([folder.repo, folder.path]), folder);
        }
        return {
          id: candidate.merged.id,
          names: [...candidate.names].sort(compare),
          folders: [...folders.values()].sort(
            (left, right) =>
              compare(left.repo, right.repo) || compare(left.path, right.path),
          ),
        };
      });
    const folderKeys = new Set(
      results.flatMap((result) =>
        result.folders.map((folder) =>
          JSON.stringify([folder.repo, folder.path]),
        ),
      ),
    );
    const unresolved = [...candidates.values()].some(
      (candidate) =>
        resolveMergedSkillOrigin(candidate.merged).status === "unresolved",
    );
    const status =
      folderKeys.size > 1
        ? "confirmed-differences"
        : unresolved
          ? "unresolved"
          : "same-origin";
    const [source, listingUrl] = JSON.parse(key) as [string, string];
    output.set(key, { source, listingUrl, status, results });
  }
  return output;
}

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
