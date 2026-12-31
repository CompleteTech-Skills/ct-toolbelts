import type { MergedListing, MergeableListing } from "./merge-listings.ts";
import {
  resolveMergedSkillOrigin,
  type MergedSkillOrigin,
} from "./merged-skill-origin.ts";

export type ListingOriginCandidate<L extends MergeableListing> = {
  id: string;
  name: string;
  origin: MergedSkillOrigin<L>;
  otherSources: string[];
};

export type ListingOriginSourceEntry<L extends MergeableListing> = {
  source: string;
  listingUrl: string;
  candidates: ListingOriginCandidate<L>[];
};

/** Returns the stable key used by the reverse lookup map. */
export function listingOriginSourceKey(
  source: string,
  listingUrl: string,
): string {
  return JSON.stringify([source, listingUrl]);
}

/** A deterministic index from one site's listing URL to its merged skills. */
export function listingOriginToSourceLookup<L extends MergeableListing>(
  merged: readonly MergedListing<L>[],
): Map<string, ListingOriginSourceEntry<L>> {
  const entries = new Map<string, ListingOriginSourceEntry<L>>();

  for (const skill of merged) {
    const origin = resolveMergedSkillOrigin(skill);
    for (const listing of skill.listings) {
      const key = listingOriginSourceKey(listing.source, listing.listingUrl);
      let entry = entries.get(key);
      if (entry === undefined) {
        entry = {
          source: listing.source,
          listingUrl: listing.listingUrl,
          candidates: [],
        };
        entries.set(key, entry);
      }
      if (entry.candidates.some((candidate) => candidate.id === skill.id))
        continue;
      entry.candidates.push({
        id: skill.id,
        name: skill.name,
        origin,
        otherSources: skill.foundOn.filter(
          (source) => source !== listing.source,
        ),
      });
    }
  }

  const ordered = [...entries].sort(([left], [right]) => compare(left, right));
  for (const [, entry] of ordered) {
    entry.candidates.sort((left, right) => compare(left.id, right.id));
  }
  return new Map(ordered);
}

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
