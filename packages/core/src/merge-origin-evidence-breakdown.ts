import type { MergedListing, MergeableListing } from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";

export type MergedOriginEvidenceBreakdown = {
  status: "resolved" | "ambiguous" | "absent";
  reason?: string;
  origin: { repo: string; path: string } | null;
  explicitOriginSites: string[];
  explicitRepositorySites: string[];
  contentMatchedSites: string[];
  ambiguousContentSites: string[];
  unassociatedSites: string[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

const originKey = (repo: string, path: string): string =>
  JSON.stringify([repo.toLowerCase(), path]);

/** Explain which sites state an origin and which are associated only by content. */
export function breakDownMergedListingOrigin<L extends MergeableListing>(
  selected: MergedListing<L>,
  allGroups: readonly MergedListing<L>[] = [selected],
): MergedOriginEvidenceBreakdown {
  const resolution = resolveMergedSkillOrigin(selected);
  const isResolved = resolution.status === "resolved";
  const chosen = isResolved
    ? { repo: resolution.repo, path: resolution.path }
    : null;
  const status: MergedOriginEvidenceBreakdown["status"] = isResolved
    ? "resolved"
    : resolution.reason === "multiple-repositories" ||
        resolution.reason === "multiple-folders"
      ? "ambiguous"
      : "absent";

  const explicitOriginSites = new Set<string>();
  const explicitRepositorySites = new Set<string>();
  const contentMatchedSites = new Set<string>();
  const ambiguousContentSites = new Set<string>();
  const unassociatedSites = new Set<string>();

  const originByHash = new Map<string, Set<string>>();
  for (const group of allGroups) {
    const groupResolution = resolveMergedSkillOrigin(group);
    if (groupResolution.status !== "resolved") continue;
    const resolvedOrigin = originKey(
      groupResolution.repo,
      groupResolution.path,
    );
    for (const listing of group.listings) {
      if (
        listing.repo === undefined ||
        listing.contentHash === undefined ||
        listing.contentHash === ""
      )
        continue;
      const origins =
        originByHash.get(listing.contentHash) ?? new Set<string>();
      origins.add(resolvedOrigin);
      originByHash.set(listing.contentHash, origins);
    }
  }

  for (const listing of selected.listings) {
    if (chosen !== null && listing.repo !== undefined) {
      if (listing.repo.toLowerCase() === chosen.repo.toLowerCase()) {
        if (listing.path === chosen.path) {
          explicitOriginSites.add(listing.source);
          continue;
        }
        if (listing.path === undefined) {
          explicitRepositorySites.add(listing.source);
          continue;
        }
      }
    }

    if (
      listing.repo === undefined &&
      listing.contentHash !== undefined &&
      listing.contentHash !== ""
    ) {
      const origins =
        originByHash.get(listing.contentHash) ?? new Set<string>();
      if (origins.size > 1) ambiguousContentSites.add(listing.source);
      else if (
        chosen !== null &&
        origins.has(originKey(chosen.repo, chosen.path))
      )
        contentMatchedSites.add(listing.source);
      else unassociatedSites.add(listing.source);
      continue;
    }

    unassociatedSites.add(listing.source);
  }

  const base = {
    status,
    origin: chosen,
    explicitOriginSites: [...explicitOriginSites].sort(compare),
    explicitRepositorySites: [...explicitRepositorySites].sort(compare),
    contentMatchedSites: [...contentMatchedSites].sort(compare),
    ambiguousContentSites: [...ambiguousContentSites].sort(compare),
    unassociatedSites: [...unassociatedSites].sort(compare),
  };
  return resolution.status === "resolved"
    ? base
    : { ...base, reason: resolution.reason };
}
