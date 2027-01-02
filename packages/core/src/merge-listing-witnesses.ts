import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type ListingMergeEvidence = {
  listingUrl: string;
  kind:
    "repository-folder" | "repository-ref" | "repository-name" | "content-hash";
};

export type ListingMergeWitness<L extends MergeableListing> = {
  listing: L;
  evidence: ListingMergeEvidence[];
  /** Listing URLs along a route to a listing matching the displayed origin. */
  connectedThrough: string[];
};

export type MergedListingWitnesses<L extends MergeableListing> = {
  id: string;
  name: string;
  origin: MergedListing<L>["origin"];
  witnesses: ListingMergeWitness<L>[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Explain existing merge groups with pairwise evidence and paths to their origin. */
export function explainListingMergeWitnesses<L extends MergeableListing>(
  listings: readonly L[],
  mergedListings: readonly MergedListing<L>[],
): MergedListingWitnesses<L>[] {
  if (mergedListings.length === 0) return [];
  const suppliedListings = new Set(listings);
  const results: MergedListingWitnesses<L>[] = [];
  for (const merged of mergedListings) {
    const members = merged.listings;
    const repoRoots = new Set<string>();
    const knownFolders = new Map<string, Map<string, Set<string>>>();
    const evidenceByMember = new Map<L, ListingMergeEvidence[]>();
    const neighbors = new Map<L, Set<L>>();
    for (const listing of members) {
      evidenceByMember.set(listing, []);
      neighbors.set(listing, new Set());
      if (listing.repo !== undefined) {
        const repoKey = listing.repo.toLowerCase();
        if (suppliedListings.has(listing)) repoRoots.add(repoKey);
        if (listing.path !== undefined) {
          let byName = knownFolders.get(repoKey);
          if (byName === undefined) {
            byName = new Map();
            knownFolders.set(repoKey, byName);
          }
          let paths = byName.get(listing.name);
          if (paths === undefined) {
            paths = new Set();
            byName.set(listing.name, paths);
          }
          paths.add(listing.path);
        }
      }
    }
    const suffixPathsByKey = new Map<
      string,
      Map<string, Map<string, Set<string>>>
    >();
    const getSuffixPaths = (
      repoKey: string,
      name: string,
      refAndPath: string,
    ): Set<string> => {
      let byName = suffixPathsByKey.get(repoKey);
      if (byName === undefined) {
        byName = new Map();
        suffixPathsByKey.set(repoKey, byName);
      }
      let byRef = byName.get(name);
      if (byRef === undefined) {
        byRef = new Map();
        byName.set(name, byRef);
      }
      let cached = byRef.get(refAndPath);
      if (cached !== undefined) return cached;
      cached = new Set();
      const folders = knownFolders.get(repoKey)?.get(name);
      if (folders !== undefined) {
        let slashIndex = refAndPath.indexOf("/");
        while (slashIndex !== -1) {
          const suffix = refAndPath.slice(slashIndex + 1);
          if (folders.has(suffix)) cached.add(suffix);
          slashIndex = refAndPath.indexOf("/", slashIndex + 1);
        }
      }
      byRef.set(refAndPath, cached);
      return cached;
    };
    const link = (
      left: L,
      right: L,
      kind: ListingMergeEvidence["kind"],
    ): void => {
      if (left === right) return;
      evidenceByMember.get(left)!.push({ listingUrl: right.listingUrl, kind });
      evidenceByMember.get(right)!.push({ listingUrl: left.listingUrl, kind });
      neighbors.get(left)!.add(right);
      neighbors.get(right)!.add(left);
    };
    for (let leftIndex = 0; leftIndex < members.length; leftIndex += 1) {
      const left = members[leftIndex]!;
      for (
        let rightIndex = leftIndex + 1;
        rightIndex < members.length;
        rightIndex += 1
      ) {
        const right = members[rightIndex]!;
        const sameRepo =
          left.repo !== undefined &&
          right.repo !== undefined &&
          left.repo.toLowerCase() === right.repo.toLowerCase();
        if (
          sameRepo &&
          left.path !== undefined &&
          right.path !== undefined &&
          left.path === right.path
        ) {
          link(left, right, "repository-folder");
          continue;
        }
        if (
          sameRepo &&
          left.refAndPath !== undefined &&
          right.refAndPath !== undefined &&
          left.refAndPath === right.refAndPath &&
          left.name === right.name
        ) {
          link(left, right, "repository-ref");
          continue;
        }
        if (sameRepo && left.name === right.name) {
          const refListing = left.refAndPath !== undefined ? left : right;
          const pathListing = refListing === left ? right : left;
          if (
            refListing.refAndPath !== undefined &&
            pathListing.path !== undefined
          ) {
            const repoKey = refListing.repo!.toLowerCase();
            const suffixPaths = getSuffixPaths(
              repoKey,
              refListing.name,
              refListing.refAndPath,
            );
            const pathMatches =
              suffixPaths.has(pathListing.path) && suffixPaths.size === 1;
            const rootMatches =
              pathListing.path === "." &&
              (knownFolders.get(repoKey)?.get(refListing.name)?.has(".") ??
                false) &&
              (suffixPaths.size === 0 ||
                (suffixPaths.size === 1 && suffixPaths.has(".")));
            if (pathMatches || rootMatches) {
              link(left, right, "repository-ref");
              continue;
            }
          }
        }
        if (
          sameRepo &&
          left.name === right.name &&
          (left.path === undefined || right.path === undefined) &&
          (left.refAndPath === undefined || right.refAndPath === undefined)
        ) {
          link(left, right, "repository-name");
          continue;
        }
        const equalContent =
          left.contentHash !== undefined &&
          left.contentHash !== "" &&
          left.contentHash === right.contentHash;
        const repoLessContent =
          left.repo === undefined || right.repo === undefined;
        if (
          equalContent &&
          repoLessContent &&
          (repoRoots.size <= 1 ||
            (left.repo !== undefined && right.repo !== undefined))
        ) {
          link(left, right, "content-hash");
        }
      }
    }

    const anchors = members.filter(
      (listing) =>
        merged.origin !== null &&
        listing.repo?.toLowerCase() === merged.origin.repo &&
        (merged.origin.path === undefined ||
          listing.path === merged.origin.path),
    );
    const routes = new Map<L, string[]>();
    const queue: L[] = [...anchors];
    for (const anchor of anchors) routes.set(anchor, []);
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const current = queue[cursor]!;
      for (const next of neighbors.get(current) ?? []) {
        if (routes.has(next)) continue;
        routes.set(next, [...routes.get(current)!, current.listingUrl]);
        queue.push(next);
      }
    }
    results.push({
      id: merged.id,
      name: merged.name,
      origin: merged.origin,
      witnesses: members.map((listing) => ({
        listing,
        evidence: (evidenceByMember.get(listing) ?? []).sort(
          (left, right) =>
            compare(left.listingUrl, right.listingUrl) ||
            compare(left.kind, right.kind),
        ),
        connectedThrough: routes.get(listing) ?? [],
      })),
    });
  }
  return results;
}
