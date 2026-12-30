import { entryFromListing } from "./index-entry.ts";
import type {
  Category,
  IndexEntry,
  ListingForIndex,
  Task,
} from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type ListingFieldCompleteness = {
  reference: string;
  absentAtSource: string[];
  preservedStated: string[];
  suppliedByInference: string[];
  unrepresentedStated: string[];
  inferredValues: { tasks?: Task[]; category?: Category; useCaseCount: number };
};

export type IndexFieldCompletenessReport = {
  reviewedListings: number;
  counts: {
    absentAtSource: number;
    preservedStated: number;
    suppliedByInference: number;
    unrepresentedStated: number;
  };
  listings: ListingFieldCompleteness[];
  basis: "supplied-listings-only";
};

const SOURCE_FIELDS = [
  "name",
  "listingUrl",
  "sources",
  "description",
  "provider",
  "repo",
  "path",
  "version",
  "tags",
  "categories",
] as const;

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function represented(listing: ListingForIndex, entry: IndexEntry): Set<string> {
  const result = new Set<string>();
  if (sameValue(listing.name, entry.name)) result.add("name");
  if (sameValue(listing.sources, entry.sources.value)) result.add("sources");
  if (
    listing.description !== undefined &&
    sameValue(listing.description, entry.description)
  )
    result.add("description");
  if (
    listing.version !== undefined &&
    sameValue(listing.version, entry.version)
  )
    result.add("version");
  if (
    listing.provider !== undefined &&
    sameValue(listing.provider, entry.provider?.value)
  )
    result.add("provider");
  if (listing.tags !== undefined && sameValue(listing.tags, entry.sourceTags))
    result.add("tags");
  if (
    listing.categories !== undefined &&
    sameValue(listing.categories, entry.sourceCategories)
  )
    result.add("categories");

  if (listing.repo !== undefined && listing.path !== undefined) {
    if (
      entry.id ===
      `skill:${JSON.stringify(["repo", listing.repo, listing.path])}`
    ) {
      result.add("repo");
      result.add("path");
    }
  } else if (
    entry.id === `skill:${JSON.stringify(["url", listing.listingUrl])}`
  ) {
    result.add("listingUrl");
  }
  return result;
}

/** Compare supplied listing fields with the checked entry and its inferred fields. */
export function reportIndexFieldCompleteness(
  listings: readonly ListingForIndex[],
): IndexFieldCompletenessReport {
  const rows = listings.map((listing) => {
    const entry = entryFromListing(listing, { mayBeSaved: true });
    const checked = inferFields(entry);
    const representedFields = represented(listing, entry);
    const absentAtSource = SOURCE_FIELDS.filter(
      (field) => listing[field] === undefined,
    );
    const preservedStated = SOURCE_FIELDS.filter(
      (field) => listing[field] !== undefined && representedFields.has(field),
    );
    const unrepresentedStated = SOURCE_FIELDS.filter(
      (field) => listing[field] !== undefined && !representedFields.has(field),
    );
    const suppliedByInference = (
      ["tasks", "category", "useCases"] as const
    ).filter((field) => checked[field]?.origin === "worked-out");
    return {
      reference: entry.id,
      absentAtSource,
      preservedStated,
      suppliedByInference,
      unrepresentedStated,
      inferredValues: {
        ...(checked.tasks?.origin === "worked-out"
          ? {
              tasks: checked.tasks.value.map(({ verb, object }) => ({
                verb,
                object,
              })),
            }
          : {}),
        ...(checked.category?.origin === "worked-out"
          ? { category: checked.category.value }
          : {}),
        useCaseCount:
          checked.useCases?.origin === "worked-out"
            ? checked.useCases.value.length
            : 0,
      },
    };
  });

  return {
    reviewedListings: rows.length,
    counts: {
      absentAtSource: rows.reduce(
        (sum, row) => sum + row.absentAtSource.length,
        0,
      ),
      preservedStated: rows.reduce(
        (sum, row) => sum + row.preservedStated.length,
        0,
      ),
      suppliedByInference: rows.reduce(
        (sum, row) => sum + row.suppliedByInference.length,
        0,
      ),
      unrepresentedStated: rows.reduce(
        (sum, row) => sum + row.unrepresentedStated.length,
        0,
      ),
    },
    listings: rows,
    basis: "supplied-listings-only",
  };
}
