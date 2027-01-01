import type { MergeableListing, MergedListing } from "./merge-listings.ts";

export type DisambiguatedMergedListing<L extends MergeableListing> =
  MergedListing<L> & {
    label: string;
    disambiguation: "none" | "origin" | "uncertain";
  };

function suffixes(path: string): string[] {
  if (path === ".") return ["."];
  const parts = path.split("/");
  return parts.map((_, index) => parts.slice(index).join("/")).reverse();
}

function pathLabels(paths: readonly string[]): Map<string, string> {
  const distinct = [...new Set(paths)];
  const suffixesByPath = new Map(
    distinct.map((path) => [path, suffixes(path)]),
  );
  const suffixCounts = new Map<string, number>();
  for (const pathSuffixes of suffixesByPath.values()) {
    for (const candidate of pathSuffixes) {
      suffixCounts.set(candidate, (suffixCounts.get(candidate) ?? 0) + 1);
    }
  }
  const labels = new Map<string, string>();
  for (const path of distinct) {
    const label =
      suffixesByPath
        .get(path)!
        .find((candidate) => suffixCounts.get(candidate) === 1) ?? path;
    labels.set(path, label);
  }
  return labels;
}

type PreparedListing<L extends MergeableListing> = {
  item: MergedListing<L>;
  copy: MergedListing<L>;
  origin: MergedListing<L>["origin"];
};

function repositoryCollisions<L extends MergeableListing>(
  resolved: readonly PreparedListing<L>[],
): Map<string, Map<string, Set<string>>> {
  const index = new Map<string, Map<string, Set<string>>>();
  for (const { item, origin } of resolved) {
    if (origin?.path === undefined) continue;
    const byRepository = index.get(origin.path) ?? new Map();
    const ids = byRepository.get(origin.repo.toLowerCase()) ?? new Set();
    ids.add(item.id);
    byRepository.set(origin.repo.toLowerCase(), ids);
    index.set(origin.path, byRepository);
  }
  return index;
}

/** Add stable, compact labels to merged results that share a display name. */
export function disambiguateMergedListingNames<L extends MergeableListing>(
  merged: readonly MergedListing<L>[],
): DisambiguatedMergedListing<L>[] {
  const byName = new Map<string, MergedListing<L>[]>();
  for (const item of merged) {
    const group = byName.get(item.name) ?? [];
    group.push(item);
    byName.set(item.name, group);
  }

  const prepared = new Map<MergedListing<L>, PreparedListing<L>>();
  for (const item of merged) {
    const copy = { ...item };
    prepared.set(item, { item, copy, origin: copy.origin });
  }

  const labelsByName = new Map<
    string,
    Map<
      MergedListing<L>,
      { label: string; disambiguation: "origin" | "uncertain" }
    >
  >();
  for (const [name, group] of byName) {
    if (group.length === 1) continue;
    const resolved = group
      .map((item) => prepared.get(item)!)
      .filter(({ origin }) => origin !== null && origin.path !== undefined);
    const paths = pathLabels(resolved.map(({ origin }) => origin!.path!));
    const repositories = repositoryCollisions(resolved);
    const groupLabels = new Map();
    for (const item of group) {
      const { origin } = prepared.get(item)!;
      if (origin !== null && origin.path !== undefined) {
        const path = origin.path;
        const pathLabel =
          path === "." ? "(repository root)" : (paths.get(path) ?? path);
        const byRepository = repositories.get(path);
        const collidesAcrossRepositories = [...(byRepository ?? [])].some(
          ([repo, ids]) =>
            repo !== origin.repo.toLowerCase() &&
            [...ids].some((id) => id !== item.id),
        );
        const label = collidesAcrossRepositories
          ? `${name} — ${pathLabel} (${origin.repo})`
          : `${name} — ${pathLabel}`;
        groupLabels.set(item, { label, disambiguation: "origin" });
      } else {
        groupLabels.set(item, {
          label: `${name} — uncertain origin (${item.id})`,
          disambiguation: "uncertain",
        });
      }
    }
    labelsByName.set(name, groupLabels);
  }

  return merged.map((item) => {
    const copy = prepared.get(item)!.copy;
    const group = byName.get(item.name)!;
    if (group.length === 1)
      return Object.assign(copy, {
        label: item.name,
        disambiguation: "none" as const,
      });
    return Object.assign(copy, labelsByName.get(item.name)!.get(item)!);
  });
}
