import type { MergeableListing, MergedListing } from "./merge-listings.ts";
import { explainMergeOriginLabelConflicts } from "./merge-origin-label-conflicts.ts";

export type MergeAliasCollisionResult = {
  readonly id: string;
  readonly primaryName: string;
  readonly role: "primary" | "alternate";
  readonly sources: readonly string[];
  readonly repeatedWithinSite: boolean;
  readonly origin: {
    readonly repo: string;
    readonly path?: string;
  } | null;
};

export type MergeAliasCollision = {
  readonly label: string;
  readonly results: readonly MergeAliasCollisionResult[];
};

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * Reverse-index labels in merged results that refer to multiple distinct IDs.
 * Identity comes only from the merge result IDs; matching labels never merge
 * results. A null origin keeps an unresolved identity explicit.
 */
export function reviewMergeAliasCollisions<L extends MergeableListing>(
  mergedListings: readonly MergedListing<L>[],
): readonly MergeAliasCollision[] {
  const labels = new Map<string, Map<string, MergeAliasCollisionResult>>();

  for (const summary of explainMergeOriginLabelConflicts(mergedListings)) {
    const contributions: {
      label: string;
      role: "primary" | "alternate";
      sources: readonly string[];
      repeatedWithinSite: boolean;
    }[] = [
      {
        label: summary.primaryName,
        role: "primary",
        sources: summary.primarySources,
        repeatedWithinSite: summary.primaryRepeatedWithinSite,
      },
      ...summary.aliases.map((alias) => ({
        label: alias.name,
        role: "alternate" as const,
        sources: alias.sources,
        repeatedWithinSite: alias.repeatedWithinSite,
      })),
    ];

    for (const contribution of contributions) {
      const results = labels.get(contribution.label) ?? new Map();
      if (!results.has(summary.id)) {
        results.set(
          summary.id,
          Object.freeze({
            id: summary.id,
            primaryName: summary.primaryName,
            role: contribution.role,
            sources: contribution.sources,
            repeatedWithinSite: contribution.repeatedWithinSite,
            origin: summary.origin,
          }),
        );
      }
      labels.set(contribution.label, results);
    }
  }

  return Object.freeze(
    [...labels.entries()]
      .filter(([, results]) => results.size > 1)
      .sort(([left], [right]) => compare(left, right))
      .map(([label, results]) =>
        Object.freeze({
          label,
          results: Object.freeze([...results.values()]),
        }),
      ),
  );
}
