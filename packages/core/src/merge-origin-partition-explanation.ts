import {
  mergeListings,
  type MergeableListing,
  type MergedListing,
} from "./merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "./merged-skill-origin.ts";

type ExplicitOriginEvidence = {
  repo: string;
  path: string;
  sites: string[];
};

type RefAndPathEvidence = {
  repo: string;
  refAndPath: string;
  sites: string[];
};

export type MergedSkillOriginExplanation = {
  id: string;
  name: string;
  foundOn: string[];
  origin: MergedSkillOrigin;
  evidence: {
    chosenOriginSites: string[];
    contentMatchSites: string[];
    explicitOrigins: ExplicitOriginEvidence[];
    refAndPathMatches: RefAndPathEvidence[];
  };
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/** Explain which preserved listings support each merge, without exposing listing data. */
export function explainMergedSkillOrigins<L extends MergeableListing>(
  listings: readonly L[],
): MergedSkillOriginExplanation[] {
  const hashesWithRepository = new Set(
    listings
      .filter((listing) => listing.repo !== undefined && listing.contentHash)
      .map((listing) => listing.contentHash!),
  );
  return mergeListings(listings).map((merged) => {
    const sitesWithRepository = new Set(
      merged.listings
        .filter((listing) => listing.repo !== undefined)
        .map((listing) => listing.source),
    );
    const contentMatchSites = new Set(
      merged.listings
        .filter(
          (listing) =>
            listing.repo === undefined &&
            !sitesWithRepository.has(listing.source) &&
            listing.contentHash !== undefined &&
            listing.contentHash !== "" &&
            hashesWithRepository.has(listing.contentHash),
        )
        .map((listing) => listing.source),
    );
    return explainMerged(merged, contentMatchSites);
  });
}

function explainMerged<L extends MergeableListing>(
  merged: MergedListing<L>,
  contentMatchSites: ReadonlySet<string>,
): MergedSkillOriginExplanation {
  const origin = resolveMergedSkillOrigin(merged);
  const foundOn = [...merged.foundOn];
  const explicit = new Map<string, ExplicitOriginEvidence>();
  const refMatches = new Map<string, RefAndPathEvidence>();
  const contentSites = new Set<string>();

  for (const listing of merged.listings) {
    if (listing.repo !== undefined && listing.path !== undefined) {
      const repo = listing.repo.toLowerCase();
      const key = JSON.stringify([repo, listing.path]);
      const evidence = explicit.get(key) ?? {
        repo,
        path: listing.path,
        sites: [],
      };
      if (!evidence.sites.includes(listing.source))
        evidence.sites.push(listing.source);
      explicit.set(key, evidence);
    }
    if (listing.repo !== undefined && listing.refAndPath !== undefined) {
      const repo = listing.repo.toLowerCase();
      const key = JSON.stringify([repo, listing.refAndPath]);
      const evidence = refMatches.get(key) ?? {
        repo,
        refAndPath: listing.refAndPath,
        sites: [],
      };
      if (!evidence.sites.includes(listing.source))
        evidence.sites.push(listing.source);
      refMatches.set(key, evidence);
    }
    if (listing.repo === undefined && contentMatchSites.has(listing.source))
      contentSites.add(listing.source);
  }

  const chosenOriginSites =
    origin.status === "resolved"
      ? (explicit.get(JSON.stringify([origin.repo, origin.path]))?.sites ?? [])
      : [];

  return {
    id: merged.id,
    name: merged.name,
    foundOn,
    origin,
    evidence: {
      chosenOriginSites: foundOn.filter((site) =>
        chosenOriginSites.includes(site),
      ),
      contentMatchSites: foundOn.filter((site) => contentSites.has(site)),
      explicitOrigins: [...explicit.values()]
        .map((item) => ({
          ...item,
          sites: foundOn.filter((site) => item.sites.includes(site)),
        }))
        .sort(
          (left, right) =>
            compare(left.repo, right.repo) || compare(left.path, right.path),
        ),
      refAndPathMatches: [...refMatches.values()]
        .map((item) => ({
          ...item,
          sites: foundOn.filter((site) => item.sites.includes(site)),
        }))
        .sort(
          (left, right) =>
            compare(left.repo, right.repo) ||
            compare(left.refAndPath, right.refAndPath),
        ),
    },
  };
}
