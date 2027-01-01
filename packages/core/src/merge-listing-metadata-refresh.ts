import type { MergeableListing, MergedListing } from "./merge-listings.ts";

/** Metadata fields whose changes can be presented as a descriptive refresh. */
export type ListingMetadata = {
  description?: string;
  provider?: string;
  tags?: readonly string[];
  categories?: readonly string[];
  scores?: readonly { label: string; value: number | string; max?: number }[];
};

export type MetadataListing = MergeableListing & ListingMetadata;

export type MetadataRefresh<L extends MetadataListing> = {
  id: string;
  before: MergedListing<L>;
  after: MergedListing<L>;
  changedFields: (
    "description" | "provider" | "tags" | "scores" | "categories"
  )[];
};

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function identity(listing: MergeableListing): string {
  return JSON.stringify([
    listing.source,
    listing.name,
    listing.listingUrl,
    listing.repo ?? null,
    listing.path ?? null,
    listing.refAndPath ?? null,
    listing.contentHash ?? null,
  ]);
}

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort(compare)
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableValue((value as Record<string, unknown>)[key])}`,
      )
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function contributions<L extends MetadataListing>(
  merged: MergedListing<L>,
): string[] {
  return merged.listings.map(identity).sort(compare);
}

function metadata<L extends MetadataListing>(
  merged: MergedListing<L>,
  field: "description" | "provider" | "tags" | "scores" | "categories",
): string[] {
  return merged.listings
    .map(
      (listing) => `${identity(listing)}\u0000${stableValue(listing[field])}`,
    )
    .sort(compare);
}

/**
 * Find merged results whose descriptive listing metadata changed between two
 * snapshots. Result identity and the multiset of contributing listing
 * identities must remain the same, so origin changes and withdrawals are not
 * reported as metadata refreshes. Duplicate listings are matched by content,
 * never by their array position.
 */
export function compareMergedListingMetadata<L extends MetadataListing>(
  previous: readonly MergedListing<L>[],
  current: readonly MergedListing<L>[],
): MetadataRefresh<L>[] {
  const oldById = new Map(previous.map((item) => [item.id, item]));
  const fields = [
    "description",
    "provider",
    "tags",
    "scores",
    "categories",
  ] as const;
  const refreshes: MetadataRefresh<L>[] = [];
  for (const after of current) {
    const before = oldById.get(after.id);
    if (before === undefined) continue;
    const oldContributions = contributions(before);
    const newContributions = contributions(after);
    if (stableValue(oldContributions) !== stableValue(newContributions))
      continue;
    const changedFields = fields.filter(
      (field) =>
        stableValue(metadata(before, field)) !==
        stableValue(metadata(after, field)),
    );
    if (changedFields.length > 0)
      refreshes.push({
        id: after.id,
        before,
        after,
        changedFields: [...changedFields],
      });
  }
  return refreshes;
}
