import type { MergeableListing, MergedListing } from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";

export type MergeSiteOrigin = { repo: string; path?: string };

export type MergeSiteResultReference = {
  resultPosition: number;
  id: string;
  listingUrl: string;
  origin: MergeSiteOrigin | null;
};

export type MergeSiteNameSeparation = {
  name: string;
  first: MergeSiteResultReference;
  second: MergeSiteResultReference;
};

export type MergeSiteAgreement = {
  firstSite: string;
  secondSite: string;
  sharedResultCount: number;
  sharedExactOrigins: readonly MergeSiteOrigin[];
  sharedUnknownOriginResultCount: number;
  sameNameSeparateResults: readonly MergeSiteNameSeparation[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function originKey(origin: MergeSiteOrigin): string {
  return JSON.stringify([origin.repo, origin.path ?? null]);
}

type PairStats = {
  sharedResultCount: number;
  sharedOrigins: Map<string, MergeSiteOrigin>;
  sharedUnknownOriginResultCount: number;
};

function getOrCreateMap<K, V>(
  outer: Map<K, Map<string, V>>,
  key: K,
): Map<string, V> {
  let inner = outer.get(key);
  if (inner === undefined) {
    inner = new Map<string, V>();
    outer.set(key, inner);
  }
  return inner;
}

/** Compare sites using existing merged results without changing merge identity or data. */
export function describeMergeSiteAgreement<L extends MergeableListing>(
  mergedResults: readonly MergedListing<L>[],
): MergeSiteAgreement[] {
  const bySiteAndName = new Map<
    string,
    Map<string, MergeSiteResultReference[]>
  >();
  const sharedByPair = new Map<string, Map<string, PairStats>>();

  for (let position = 0; position < mergedResults.length; position += 1) {
    const merged = mergedResults[position]!;
    const { id, origin, listings } = merged;
    const perSite = new Map<string, Map<string, MergeSiteResultReference>>();

    for (const listing of listings) {
      const site = listing.source;
      const name = listing.name;
      const listingUrl = listing.listingUrl;
      const siteReps = getOrCreateMap(perSite, site);
      const current = siteReps.get(name);
      if (current !== undefined && compare(current.listingUrl, listingUrl) <= 0)
        continue;
      siteReps.set(name, {
        resultPosition: position + 1,
        id,
        listingUrl,
        origin,
      });
    }

    for (const [site, reps] of perSite) {
      const byName = getOrCreateMap(bySiteAndName, site);
      for (const [name, ref] of reps) {
        let refs = byName.get(name);
        if (refs === undefined) {
          refs = [];
          byName.set(name, refs);
        }
        refs.push(ref);
      }
    }

    if (perSite.size < 2) continue;

    const presentSites = [...perSite.keys()].sort(compare);
    const resolvedOrigin = resolveMergedSkillOrigin(merged);
    const exactOriginKey =
      resolvedOrigin.status === "resolved"
        ? originKey({ repo: resolvedOrigin.repo, path: resolvedOrigin.path })
        : undefined;

    for (
      let firstIndex = 0;
      firstIndex < presentSites.length;
      firstIndex += 1
    ) {
      const firstSite = presentSites[firstIndex]!;
      const statsForFirst = getOrCreateMap(sharedByPair, firstSite);
      for (
        let secondIndex = firstIndex + 1;
        secondIndex < presentSites.length;
        secondIndex += 1
      ) {
        const secondSite = presentSites[secondIndex]!;
        let stats = statsForFirst.get(secondSite);
        if (stats === undefined) {
          stats = {
            sharedResultCount: 0,
            sharedOrigins: new Map<string, MergeSiteOrigin>(),
            sharedUnknownOriginResultCount: 0,
          };
          statsForFirst.set(secondSite, stats);
        }
        stats.sharedResultCount += 1;
        if (resolvedOrigin.status !== "resolved") {
          stats.sharedUnknownOriginResultCount += 1;
        } else {
          stats.sharedOrigins.set(exactOriginKey!, {
            repo: resolvedOrigin.repo,
            path: resolvedOrigin.path,
          });
        }
      }
    }
  }

  const sites = [...bySiteAndName.keys()].sort(compare);
  const report: MergeSiteAgreement[] = [];

  for (let firstIndex = 0; firstIndex < sites.length; firstIndex += 1) {
    const firstSite = sites[firstIndex]!;
    const firstByName = bySiteAndName.get(firstSite)!;
    const statsForFirst = sharedByPair.get(firstSite);

    for (
      let secondIndex = firstIndex + 1;
      secondIndex < sites.length;
      secondIndex += 1
    ) {
      const secondSite = sites[secondIndex]!;
      const secondByName = bySiteAndName.get(secondSite)!;
      const stats = statsForFirst?.get(secondSite);
      const sameNameSeparateResults: MergeSiteNameSeparation[] = [];

      const iterateFirst = firstByName.size <= secondByName.size;
      const smallerByName = iterateFirst ? firstByName : secondByName;
      const largerByName = iterateFirst ? secondByName : firstByName;

      for (const [name, smallerRefs] of smallerByName) {
        const largerRefs = largerByName.get(name);
        if (largerRefs === undefined) continue;
        const firstRefs = iterateFirst ? smallerRefs : largerRefs;
        const secondRefs = iterateFirst ? largerRefs : smallerRefs;
        for (const first of firstRefs) {
          for (const second of secondRefs) {
            if (first.resultPosition === second.resultPosition) continue;
            sameNameSeparateResults.push({ name, first, second });
          }
        }
      }

      sameNameSeparateResults.sort(
        (left, right) =>
          left.first.resultPosition - right.first.resultPosition ||
          left.second.resultPosition - right.second.resultPosition ||
          compare(left.name, right.name),
      );

      report.push({
        firstSite,
        secondSite,
        sharedResultCount: stats?.sharedResultCount ?? 0,
        sharedExactOrigins: stats
          ? [...stats.sharedOrigins.values()].sort(
              (left, right) =>
                compare(left.repo, right.repo) ||
                compare(left.path ?? "", right.path ?? ""),
            )
          : [],
        sharedUnknownOriginResultCount:
          stats?.sharedUnknownOriginResultCount ?? 0,
        sameNameSeparateResults,
      });
    }
  }

  return report;
}
