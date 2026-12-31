import type { MergeableListing, MergedListing } from "./merge-listings.ts";

/** How a single listing occurrence's folder was resolved within its merged group. */
export type OccurrenceFolderStatus =
  "explicit-path" | "resolved-by-other-evidence" | "no-resolved-folder";

/** Read-only folder-resolution record for one listing occurrence. */
export type ListingFolderOccurrence = {
  readonly groupId: string;
  readonly source: string;
  readonly name: string;
  readonly listingUrl: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly refAndPath: string | null;
  readonly contentHash: string | null;
  readonly status: OccurrenceFolderStatus;
  readonly resolvedOrigin: {
    readonly repo: string;
    readonly path: string;
  } | null;
  /** Distinct known folders for this repository across the supplied results (context only). */
  readonly knownFoldersForRepo: readonly string[];
  readonly contextOnly: true;
  readonly selectedCandidate: null;
};

/** Read-only folder-resolution explanation for one group produced by mergeListings. */
export type MergedGroupFolderExplanation = {
  readonly id: string;
  readonly name: string;
  readonly origin: {
    readonly repo: string;
    readonly path?: string;
  } | null;
  readonly foundOn: readonly string[];
  readonly occurrences: readonly ListingFolderOccurrence[];
  readonly hasUnresolvedFolder: boolean;
  readonly knownFoldersForRepo: readonly string[];
};

/** Why multiple groups sharing the same repository and exact name remain separate. */
export type SeparateSameRepoSameNameReason =
  | "pathless-listing-with-multiple-known-folders"
  | "pathless-listing-with-ambiguous-ref-or-content"
  | "pathless-listing-without-unique-match"
  | "distinct-explicit-folders";

/** Read-only explanation for separate groups with the same repo and exact skill name. */
export type SeparateSameRepoSameNameCase = {
  readonly repo: string;
  readonly name: string;
  readonly groupIds: readonly string[];
  readonly foundOn: readonly string[];
  readonly reason: SeparateSameRepoSameNameReason;
  readonly explanation: string;
  /** Distinct known folders for this repository across the supplied results (context only). */
  readonly knownFoldersForRepo: readonly string[];
  readonly unresolvedGroupIds: readonly string[];
  readonly contextOnly: true;
  readonly selectedCandidate: null;
};

/** Full read-only explanation derived from actual mergeListings output. */
export type PathlessListingExplanation = {
  readonly groups: readonly MergedGroupFolderExplanation[];
  readonly unresolvedOccurrences: readonly ListingFolderOccurrence[];
  readonly separateSameRepoSameName: readonly SeparateSameRepoSameNameCase[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function uniqueSorted(values: Iterable<string>): readonly string[] {
  return Object.freeze([...new Set(values)].sort(compare));
}

function freezeOrigin(
  origin: MergedListing<MergeableListing>["origin"],
): MergedGroupFolderExplanation["origin"] {
  if (origin === null) return null;
  return Object.freeze({
    repo: origin.repo,
    ...(origin.path !== undefined ? { path: origin.path } : {}),
  });
}

function describeReason(
  reason: SeparateSameRepoSameNameReason,
  repo: string,
  name: string,
  knownFoldersForRepo: readonly string[],
): string {
  switch (reason) {
    case "pathless-listing-with-multiple-known-folders":
      return `Listings named "${name}" in ${repo} remain separate because at least one occurrence lacks a folder and ${knownFoldersForRepo.length} distinct known folders exist for this repository. Known folders are shown as context only; no candidate is selected from the name.`;
    case "pathless-listing-with-ambiguous-ref-or-content":
      return `Listings named "${name}" in ${repo} remain separate because a pathless occurrence has a refAndPath or other evidence that does not uniquely resolve to one known folder. Known folders are shown as context only; no candidate is selected from the name.`;
    case "pathless-listing-without-unique-match":
      return `Listings named "${name}" in ${repo} remain separate because at least one occurrence has no resolved folder and no unique candidate folder matched. Known folders are shown as context only; no candidate is selected from the name.`;
    case "distinct-explicit-folders":
      return `Listings named "${name}" in ${repo} remain separate because their explicit folders differ.`;
  }
}

/**
 * Explain why same-named listings from the same repository can remain separate
 * when one lacks a folder, using the actual groups produced by mergeListings.
 *
 * Grouping, site attribution, and installation coordinates are left untouched.
 * Known folders for a repository are reported strictly as context; no
 * candidate folder is ever selected or inferred from a skill name.
 */
export function explainPathlessListings<L extends MergeableListing>(
  mergedResults: readonly MergedListing<L>[],
): PathlessListingExplanation {
  const knownFoldersByRepo = new Map<string, Set<string>>();

  for (const merged of mergedResults) {
    for (const listing of merged.listings) {
      if (listing.repo === undefined || listing.path === undefined) continue;
      const repoKey = listing.repo.toLowerCase();
      let folders = knownFoldersByRepo.get(repoKey);
      if (folders === undefined) {
        folders = new Set<string>();
        knownFoldersByRepo.set(repoKey, folders);
      }
      folders.add(listing.path);
    }
  }

  const frozenFoldersForRepo = (repoKey: string | null): readonly string[] => {
    if (repoKey === null) return Object.freeze([]);
    const folders = knownFoldersByRepo.get(repoKey);
    return folders === undefined ? Object.freeze([]) : uniqueSorted(folders);
  };

  const groups: MergedGroupFolderExplanation[] = [];
  const unresolvedOccurrences: ListingFolderOccurrence[] = [];
  const byRepoAndName = new Map<
    string,
    {
      repo: string;
      name: string;
      groups: MergedGroupFolderExplanation[];
    }
  >();

  for (const merged of mergedResults) {
    const resolvedOrigin =
      merged.origin !== null && merged.origin.path !== undefined
        ? Object.freeze({
            repo: merged.origin.repo,
            path: merged.origin.path,
          })
        : null;
    const groupRepo = merged.origin?.repo.toLowerCase() ?? null;
    const groupKnownFolders = frozenFoldersForRepo(groupRepo);

    const occurrences: ListingFolderOccurrence[] = merged.listings.map(
      (listing) => {
        const status: OccurrenceFolderStatus =
          listing.path !== undefined
            ? "explicit-path"
            : resolvedOrigin !== null
              ? "resolved-by-other-evidence"
              : "no-resolved-folder";
        const occurrenceRepo = listing.repo?.toLowerCase() ?? groupRepo;
        const occurrence: ListingFolderOccurrence = Object.freeze({
          groupId: merged.id,
          source: listing.source,
          name: listing.name,
          listingUrl: listing.listingUrl,
          repo: listing.repo ?? null,
          path: listing.path ?? null,
          refAndPath: listing.refAndPath ?? null,
          contentHash: listing.contentHash ?? null,
          status,
          resolvedOrigin,
          knownFoldersForRepo: frozenFoldersForRepo(occurrenceRepo),
          contextOnly: true,
          selectedCandidate: null,
        });
        if (status === "no-resolved-folder") {
          unresolvedOccurrences.push(occurrence);
        }
        return occurrence;
      },
    );

    const groupExplanation: MergedGroupFolderExplanation = Object.freeze({
      id: merged.id,
      name: merged.name,
      origin: freezeOrigin(merged.origin),
      foundOn: uniqueSorted(merged.foundOn),
      occurrences: Object.freeze(occurrences),
      hasUnresolvedFolder: occurrences.some(
        (occurrence) => occurrence.status === "no-resolved-folder",
      ),
      knownFoldersForRepo: groupKnownFolders,
    });
    groups.push(groupExplanation);

    if (groupRepo !== null) {
      const bucketKey = JSON.stringify([groupRepo, merged.name]);
      let bucket = byRepoAndName.get(bucketKey);
      if (bucket === undefined) {
        bucket = {
          repo: groupRepo,
          name: merged.name,
          groups: [],
        };
        byRepoAndName.set(bucketKey, bucket);
      }
      bucket.groups.push(groupExplanation);
    }
  }

  const separateSameRepoSameName: SeparateSameRepoSameNameCase[] = [
    ...byRepoAndName.values(),
  ]
    .filter((bucket) => bucket.groups.length > 1)
    .sort(
      (left, right) =>
        compare(left.repo, right.repo) || compare(left.name, right.name),
    )
    .map((bucket) => {
      const knownFoldersForRepo = frozenFoldersForRepo(bucket.repo);
      const unresolvedGroups = bucket.groups.filter(
        (group) => group.hasUnresolvedFolder,
      );
      const hasUnresolvedRefOrPath = unresolvedGroups.some((group) =>
        group.occurrences.some(
          (occurrence) =>
            occurrence.status === "no-resolved-folder" &&
            occurrence.refAndPath !== null,
        ),
      );
      const reason: SeparateSameRepoSameNameReason =
        unresolvedGroups.length === 0
          ? "distinct-explicit-folders"
          : hasUnresolvedRefOrPath
            ? "pathless-listing-with-ambiguous-ref-or-content"
            : knownFoldersForRepo.length > 1
              ? "pathless-listing-with-multiple-known-folders"
              : "pathless-listing-without-unique-match";

      return Object.freeze({
        repo: bucket.repo,
        name: bucket.name,
        groupIds: uniqueSorted(bucket.groups.map((group) => group.id)),
        foundOn: uniqueSorted(bucket.groups.flatMap((group) => group.foundOn)),
        reason,
        explanation: describeReason(
          reason,
          bucket.repo,
          bucket.name,
          knownFoldersForRepo,
        ),
        knownFoldersForRepo,
        unresolvedGroupIds: uniqueSorted(
          unresolvedGroups.map((group) => group.id),
        ),
        contextOnly: true,
        selectedCandidate: null,
      });
    });

  return Object.freeze({
    groups: Object.freeze(groups),
    unresolvedOccurrences: Object.freeze(unresolvedOccurrences),
    separateSameRepoSameName: Object.freeze(separateSameRepoSameName),
  });
}
