import type {
  CrosswalkEntry,
  CrosswalkSiteRanks,
} from "./merge-source-rank-crosswalk.ts";

export type MergeFirstOriginSiteRank = {
  source: string;
  /** First occurrence of this merged result in the site's ranked results. */
  firstOccurrencePosition: number;
  /** First listing that explicitly matches the resolved repository and folder. */
  firstExplicitOriginPosition: number | null;
};

export type MergeFirstOriginRank = {
  id: string;
  name: string;
  attribution: CrosswalkEntry["attribution"];
  sites: MergeFirstOriginSiteRank[];
};

/** Report per-site occurrence and explicit-origin positions from an existing
 * source-rank crosswalk without changing its ordering or attribution. */
export function reportMergeFirstOriginRank(
  entry: CrosswalkEntry,
): MergeFirstOriginRank {
  return {
    id: entry.id,
    name: entry.name,
    attribution: entry.attribution,
    sites: entry.sites.map((site: CrosswalkSiteRanks) => ({
      source: site.source,
      firstOccurrencePosition: site.earliestPosition,
      firstExplicitOriginPosition:
        entry.attribution.status === "resolved"
          ? (site.occurrences.find(
              (occurrence) => occurrence.evidence === "explicit-origin",
            )?.position ?? null)
          : null,
    })),
  };
}
