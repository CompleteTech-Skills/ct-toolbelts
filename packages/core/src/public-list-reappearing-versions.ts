import type { BeltListEntry, BeltListResult } from "./belt-list.ts";
import {
  reviewPublicListVersionReuse,
  type SourceOnlyChange,
  type VersionReuseFinding,
} from "./public-list-version-reuse.ts";

type BuildPositions = {
  previousBuildIndex: number;
  nextBuildIndex: number;
};

export type PublicListReappearingVersionsReview = {
  reusedVersions: (VersionReuseFinding & BuildPositions)[];
  sourceOnlyChanges: (SourceOnlyChange & BuildPositions)[];
};

function beltKey({ name, version }: { name: string; version: string }): string {
  return JSON.stringify([name, version]);
}

/**
 * Review successful builds in chronological order. Indexes are zero-based.
 * Only report changes after at least one build omitted the exact name and
 * version. A failed build cannot establish an absence.
 */
export function reviewPublicListReappearingVersions(
  builds: readonly BeltListResult[],
): PublicListReappearingVersionsReview {
  if (!Array.isArray(builds)) {
    throw new TypeError("builds must be an array");
  }
  const lastSeen = new Map<string, { index: number; entry: BeltListEntry }>();
  const review: PublicListReappearingVersionsReview = {
    reusedVersions: [],
    sourceOnlyChanges: [],
  };

  for (const nextBuildIndex of builds.keys()) {
    const build: BeltListResult = builds[nextBuildIndex];
    if (build?.ok !== true) {
      throw new TypeError(
        `builds[${nextBuildIndex}] must be a successful build`,
      );
    }

    // Include a prior entry only after a gap. The existing comparison
    // validates the full current list and orders each set of findings by file.
    const previous: BeltListEntry[] = [];
    for (const { belt } of build.list.belts) {
      const last = lastSeen.get(beltKey(belt));
      if (last && last.index < nextBuildIndex - 1) {
        previous.push(last.entry);
      }
    }
    const changes = reviewPublicListVersionReuse(
      { list_version: 1, belts: previous },
      build.list,
    );
    function positions(
      change: VersionReuseFinding | SourceOnlyChange,
    ): BuildPositions {
      return {
        previousBuildIndex: lastSeen.get(beltKey(change))!.index,
        nextBuildIndex,
      };
    }
    for (const finding of changes.reusedVersions) {
      review.reusedVersions.push({ ...finding, ...positions(finding) });
    }
    for (const change of changes.sourceOnlyChanges) {
      review.sourceOnlyChanges.push({ ...change, ...positions(change) });
    }

    for (const entry of build.list.belts) {
      lastSeen.set(beltKey(entry.belt), { index: nextBuildIndex, entry });
    }
  }
  return review;
}
