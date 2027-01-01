import type { MergeableListing, MergedListing } from "./merge-listings.ts";
import { resolveMergedSkillOrigin } from "./merged-skill-origin.ts";

export type LateOriginRankCandidate = {
  /** One-based position in the actual current merge output. */
  currentPosition: number;
  /** Exact install origin when the current merged evidence resolves one. */
  origin: { repo: string; path: string } | null;
};

export type LateOriginRankWitness = {
  source: string;
  listingUrl: string;
};

export type LateOriginRankRecovery = {
  /** One-based position in the actual previous merge output. */
  previousPosition: number;
  /** One-based position when there is exactly one current candidate. */
  currentPosition: number | null;
  status: "resolved" | "ambiguous" | "unresolved";
  /** Exact origin only when the transition has one resolved candidate. */
  origin: { repo: string; path: string } | null;
  /** Every current row supported by the preserved source and listing URL. */
  candidates: LateOriginRankCandidate[];
  witnesses: LateOriginRankWitness[];
};

function witnessKey(
  listing: Pick<MergeableListing, "source" | "listingUrl">,
): string {
  return JSON.stringify([listing.source, listing.listingUrl]);
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function hasOriginalWitness<L extends MergeableListing>(
  listing: L,
  originalWitnesses: ReadonlySet<string>,
): boolean {
  return originalWitnesses.has(witnessKey(listing));
}

/**
 * Explain rank changes for previous repo-less merge rows using only preserved
 * source and listing URL witnesses. Positions are taken from the supplied merge
 * outputs; this function neither re-ranks nor mutates either input array.
 */
export function explainLateOriginRankRecovery<L extends MergeableListing>(
  previousMerged: readonly MergedListing<L>[],
  previousListings: readonly L[],
  currentMerged: readonly MergedListing<L>[],
  currentListings: readonly L[],
): LateOriginRankRecovery[] {
  const previousInputWitnesses = new Set(previousListings.map(witnessKey));
  const currentInputWitnesses = new Set(currentListings.map(witnessKey));
  const currentWitnessesByGroup = currentMerged.map(
    (group) =>
      new Set(
        group.listings
          .filter((listing) =>
            hasOriginalWitness(listing, currentInputWitnesses),
          )
          .map(witnessKey),
      ),
  );

  const recoveries: LateOriginRankRecovery[] = [];
  for (
    let previousIndex = 0;
    previousIndex < previousMerged.length;
    previousIndex += 1
  ) {
    const previous = previousMerged[previousIndex]!;
    const previousOrigin = resolveMergedSkillOrigin(previous);
    if (
      previousOrigin.status !== "unresolved" ||
      previousOrigin.reason !== "no-original-repository"
    ) {
      continue;
    }

    const witnessesByKey = new Map<string, LateOriginRankWitness>();
    for (const listing of previous.listings) {
      if (!hasOriginalWitness(listing, previousInputWitnesses)) continue;
      witnessesByKey.set(witnessKey(listing), {
        source: listing.source,
        listingUrl: listing.listingUrl,
      });
    }
    if (witnessesByKey.size === 0) continue;

    const candidates: LateOriginRankCandidate[] = [];
    for (
      let currentIndex = 0;
      currentIndex < currentMerged.length;
      currentIndex += 1
    ) {
      const groupWitnesses = currentWitnessesByGroup[currentIndex]!;
      if (![...witnessesByKey.keys()].some((key) => groupWitnesses.has(key)))
        continue;
      const resolution = resolveMergedSkillOrigin(currentMerged[currentIndex]!);
      candidates.push({
        currentPosition: currentIndex + 1,
        origin:
          resolution.status === "resolved"
            ? { repo: resolution.repo, path: resolution.path }
            : null,
      });
    }
    if (candidates.length === 0) continue;

    const soleCandidate = candidates.length === 1 ? candidates[0]! : null;
    const resolved = soleCandidate?.origin !== null && soleCandidate !== null;
    recoveries.push({
      previousPosition: previousIndex + 1,
      currentPosition: soleCandidate?.currentPosition ?? null,
      status:
        candidates.length > 1
          ? "ambiguous"
          : resolved
            ? "resolved"
            : "unresolved",
      origin: resolved ? soleCandidate.origin : null,
      candidates,
      witnesses: [...witnessesByKey.values()].sort(
        (left, right) =>
          compare(left.source, right.source) ||
          compare(left.listingUrl, right.listingUrl),
      ),
    });
  }
  return recoveries;
}
