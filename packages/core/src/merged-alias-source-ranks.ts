import type { MergeAliasListingPairs } from "./merge-alias-listing-pairs.ts";
import type {
  CrosswalkAttribution,
  CrosswalkOccurrence,
  MergeSourceRankCrosswalk,
} from "./merge-source-rank-crosswalk.ts";

export type MergedAliasSourceRankPair = {
  readonly source: string;
  readonly listingUrl: string;
  /** Number of original listings represented by this exact source/URL pair. */
  readonly count: number;
  /** One-based positions within this source, in ascending order. */
  readonly positions: readonly number[];
  /** Original listing evidence corresponding one-for-one with positions. */
  readonly occurrences: readonly CrosswalkOccurrence[];
};

export type MergedAliasSourceRankName = Omit<
  MergeAliasListingPairs["names"][number],
  "listingPairs"
> & {
  readonly listingPairs: readonly MergedAliasSourceRankPair[];
};

/** Alias spelling and listing ranks with the merger's origin attribution. */
export type MergedAliasSourceRanks = Omit<MergeAliasListingPairs, "names"> & {
  readonly attribution: CrosswalkAttribution;
  readonly names: readonly MergedAliasSourceRankName[];
};

function pairKey(name: string, source: string, listingUrl: string): string {
  return JSON.stringify([name, source, listingUrl]);
}

/**
 * Join alias listing pairs to their original ranked occurrences. Each exact
 * spelling/source/URL pair is joined independently, retaining folder-level
 * merged results and the crosswalk's resolved, ambiguous, or absent status.
 */
export function collectMergedAliasSourceRanks(
  aliasResults: readonly MergeAliasListingPairs[],
  crosswalk: MergeSourceRankCrosswalk,
): readonly MergedAliasSourceRanks[] {
  const crosswalkById = new Map(
    crosswalk.entries.map((entry) => [entry.id, entry] as const),
  );

  return Object.freeze(
    aliasResults.map((aliasResult) => {
      const rankEntry = crosswalkById.get(aliasResult.id);
      if (rankEntry === undefined) {
        throw new Error(
          `Missing source-rank entry for merged result ${aliasResult.id}`,
        );
      }

      const occurrencesByPair = new Map<string, CrosswalkOccurrence[]>();
      for (const site of rankEntry.sites) {
        for (const occurrence of site.occurrences) {
          const key = pairKey(
            occurrence.name,
            occurrence.source,
            occurrence.listingUrl,
          );
          const occurrences = occurrencesByPair.get(key) ?? [];
          occurrences.push(occurrence);
          occurrencesByPair.set(key, occurrences);
        }
      }

      const names: MergedAliasSourceRankName[] = aliasResult.names.map(
        (nameEntry) => {
          const listingPairs: MergedAliasSourceRankPair[] =
            nameEntry.listingPairs.map((pair) => {
              const occurrences = [
                ...(occurrencesByPair.get(
                  pairKey(nameEntry.name, pair.source, pair.listingUrl),
                ) ?? []),
              ].sort((left, right) => left.position - right.position);
              return Object.freeze({
                source: pair.source,
                listingUrl: pair.listingUrl,
                count: pair.count,
                positions: Object.freeze(
                  occurrences.map((occurrence) => occurrence.position),
                ),
                occurrences: Object.freeze(occurrences),
              });
            });
          return Object.freeze({
            ...nameEntry,
            listingPairs: Object.freeze(listingPairs),
          });
        },
      );

      return Object.freeze({
        ...aliasResult,
        attribution: Object.freeze({ ...rankEntry.attribution }),
        names: Object.freeze(names),
      });
    }),
  );
}
