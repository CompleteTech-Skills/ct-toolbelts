import type { MergedListing, MergeableListing } from "./merge-listings.ts";

export type MergedListingSelectionResult<L extends MergeableListing> =
  | { status: "resolved"; group: MergedListing<L> }
  | {
      status: "unresolved";
      reason:
        "no-current-group" | "multiple-current-groups" | "conflicting-origin";
      candidates: MergedListing<L>[];
    };

type Origin = { repo: string; path: string };

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function exactOrigin<L extends MergeableListing>(
  group: MergedListing<L>,
): Origin | undefined {
  const origins = new Set<string>();
  for (const listing of group.listings) {
    if (listing.repo !== undefined && listing.path !== undefined) {
      origins.add(JSON.stringify([listing.repo.toLowerCase(), listing.path]));
    }
  }
  if (origins.size !== 1) return undefined;
  const [repo, path] = JSON.parse(origins.values().next().value as string) as [
    string,
    string,
  ];
  return { repo, path };
}

function hasConflictingOrigins<L extends MergeableListing>(
  group: MergedListing<L>,
): boolean {
  const repositories = new Set(
    group.listings
      .filter((listing) => listing.repo !== undefined)
      .map((listing) => listing.repo!.toLowerCase()),
  );
  const folders = new Set(
    group.listings
      .filter(
        (listing) => listing.repo !== undefined && listing.path !== undefined,
      )
      .map((listing) =>
        JSON.stringify([listing.repo!.toLowerCase(), listing.path]),
      ),
  );
  return repositories.size > 1 || folders.size > 1;
}

function repositories<L extends MergeableListing>(
  group: MergedListing<L>,
): Set<string> {
  return new Set(
    group.listings
      .filter((listing) => listing.repo !== undefined)
      .map((listing) => listing.repo!.toLowerCase()),
  );
}

/** Reconcile a prior selection against a newly merged page snapshot. */
export function reconcileMergedListingSelection<L extends MergeableListing>(
  selected: MergedListing<L>,
  current: readonly MergedListing<L>[],
): MergedListingSelectionResult<L> {
  const selectedIdentities = new Set(
    selected.listings.map((listing) =>
      JSON.stringify([listing.source, listing.listingUrl]),
    ),
  );
  let candidates = current.filter((group) =>
    group.listings.some((listing) =>
      selectedIdentities.has(
        JSON.stringify([listing.source, listing.listingUrl]),
      ),
    ),
  );

  // If listing identities changed entirely, an exact old install coordinate is
  // still useful evidence. Display names never participate in reconciliation.
  if (candidates.length === 0) {
    const origin = exactOrigin(selected);
    if (origin !== undefined) {
      candidates = current.filter((group) => {
        const currentOrigin = exactOrigin(group);
        return (
          currentOrigin?.repo === origin.repo &&
          currentOrigin.path === origin.path
        );
      });
    }
  }

  candidates = [...candidates].sort((left, right) => {
    const byId = compare(left.id, right.id);
    if (byId !== 0) return byId;
    return compare(left.foundOn.join("\0"), right.foundOn.join("\0"));
  });

  if (candidates.length === 0)
    return { status: "unresolved", reason: "no-current-group", candidates };
  if (candidates.length > 1)
    return {
      status: "unresolved",
      reason: "multiple-current-groups",
      candidates,
    };
  const group = candidates[0]!;
  const priorOrigin = exactOrigin(selected);
  const currentOrigin = exactOrigin(group);
  const priorRepositories = repositories(selected);
  const currentRepositories = repositories(group);
  const repositoryChanged =
    priorRepositories.size > 0 &&
    currentRepositories.size > 0 &&
    (priorRepositories.size !== currentRepositories.size ||
      [...priorRepositories].some((repo) => !currentRepositories.has(repo)));
  if (
    hasConflictingOrigins(group) ||
    repositoryChanged ||
    (priorOrigin !== undefined &&
      currentOrigin !== undefined &&
      (priorOrigin.repo !== currentOrigin.repo ||
        priorOrigin.path !== currentOrigin.path))
  )
    return { status: "unresolved", reason: "conflicting-origin", candidates };
  return { status: "resolved", group };
}
