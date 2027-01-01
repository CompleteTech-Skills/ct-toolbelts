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
    for (const listing of members) {
      if (suppliedListings.has(listing) && listing.repo !== undefined) {
        repoRoots.add(listing.repo.toLowerCase());
      }
    }
    // Each position is a separate witness, even if the object or URL repeats.
    const evidenceByMember = members.map((): ListingMergeEvidence[] => []);
    const neighbors = members.map((): number[] => []);
    const link = (
      left: number,
      right: number,
      kind: ListingMergeEvidence["kind"],
    ): void => {
      evidenceByMember[left].push({
        listingUrl: members[right].listingUrl,
        kind,
      });
      evidenceByMember[right].push({
        listingUrl: members[left].listingUrl,
        kind,
      });
      neighbors[left].push(right);
      neighbors[right].push(left);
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
          link(leftIndex, rightIndex, "repository-folder");
          continue;
        }
        if (
          sameRepo &&
          left.refAndPath !== undefined &&
          right.refAndPath !== undefined &&
          left.refAndPath === right.refAndPath &&
          left.name === right.name
        ) {
          link(leftIndex, rightIndex, "repository-ref");
          continue;
        }
        if (sameRepo && left.name === right.name) {
          const refListing = left.refAndPath !== undefined ? left : right;
          const pathListing = refListing === left ? right : left;
          if (
            refListing.refAndPath !== undefined &&
            pathListing.path !== undefined
          ) {
            const suffixPaths = new Set(
              members.flatMap((candidate) =>
                candidate.repo?.toLowerCase() ===
                  refListing.repo!.toLowerCase() &&
                candidate.name === refListing.name &&
                candidate.path !== undefined &&
                refListing
                  .refAndPath!.split("/")
                  .some(
                    (_, start, parts) =>
                      start > 0 &&
                      parts.slice(start).join("/") === candidate.path,
                  )
                  ? [candidate.path]
                  : [],
              ),
            );
            const pathMatches =
              pathListing.path !== undefined &&
              suffixPaths.has(pathListing.path) &&
              suffixPaths.size === 1;
            const rootMatches =
              pathListing.path === "." &&
              members.some(
                (candidate) =>
                  candidate.repo?.toLowerCase() ===
                    refListing.repo!.toLowerCase() &&
                  candidate.name === refListing.name &&
                  candidate.path === ".",
              ) &&
              (suffixPaths.size === 0 ||
                (suffixPaths.size === 1 && suffixPaths.has(".")));
            if (pathMatches || rootMatches) {
              link(leftIndex, rightIndex, "repository-ref");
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
          link(leftIndex, rightIndex, "repository-name");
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
          link(leftIndex, rightIndex, "content-hash");
        }
      }
    }

    const routes: (string[] | undefined)[] = [];
    const queue: number[] = [];
    for (const [index, listing] of members.entries()) {
      if (
        merged.origin !== null &&
        listing.repo?.toLowerCase() === merged.origin.repo &&
        (merged.origin.path === undefined ||
          listing.path === merged.origin.path)
      ) {
        routes[index] = [];
        queue.push(index);
      }
    }
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const current = queue[cursor]!;
      for (const next of neighbors[current]) {
        if (routes[next] !== undefined) continue;
        routes[next] = [...routes[current]!, members[current].listingUrl];
        queue.push(next);
      }
    }
    results.push({
      id: merged.id,
      name: merged.name,
      origin: merged.origin,
      witnesses: members.map((listing, index) => ({
        listing,
        evidence: evidenceByMember[index].sort(
          (left, right) =>
            compare(left.listingUrl, right.listingUrl) ||
            compare(left.kind, right.kind),
        ),
        connectedThrough: routes[index] ?? [],
      })),
    });
  }
  return results;
}
