import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import { mergeListings } from "./merge-listings.ts";
import type { SearchAllResult, SkippedSource } from "./parallel-search.ts";

export type ParallelRetryUsefulSiteGainSource =
  | {
      source: string;
      originalReason: SkippedSource["reason"];
      status: "still-incomplete";
    }
  | {
      source: string;
      originalReason: SkippedSource["reason"];
      status: "recovered-empty" | "no-additional-skills" | "useful";
      newSkills: number;
      additionalSites: number;
    };

export type ParallelRetryUsefulSiteGain = {
  sources: ParallelRetryUsefulSiteGainSource[];
  stillIncomplete: string[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function listingEvidenceKey(listing: SourceListing): string {
  const canonicalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonicalize);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .sort(([left], [right]) => compare(left, right))
          .map(([name, item]) => [name, canonicalize(item)]),
      );
    }
    return value;
  };
  return JSON.stringify(canonicalize(listing));
}

/**
 * Reports whether retried skipped sources added distinct merged skills or
 * another source listing for a skill already supplied by a deadline peer.
 * Multiple recovery snapshots are folded by source, independent of completion
 * order. Listing identity and evidence come from `mergeListings`.
 */
export function explainParallelRetryUsefulSiteGain(
  atDeadline: SearchAllResult<SourceListing>,
  recoveries:
    SearchAllResult<SourceListing> | readonly SearchAllResult<SourceListing>[],
): ParallelRetryUsefulSiteGain {
  const attempts: readonly SearchAllResult<SourceListing>[] = Array.isArray(
    recoveries,
  )
    ? (recoveries as readonly SearchAllResult<SourceListing>[])
    : [recoveries as SearchAllResult<SourceListing>];
  const originalSkipped = new Map<string, SkippedSource>();
  for (const skipped of atDeadline.skipped) {
    if (originalSkipped.has(skipped.source)) {
      throw new RangeError("deadline skipped source names must be unique");
    }
    originalSkipped.set(skipped.source, skipped);
  }

  const recoveredBySource = new Map<string, SourceListing[]>();
  const recoveredSuccessfully = new Set<string>();
  const recoveredWithRows = new Set<string>();
  const deadlineEvidenceBySource = new Map<string, Set<string>>();
  for (const entry of atDeadline.found) {
    if (!originalSkipped.has(entry.source)) continue;
    const evidence = deadlineEvidenceBySource.get(entry.source) ?? new Set();
    for (const row of entry.results) evidence.add(listingEvidenceKey(row));
    deadlineEvidenceBySource.set(entry.source, evidence);
  }
  for (const attempt of attempts) {
    const skippedSources = new Set(attempt.skipped.map(({ source }) => source));
    for (const entry of attempt.found) {
      if (!originalSkipped.has(entry.source)) continue;
      if (skippedSources.has(entry.source)) continue;
      recoveredSuccessfully.add(entry.source);
      if (entry.results.length > 0) recoveredWithRows.add(entry.source);
      const rows = recoveredBySource.get(entry.source) ?? [];
      const knownEvidence = new Set([
        ...(deadlineEvidenceBySource.get(entry.source) ?? []),
        ...rows.map(listingEvidenceKey),
      ]);
      for (const row of entry.results) {
        const evidence = listingEvidenceKey(row);
        if (knownEvidence.has(evidence)) continue;
        knownEvidence.add(evidence);
        rows.push(row);
      }
      recoveredBySource.set(entry.source, rows);
    }
  }

  const peerListings = atDeadline.found.flatMap(({ results }) => results);
  const peerGroups = mergeListings(peerListings);
  const peerGroupByListing = new Map<SourceListing, number>();
  peerGroups.forEach((group, index) => {
    for (const listing of group.listings)
      peerGroupByListing.set(listing, index);
  });
  const sources: ParallelRetryUsefulSiteGainSource[] = [];

  for (const [source, skipped] of [...originalSkipped].sort(([a], [b]) =>
    compare(a, b),
  )) {
    if (!recoveredSuccessfully.has(source)) {
      sources.push({
        source,
        originalReason: skipped.reason,
        status: "still-incomplete",
      });
      continue;
    }

    const rows = recoveredBySource.get(source) ?? [];
    if (!recoveredWithRows.has(source)) {
      sources.push({
        source,
        originalReason: skipped.reason,
        status: "recovered-empty",
        newSkills: 0,
        additionalSites: 0,
      });
      continue;
    }

    const combined = mergeListings([...peerListings, ...rows]);
    let newSkills = 0;
    let additionalSites = 0;
    for (const group of combined) {
      if (!group.listings.some((listing) => listing.source === source))
        continue;
      const peerGroupIndexes = new Set(
        group.listings
          .map((listing) => peerGroupByListing.get(listing))
          .filter((index): index is number => index !== undefined),
      );
      if (peerGroupIndexes.size > 0) {
        if (
          [...peerGroupIndexes].some(
            (index) => !peerGroups[index]!.foundOn.includes(source),
          )
        ) {
          additionalSites += 1;
        }
      } else {
        newSkills += 1;
      }
    }
    sources.push({
      source,
      originalReason: skipped.reason,
      status:
        newSkills > 0 || additionalSites > 0
          ? "useful"
          : "no-additional-skills",
      newSkills,
      additionalSites,
    });
  }

  return {
    sources,
    stillIncomplete: sources
      .filter((source) => source.status === "still-incomplete")
      .map(({ source }) => source),
  };
}
