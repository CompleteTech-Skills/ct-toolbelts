import type { MergeableListing, MergedListing } from "./merge-listings.ts";

/** Metadata fields whose changes can be presented as a descriptive refresh. */
export type ListingMetadata = {
  description?: string;
  provider?: string;
  tags?: readonly string[];
  scores?: readonly { label: string; value: number | string; max?: number }[];
};

export type MetadataListing = MergeableListing & ListingMetadata;

const metadataFields = ["description", "provider", "tags", "scores"] as const;
type MetadataField = (typeof metadataFields)[number];

export type MetadataRefresh<L extends MetadataListing> = {
  id: string;
  before: MergedListing<L>;
  after: MergedListing<L>;
  changedFields: MetadataField[];
};

export type ListingMetadataComparison<L extends MetadataListing> = {
  refreshes: MetadataRefresh<L>[];
  reassociations: Omit<MetadataRefresh<L>, "changedFields">[];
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

// With no fields, compare identities alone. Otherwise each key keeps the
// selected values together on one observation of that identity.
function sameContributions(
  before: readonly MetadataListing[],
  after: readonly MetadataListing[],
  fields: readonly MetadataField[] = [],
): boolean {
  if (before.length !== after.length) return false;
  const key = (listing: MetadataListing) => {
    const id = identity(listing);
    if (fields.length === 0) return id;
    const values = fields.map((field) => listing[field]);
    return `${id}\u0000${stableValue(values)}`;
  };
  const left = before.map(key).sort(compare);
  const right = after.map(key).sort(compare);
  return left.every((value, index) => value === right[index]);
}

/**
 * Find merged results with changes to individual metadata fields. Use the
 * detailed comparison to also see changes in how those values were paired.
 */
export function compareMergedListingMetadata<L extends MetadataListing>(
  previous: readonly MergedListing<L>[],
  current: readonly MergedListing<L>[],
): MetadataRefresh<L>[] {
  return compareMergedListingMetadataDetailed(previous, current).refreshes;
}

/**
 * Compare results with the same ID, origin and multiset of contributors.
 * Report a reassociation only when the complete observations changed but
 * every field still has the same values and counts per listing identity.
 */
export function compareMergedListingMetadataDetailed<L extends MetadataListing>(
  previous: readonly MergedListing<L>[],
  current: readonly MergedListing<L>[],
): ListingMetadataComparison<L> {
  const oldById = new Map(previous.map((item) => [item.id, item]));
  const result: ListingMetadataComparison<L> = {
    refreshes: [],
    reassociations: [],
  };
  for (const after of current) {
    const before = oldById.get(after.id);
    if (
      before === undefined ||
      before.origin?.repo !== after.origin?.repo ||
      before.origin?.path !== after.origin?.path ||
      !sameContributions(before.listings, after.listings)
    )
      continue;
    if (sameContributions(before.listings, after.listings, metadataFields))
      continue;

    const changedFields = metadataFields.filter(
      (field) => !sameContributions(before.listings, after.listings, [field]),
    );
    const change = { id: after.id, before, after };
    if (changedFields.length > 0)
      result.refreshes.push({ ...change, changedFields });
    else result.reassociations.push(change);
  }
  return result;
}
