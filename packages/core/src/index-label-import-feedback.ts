import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { MergedListing } from "./merge-listings.ts";
import { mergedSkillToListing } from "./index-search-batches.ts";
import type { ListingForIndex } from "./index-entry.ts";

export type LabelField = "tags" | "categories";
export type LabelLimitReason = "label-too-long" | "too-many-labels";

export type LabelSourcePosition = {
  readonly source: string;
  readonly listingUrl: string;
  /** Zero-based position in this source listing's field array. */
  readonly position: number;
  readonly original: string;
  readonly label: string;
};

export type LabelFieldFeedback = {
  readonly field: LabelField;
  readonly fits: boolean;
  readonly distinctCount: number;
  readonly reasons: readonly LabelLimitReason[];
  /** Each trimmed distinct label with every source position that supplied it. */
  readonly distinctLabels: readonly {
    readonly label: string;
    readonly positions: readonly LabelSourcePosition[];
  }[];
  readonly overlong: readonly LabelSourcePosition[];
  /** Every source position contributing to a label repeated after trimming. */
  readonly repeated: readonly LabelSourcePosition[];
};

export type IndexLabelImportFeedback = {
  readonly fits: boolean;
  readonly fields: readonly [LabelFieldFeedback, LabelFieldFeedback];
  /** Present only when both label fields pass the normal batch conversion. */
  readonly listing?: ListingForIndex;
};

const MAX_LABELS = 20;
const MAX_LABEL_LENGTH = 120;
const fields = ["tags", "categories"] as const;

function inspectField(
  merged: MergedListing<SourceListing>,
  field: LabelField,
): LabelFieldFeedback {
  const byLabel = new Map<string, LabelSourcePosition[]>();
  const overlong: LabelSourcePosition[] = [];

  merged.listings.forEach((listing) => {
    const values = listing[field];
    if (!Array.isArray(values)) return;
    values.forEach((original, position) => {
      if (typeof original !== "string") return;
      const label = original.trim();
      if (label.length === 0) return;
      const item = Object.freeze({
        source: listing.source,
        listingUrl: listing.listingUrl,
        position,
        original,
        label,
      });
      const group = byLabel.get(label) ?? [];
      group.push(item);
      byLabel.set(label, group);
      if (label.length > MAX_LABEL_LENGTH) overlong.push(item);
    });
  });

  const repeated = [...byLabel.values()]
    .filter((group) => group.length > 1)
    .flat();
  const reasons: LabelLimitReason[] = [];
  if (overlong.length > 0) reasons.push("label-too-long");
  if (byLabel.size > MAX_LABELS) reasons.push("too-many-labels");
  return Object.freeze({
    field,
    fits: reasons.length === 0,
    distinctCount: byLabel.size,
    reasons: Object.freeze(reasons),
    distinctLabels: Object.freeze(
      [...byLabel].map(([label, positions]) =>
        Object.freeze({ label, positions: Object.freeze(positions) }),
      ),
    ),
    overlong: Object.freeze(overlong),
    repeated: Object.freeze(repeated),
  });
}

function freezeListing(listing: ListingForIndex): ListingForIndex {
  Object.freeze(listing.sources);
  if (listing.tags !== undefined) Object.freeze(listing.tags);
  if (listing.categories !== undefined) Object.freeze(listing.categories);
  return Object.freeze(listing);
}

/**
 * Explain tag and category limits on one merged result without changing it.
 * Labels are trimmed and deduplicated by the same rules as batch conversion;
 * source positions refer to each original listing's zero-based field arrays.
 */
export function diagnoseMergedIndexLabels(
  merged: MergedListing<SourceListing>,
): IndexLabelImportFeedback {
  if (
    merged === null ||
    typeof merged !== "object" ||
    !Array.isArray(merged.listings)
  ) {
    throw new TypeError("merged skill must contain a listings array");
  }
  const inspected = fields.map((field) => inspectField(merged, field)) as [
    LabelFieldFeedback,
    LabelFieldFeedback,
  ];
  const fits = inspected.every((field) => field.fits);
  if (!fits) return Object.freeze({ fits, fields: Object.freeze(inspected) });

  return Object.freeze({
    fits: true,
    fields: Object.freeze(inspected),
    listing: freezeListing(mergedSkillToListing(merged)),
  });
}
