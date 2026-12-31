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

function representativesByName<L extends MergeableListing>(
  merged: MergedListing<L>,
  position: number,
  site: string,
): Map<string, MergeSiteResultReference> {
  const representatives = new Map<string, MergeSiteResultReference>();
  for (const listing of merged.listings) {
    if (listing.source !== site) continue;
    const current = representatives.get(listing.name);
    if (
      current !== undefined &&
      compare(current.listingUrl, listing.listingUrl) <= 0
    )
      continue;
    representatives.set(listing.name, {
      resultPosition: position + 1,
      id: merged.id,
      listingUrl: listing.listingUrl,
      origin: merged.origin,
    });
  }
  return representatives;
}

/** Compare sites using existing merged results without changing merge identity or data. */
export function describeMergeSiteAgreement<L extends MergeableListing>(
  mergedResults: readonly MergedListing<L>[],
): MergeSiteAgreement[] {
  const sites = [
    ...new Set(
      mergedResults.flatMap((merged) =>
        merged.listings.map(({ source }) => source),
      ),
    ),
  ].sort(compare);
  const report: MergeSiteAgreement[] = [];

  for (let firstIndex = 0; firstIndex < sites.length; firstIndex += 1) {
    const firstSite = sites[firstIndex]!;
    for (
      let secondIndex = firstIndex + 1;
      secondIndex < sites.length;
      secondIndex += 1
    ) {
      const secondSite = sites[secondIndex]!;
      const sharedOrigins = new Map<string, MergeSiteOrigin>();
      let sharedResultCount = 0;
      let sharedUnknownOriginResultCount = 0;

      for (const merged of mergedResults) {
        const hasFirst = merged.listings.some(
          ({ source }) => source === firstSite,
        );
        const hasSecond = merged.listings.some(
          ({ source }) => source === secondSite,
        );
        if (!hasFirst || !hasSecond) continue;
        sharedResultCount += 1;
        const origin = resolveMergedSkillOrigin(merged);
        if (origin.status !== "resolved") {
          sharedUnknownOriginResultCount += 1;
        } else {
          const exactOrigin = { repo: origin.repo, path: origin.path };
          sharedOrigins.set(originKey(exactOrigin), exactOrigin);
        }
      }

      const sameNameSeparateResults: MergeSiteNameSeparation[] = [];
      for (
        let firstPosition = 0;
        firstPosition < mergedResults.length;
        firstPosition += 1
      ) {
        const firstMerged = mergedResults[firstPosition]!;
        const firstByName = representativesByName(
          firstMerged,
          firstPosition,
          firstSite,
        );
        if (firstByName.size === 0) continue;
        for (
          let secondPosition = 0;
          secondPosition < mergedResults.length;
          secondPosition += 1
        ) {
          if (firstPosition === secondPosition) continue;
          const secondMerged = mergedResults[secondPosition]!;
          const secondByName = representativesByName(
            secondMerged,
            secondPosition,
            secondSite,
          );
          for (const name of [...firstByName.keys()].sort(compare)) {
            const first = firstByName.get(name)!;
            const second = secondByName.get(name);
            if (second === undefined) continue;
            sameNameSeparateResults.push({ name, first, second });
          }
        }
      }

      report.push({
        firstSite,
        secondSite,
        sharedResultCount,
        sharedExactOrigins: [...sharedOrigins.values()].sort(
          (left, right) =>
            compare(left.repo, right.repo) ||
            compare(left.path ?? "", right.path ?? ""),
        ),
        sharedUnknownOriginResultCount,
        sameNameSeparateResults,
      });
    }
  }

  return report;
}
