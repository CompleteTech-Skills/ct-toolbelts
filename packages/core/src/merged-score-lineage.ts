import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type ScoreLineageListing = MergeableListing & {
  scores?: readonly {
    label: string;
    value: number | string;
    max?: number;
  }[];
};

export type MergedScoreObservation = {
  source: string;
  listingUrl: string;
  label: string;
  value: number | string;
  max?: number;
};

export type MergedScoreLineage = {
  id: string;
  observations: readonly MergedScoreObservation[];
  missing: readonly { source: string; listingUrl: string }[];
};

/** Project each published score back to its exact contributing listing. */
export function projectMergedScoreLineage<L extends ScoreLineageListing>(
  merged: MergedListing<L>,
): MergedScoreLineage {
  const observations: MergedScoreObservation[] = [];
  const missing: { source: string; listingUrl: string }[] = [];

  for (const listing of merged.listings) {
    if (listing.scores === undefined || listing.scores.length === 0) {
      missing.push({ source: listing.source, listingUrl: listing.listingUrl });
      continue;
    }
    for (const score of listing.scores) {
      observations.push({
        source: listing.source,
        listingUrl: listing.listingUrl,
        label: score.label,
        value: score.value,
        ...(score.max !== undefined ? { max: score.max } : {}),
      });
    }
  }

  return { id: merged.id, observations, missing };
}

/** Project score lineage for all merged results in mergeListings order. */
export function collectMergedScoreLineage<L extends ScoreLineageListing>(
  mergedResults: readonly MergedListing<L>[],
): readonly MergedScoreLineage[] {
  return mergedResults.map(projectMergedScoreLineage);
}
