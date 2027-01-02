import type { IndexEntry, ListingForIndex } from "./index-entry.ts";
import {
  auditListingRepresentation,
  type AuditedField,
  type EntryRepresentationAudit,
  type RepresentationStatus,
} from "./index-entry-representation-loss.ts";
import { diffIndexEntryProvenance } from "./index-entry-provenance-diff.ts";
import { entryFromListing } from "./index-entry.ts";

export type IndexNormalizationOriginReview = {
  basis: "supplied-listing-revisions-only";
  status: "compared" | "not-comparable";
  before: EntryRepresentationAudit;
  after: EntryRepresentationAudit;
  provenanceDiff?: ReturnType<typeof diffIndexEntryProvenance>;
  newlyShortenedFields: AuditedField[];
  newlyOmittedFields: AuditedField[];
  recoveredFields: AuditedField[];
  sourceDataChangedFields: AuditedField[];
  statusChanges: Array<{
    field: AuditedField;
    from: RepresentationStatus;
    to: RepresentationStatus;
  }>;
};

function changedStatuses(
  before: EntryRepresentationAudit,
  after: EntryRepresentationAudit,
): IndexNormalizationOriginReview["statusChanges"] {
  const prior = new Map(
    before.fields.map((field) => [field.field, field.status]),
  );
  const changes: IndexNormalizationOriginReview["statusChanges"] = [];
  for (const field of after.fields) {
    const from = prior.get(field.field);
    if (from !== undefined && from !== field.status) {
      changes.push({ field: field.field, from, to: field.status });
    }
  }
  return changes;
}

function changedSourceFields(
  before: ListingForIndex,
  after: ListingForIndex,
): AuditedField[] {
  const fields: Array<[AuditedField, unknown, unknown]> = [
    ["name", before.name, after.name],
    ["description", before.description, after.description],
    ["version", before.version, after.version],
    ["provider", before.provider, after.provider],
    ["sources", before.sources, after.sources],
    ["tags", before.tags, after.tags],
    ["categories", before.categories, after.categories],
  ];
  return fields
    .filter(([, left, right]) => JSON.stringify(left) !== JSON.stringify(right))
    .map(([field]) => field);
}

/** Compare how two supplied revisions normalize and attribute the same listing. */
export function reviewIndexNormalizationOriginChange(
  beforeListing: ListingForIndex,
  afterListing: ListingForIndex,
  options: {
    mayBeSaved?: boolean;
    private?: boolean;
    /** Optional already-normalized snapshots, for revisions with external inference. */
    entries?: { before: IndexEntry; after: IndexEntry };
  } = {},
): IndexNormalizationOriginReview {
  const before = auditListingRepresentation(beforeListing, options);
  const after = auditListingRepresentation(afterListing, options);
  const statusChanges = changedStatuses(before, after);
  const sourceDataChangedFields = changedSourceFields(
    beforeListing,
    afterListing,
  );
  const newlyShortenedFields = statusChanges
    .filter((change) => change.to === "shortened")
    .map((change) => change.field);
  const newlyOmittedFields = statusChanges
    .filter((change) => change.to === "omitted")
    .map((change) => change.field);
  const recoveredFields = statusChanges
    .filter((change) => change.from === "omitted" && change.to !== "omitted")
    .map((change) => change.field);

  if (!before.converted || !after.converted) {
    return {
      basis: "supplied-listing-revisions-only",
      status: "not-comparable",
      before,
      after,
      newlyShortenedFields,
      newlyOmittedFields,
      recoveredFields,
      sourceDataChangedFields,
      statusChanges,
    };
  }

  const toEntry = (listing: ListingForIndex): IndexEntry =>
    entryFromListing(listing, {
      mayBeSaved: options.mayBeSaved ?? true,
      private: options.private ?? false,
    });
  const provenanceDiff = diffIndexEntryProvenance(
    options.entries?.before ?? toEntry(beforeListing),
    options.entries?.after ?? toEntry(afterListing),
  );
  return {
    basis: "supplied-listing-revisions-only",
    status: "compared",
    before,
    after,
    provenanceDiff,
    newlyShortenedFields,
    newlyOmittedFields,
    recoveredFields,
    sourceDataChangedFields,
    statusChanges,
  };
}
