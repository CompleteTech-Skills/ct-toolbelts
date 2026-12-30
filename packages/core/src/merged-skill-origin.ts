import type { MergedListing, MergeableListing } from "./merge-listings.ts";

export type MergedSkillOrigin<L extends MergeableListing = MergeableListing> =
  | {
      status: "resolved";
      repo: string;
      path: string;
      foundOn: string[];
    }
  | {
      status: "unresolved";
      reason:
        | "no-original-repository"
        | "multiple-repositories"
        | "no-explicit-folder"
        | "multiple-folders"
        | "unresolved-branch-path";
      foundOn: string[];
    };

/** Resolve install coordinates only when the merged evidence names one exact origin. */
export function resolveMergedSkillOrigin<L extends MergeableListing>(
  selected: MergedListing<L>,
): MergedSkillOrigin<L> {
  const foundOn = [...selected.foundOn];
  const repositories = new Set<string>();
  const folders = new Set<string>();
  let hasUnresolvedBranchPath = false;

  for (const listing of selected.listings) {
    if (listing.repo !== undefined) {
      const key = listing.repo.toLowerCase();
      repositories.add(key);
      if (listing.path !== undefined) folders.add(listing.path);
    }
    if (listing.repo !== undefined && listing.refAndPath !== undefined) {
      hasUnresolvedBranchPath = true;
    }
  }

  const unresolved = (
    reason: Extract<MergedSkillOrigin<L>, { status: "unresolved" }>["reason"],
  ): MergedSkillOrigin<L> => ({ status: "unresolved", reason, foundOn });

  if (repositories.size === 0) return unresolved("no-original-repository");
  if (repositories.size > 1) return unresolved("multiple-repositories");
  if (hasUnresolvedBranchPath && selected.origin?.path === undefined)
    return unresolved("unresolved-branch-path");
  if (folders.size === 0) return unresolved("no-explicit-folder");
  if (folders.size > 1) return unresolved("multiple-folders");

  return {
    status: "resolved",
    repo: repositories.values().next().value as string,
    path: folders.values().next().value as string,
    foundOn,
  };
}
