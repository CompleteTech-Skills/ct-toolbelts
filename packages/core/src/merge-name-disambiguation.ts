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
  const labels = new Map<string, string>();
  for (const path of distinct) {
    const label =
      suffixes(path).find(
        (candidate) =>
          distinct.filter((other) => suffixes(other).includes(candidate))
            .length === 1,
      ) ?? path;
    labels.set(path, label);
  }
  return labels;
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

  return merged.map((item) => {
    const group = byName.get(item.name)!;
    if (group.length === 1)
      return { ...item, label: item.name, disambiguation: "none" };

    const resolved = group.filter(
      (candidate) =>
        candidate.origin !== null && candidate.origin.path !== undefined,
    );
    const paths = pathLabels(
      resolved.map((candidate) => candidate.origin!.path!),
    );
    if (item.origin !== null && item.origin.path !== undefined) {
      const path = item.origin.path;
      const pathLabel =
        path === "." ? "(repository root)" : (paths.get(path) ?? path);
      const collidesAcrossRepositories = resolved.some(
        (other) =>
          other.id !== item.id &&
          other.origin!.path === path &&
          other.origin!.repo.toLowerCase() !== item.origin!.repo.toLowerCase(),
      );
      const label = collidesAcrossRepositories
        ? `${item.name} — ${pathLabel} (${item.origin.repo})`
        : `${item.name} — ${pathLabel}`;
      return { ...item, label, disambiguation: "origin" };
    }

    const uncertain = `${item.name} — uncertain origin (${item.id})`;
    return { ...item, label: uncertain, disambiguation: "uncertain" };
  });
}
