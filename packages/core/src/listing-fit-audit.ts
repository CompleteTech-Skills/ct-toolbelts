import { entryFromListing, type ListingForIndex } from "./index-entry.ts";

export type ListingFitSource = {
  source: string;
  listings: readonly ListingForIndex[];
};

export type ListingFitRecord =
  | { position: number; status: "rejected" }
  | {
      position: number;
      status: "accepted";
      missingOptionalMetadata: Array<
        "description" | "provider" | "version" | "tags" | "categories"
      >;
      missingTags: string[];
      missingCategories: string[];
    };

export type ListingFitSourceReport = {
  source: string;
  accepted: number;
  rejected: number;
  records: ListingFitRecord[];
};

export type ListingFitAudit = {
  sources: ListingFitSourceReport[];
  totals: { accepted: number; rejected: number };
};

function missingOccurrences(
  original: readonly string[] | undefined,
  converted: readonly string[] | undefined,
): string[] {
  const remaining = new Map<string, number>();
  for (const label of converted ?? []) {
    remaining.set(label, (remaining.get(label) ?? 0) + 1);
  }
  const missing: string[] = [];
  for (const label of original ?? []) {
    const count = remaining.get(label) ?? 0;
    if (count === 0) missing.push(label);
    else remaining.set(label, count - 1);
  }
  return missing;
}

function hasOptionalText(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

function auditRecord(
  listing: ListingForIndex,
  position: number,
): ListingFitRecord {
  try {
    const entry = entryFromListing(listing, { mayBeSaved: true });
    const missingOptionalMetadata: Array<
      "description" | "provider" | "version" | "tags" | "categories"
    > = [];
    if (!hasOptionalText(listing.description))
      missingOptionalMetadata.push("description");
    if (!hasOptionalText(listing.provider))
      missingOptionalMetadata.push("provider");
    if (!hasOptionalText(listing.version))
      missingOptionalMetadata.push("version");
    if (listing.tags === undefined || listing.tags.length === 0)
      missingOptionalMetadata.push("tags");
    if (listing.categories === undefined || listing.categories.length === 0)
      missingOptionalMetadata.push("categories");
    return {
      position,
      status: "accepted",
      missingOptionalMetadata,
      missingTags: missingOccurrences(listing.tags, entry.sourceTags),
      missingCategories: missingOccurrences(
        listing.categories,
        entry.sourceCategories,
      ),
    };
  } catch {
    return { position, status: "rejected" };
  }
}

/** Reports how each supplied listing fits the current index entry schema. */
export function auditListingFit(
  suppliedSources: readonly ListingFitSource[],
): ListingFitAudit {
  let totalAccepted = 0;
  let totalRejected = 0;
  const sources = suppliedSources.map(({ source, listings }) => {
    const records = listings.map((listing, position) =>
      auditRecord(listing, position),
    );
    const accepted = records.filter(
      (record) => record.status === "accepted",
    ).length;
    const rejected = records.length - accepted;
    totalAccepted += accepted;
    totalRejected += rejected;
    return { source, accepted, rejected, records };
  });
  return {
    sources,
    totals: { accepted: totalAccepted, rejected: totalRejected },
  };
}
