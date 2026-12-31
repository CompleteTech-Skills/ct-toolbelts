import { entryFromListing } from "./index-entry.ts";
import type { IndexEntry, ListingForIndex } from "./index-entry.ts";

export type RepresentationStatus =
  "absent" | "preserved" | "shortened" | "omitted" | "rejected";

export type FieldKind = "text" | "list";

export type AuditedTextField = "name" | "description" | "version" | "provider";
export type AuditedListField = "sources" | "tags" | "categories";
export type AuditedField = AuditedTextField | AuditedListField;

export type ListRejectionReason =
  | "not-array"
  | "sparse-array"
  | "empty-list"
  | "too-many-items"
  | "invalid-item"
  | "item-empty"
  | "item-too-long";

export type FieldAudit = {
  entryId: string;
  /** Zero-based position in the supplied list; present in aggregate reports. */
  listingIndex?: number;
  field: AuditedField;
  kind: FieldKind;
  status: RepresentationStatus;
  unit: "code-units" | "items";
  originalCount: number | null;
  retainedCount: number | null;
  droppedCount: number;
  limit: number;
  maxItemLength?: number;
  surrogateBoundaryAdjusted?: boolean;
  reasons?: ListRejectionReason[];
};

export type ShortenedFieldSummary = {
  entryId: string;
  listingIndex?: number;
  field: AuditedTextField;
  originalCount: number;
  retainedCount: number;
  droppedCount: number;
  limit: number;
  surrogateBoundaryAdjusted: boolean;
};

export type OmittedFieldSummary = {
  entryId: string;
  listingIndex?: number;
  field: AuditedTextField;
  originalCount: number;
  retainedCount: 0;
  droppedCount: number;
  limit: number;
};

export type RejectedListRecord = {
  entryId: string;
  listingIndex?: number;
  field: AuditedListField;
  originalCount: number;
  retainedCount: 0;
  maxCount: number;
  maxItemLength: number;
  reasons: ListRejectionReason[];
  emptyItemCount: number;
  tooLongItemCount: number;
  invalidItemCount: number;
  sparseItemCount: number;
};

export type EntryRepresentationAudit = {
  entryId: string;
  /** Zero-based position in the supplied list; present in aggregate reports. */
  listingIndex?: number;
  converted: boolean;
  fields: FieldAudit[];
  shortenedFields: AuditedTextField[];
  omittedFields: AuditedTextField[];
  rejectedLists: RejectedListRecord[];
  conversionError?: string;
};

export type RepresentationLossReport = {
  basis: "supplied-listings-only";
  reviewedListings: number;
  convertedListings: number;
  rejectedListings: number;
  counts: {
    absent: number;
    preserved: number;
    shortened: number;
    omitted: number;
    rejected: number;
  };
  shortenedFields: ShortenedFieldSummary[];
  omittedFields: OmittedFieldSummary[];
  rejectedLists: RejectedListRecord[];
  entries: EntryRepresentationAudit[];
};

export type AuditOptions = {
  mayBeSaved?: boolean;
  private?: boolean;
};

const TEXT_LIMITS: Readonly<Record<AuditedTextField, number>> = {
  name: 200,
  description: 2000,
  version: 120,
  provider: 120,
};

const TEXT_FIELDS: readonly AuditedTextField[] = [
  "name",
  "description",
  "version",
  "provider",
];

const LIST_FIELDS: readonly AuditedListField[] = [
  "sources",
  "tags",
  "categories",
];

const MAX_LIST_COUNT = 20;
const MAX_LIST_ITEM_LENGTH = 120;

function computeEntryId(listing: ListingForIndex): string {
  if (
    typeof listing.repo === "string" &&
    listing.repo.length > 0 &&
    typeof listing.path === "string" &&
    listing.path.length > 0
  ) {
    return `skill:${JSON.stringify(["repo", listing.repo, listing.path])}`;
  }
  return `skill:${JSON.stringify(["url", listing.listingUrl])}`;
}

function readEntryText(
  entry: IndexEntry,
  field: AuditedTextField,
): string | undefined {
  if (field === "provider") return entry.provider?.value;
  return entry[field];
}

function readEntryList(
  entry: IndexEntry,
  field: AuditedListField,
): string[] | undefined {
  if (field === "sources") return entry.sources.value;
  if (field === "tags") return entry.sourceTags;
  return entry.sourceCategories;
}

function isSurrogateBoundaryAdjusted(
  original: string,
  retained: string,
  limit: number,
): boolean {
  if (original.length <= limit || retained.length !== limit - 1) return false;
  const last = original.charCodeAt(limit - 1);
  const next = original.charCodeAt(limit);
  return last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

function sameStringList(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function inspectList(
  entryId: string,
  field: AuditedListField,
  value: unknown,
  allowEmpty: boolean,
): RejectedListRecord | undefined {
  const reasons: ListRejectionReason[] = [];
  if (!Array.isArray(value)) {
    return {
      entryId,
      field,
      originalCount: 0,
      retainedCount: 0,
      maxCount: MAX_LIST_COUNT,
      maxItemLength: MAX_LIST_ITEM_LENGTH,
      reasons: ["not-array"],
      emptyItemCount: 0,
      tooLongItemCount: 0,
      invalidItemCount: 0,
      sparseItemCount: 0,
    };
  }

  if (value.length > MAX_LIST_COUNT) reasons.push("too-many-items");
  if (!allowEmpty && value.length === 0) reasons.push("empty-list");

  let sparseItemCount = 0;
  let invalidItemCount = 0;
  let emptyItemCount = 0;
  let tooLongItemCount = 0;

  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) {
      sparseItemCount++;
      continue;
    }
    const item: unknown = value[index];
    if (typeof item !== "string") {
      invalidItemCount++;
      continue;
    }
    if (item.trim().length === 0) emptyItemCount++;
    if (item.length > MAX_LIST_ITEM_LENGTH) tooLongItemCount++;
  }

  if (sparseItemCount > 0) reasons.push("sparse-array");
  if (invalidItemCount > 0) reasons.push("invalid-item");
  if (emptyItemCount > 0) reasons.push("item-empty");
  if (tooLongItemCount > 0) reasons.push("item-too-long");

  if (reasons.length === 0) return undefined;
  return {
    entryId,
    field,
    originalCount: value.length,
    retainedCount: 0,
    maxCount: MAX_LIST_COUNT,
    maxItemLength: MAX_LIST_ITEM_LENGTH,
    reasons,
    emptyItemCount,
    tooLongItemCount,
    invalidItemCount,
    sparseItemCount,
  };
}

function auditConvertedEntry(
  listing: ListingForIndex,
  entry: IndexEntry,
): EntryRepresentationAudit {
  const fields: FieldAudit[] = [];
  const shortenedFields: AuditedTextField[] = [];
  const omittedFields: AuditedTextField[] = [];

  for (const field of TEXT_FIELDS) {
    const limit = TEXT_LIMITS[field];
    const supplied = listing[field];
    const retained = readEntryText(entry, field);

    if (supplied === undefined) {
      fields.push({
        entryId: entry.id,
        field,
        kind: "text",
        status: "absent",
        unit: "code-units",
        originalCount: null,
        retainedCount: null,
        droppedCount: 0,
        limit,
      });
      continue;
    }

    if (retained === undefined) {
      omittedFields.push(field);
      fields.push({
        entryId: entry.id,
        field,
        kind: "text",
        status: "omitted",
        unit: "code-units",
        originalCount: supplied.length,
        retainedCount: 0,
        droppedCount: supplied.length,
        limit,
      });
      continue;
    }

    if (retained === supplied) {
      fields.push({
        entryId: entry.id,
        field,
        kind: "text",
        status: "preserved",
        unit: "code-units",
        originalCount: supplied.length,
        retainedCount: retained.length,
        droppedCount: 0,
        limit,
      });
      continue;
    }

    shortenedFields.push(field);
    fields.push({
      entryId: entry.id,
      field,
      kind: "text",
      status: "shortened",
      unit: "code-units",
      originalCount: supplied.length,
      retainedCount: retained.length,
      droppedCount: supplied.length - retained.length,
      limit,
      surrogateBoundaryAdjusted: isSurrogateBoundaryAdjusted(
        supplied,
        retained,
        limit,
      ),
    });
  }

  for (const field of LIST_FIELDS) {
    const supplied = listing[field];
    const retained = readEntryList(entry, field);

    if (supplied === undefined) {
      fields.push({
        entryId: entry.id,
        field,
        kind: "list",
        status: "absent",
        unit: "items",
        originalCount: null,
        retainedCount: null,
        droppedCount: 0,
        limit: MAX_LIST_COUNT,
        maxItemLength: MAX_LIST_ITEM_LENGTH,
      });
      continue;
    }

    if (retained === undefined) {
      fields.push({
        entryId: entry.id,
        field,
        kind: "list",
        status: "omitted",
        unit: "items",
        originalCount: supplied.length,
        retainedCount: 0,
        droppedCount: supplied.length,
        limit: MAX_LIST_COUNT,
        maxItemLength: MAX_LIST_ITEM_LENGTH,
      });
      continue;
    }

    const exact = sameStringList(supplied, retained);
    fields.push({
      entryId: entry.id,
      field,
      kind: "list",
      status: exact ? "preserved" : "shortened",
      unit: "items",
      originalCount: supplied.length,
      retainedCount: retained.length,
      droppedCount: exact ? 0 : Math.max(0, supplied.length - retained.length),
      limit: MAX_LIST_COUNT,
      maxItemLength: MAX_LIST_ITEM_LENGTH,
    });
  }

  return {
    entryId: entry.id,
    converted: true,
    fields,
    shortenedFields,
    omittedFields,
    rejectedLists: [],
  };
}

function auditRejectedListing(
  listing: ListingForIndex,
  error: unknown,
): EntryRepresentationAudit {
  const entryId = computeEntryId(listing);
  const fields: FieldAudit[] = [];
  const rejectedLists: RejectedListRecord[] = [];

  for (const field of TEXT_FIELDS) {
    const supplied = listing[field];
    const limit = TEXT_LIMITS[field];
    fields.push({
      entryId,
      field,
      kind: "text",
      status: supplied === undefined ? "absent" : "rejected",
      unit: "code-units",
      originalCount: supplied === undefined ? null : supplied.length,
      retainedCount: supplied === undefined ? null : 0,
      droppedCount: supplied === undefined ? 0 : supplied.length,
      limit,
    });
  }

  for (const field of LIST_FIELDS) {
    const supplied = listing[field];
    if (supplied === undefined) {
      fields.push({
        entryId,
        field,
        kind: "list",
        status: "absent",
        unit: "items",
        originalCount: null,
        retainedCount: null,
        droppedCount: 0,
        limit: MAX_LIST_COUNT,
        maxItemLength: MAX_LIST_ITEM_LENGTH,
      });
      continue;
    }

    const rejection = inspectList(
      entryId,
      field,
      supplied,
      field !== "sources",
    );
    if (rejection !== undefined) {
      rejectedLists.push(rejection);
      fields.push({
        entryId,
        field,
        kind: "list",
        status: "rejected",
        unit: "items",
        originalCount: rejection.originalCount,
        retainedCount: 0,
        droppedCount: rejection.originalCount,
        limit: MAX_LIST_COUNT,
        maxItemLength: MAX_LIST_ITEM_LENGTH,
        reasons: rejection.reasons,
      });
    } else {
      fields.push({
        entryId,
        field,
        kind: "list",
        status: "rejected",
        unit: "items",
        originalCount: supplied.length,
        retainedCount: 0,
        droppedCount: supplied.length,
        limit: MAX_LIST_COUNT,
        maxItemLength: MAX_LIST_ITEM_LENGTH,
      });
    }
  }

  return {
    entryId,
    converted: false,
    fields,
    shortenedFields: [],
    omittedFields: [],
    rejectedLists,
    conversionError:
      error instanceof Error ? error.message : "listing conversion failed",
  };
}

/**
 * Audit a single listing against the actual entryFromListing converter without
 * mutating inputs, truncating lists, or copying description text into the result.
 */
export function auditListingRepresentation(
  listing: ListingForIndex,
  options: AuditOptions = {},
): EntryRepresentationAudit {
  try {
    const entry = entryFromListing(listing, {
      mayBeSaved: options.mayBeSaved ?? true,
      private: options.private ?? false,
    });
    return auditConvertedEntry(listing, entry);
  } catch (error) {
    return auditRejectedListing(listing, error);
  }
}

/**
 * Produce a read-only summary report of field absence, preservation, shortening,
 * omission, and rejected lists across supplied listings.
 */
export function auditIndexEntryRepresentationLoss(
  listings: readonly ListingForIndex[],
  options: AuditOptions = {},
): RepresentationLossReport {
  const entries = listings.map((listing, listingIndex) => {
    const audit = auditListingRepresentation(listing, options);
    return {
      ...audit,
      listingIndex,
      fields: audit.fields.map((field) => ({ ...field, listingIndex })),
      rejectedLists: audit.rejectedLists.map((rejected) => ({
        ...rejected,
        listingIndex,
      })),
    };
  });
  const counts = {
    absent: 0,
    preserved: 0,
    shortened: 0,
    omitted: 0,
    rejected: 0,
  };
  const shortenedFields: ShortenedFieldSummary[] = [];
  const omittedFields: OmittedFieldSummary[] = [];
  const rejectedLists: RejectedListRecord[] = [];
  let convertedListings = 0;
  let rejectedListings = 0;

  for (const entry of entries) {
    if (entry.converted) convertedListings++;
    else rejectedListings++;

    for (const fieldAudit of entry.fields) {
      counts[fieldAudit.status]++;
      if (fieldAudit.status === "shortened" && fieldAudit.kind === "text") {
        shortenedFields.push({
          entryId: fieldAudit.entryId,
          listingIndex: fieldAudit.listingIndex,
          field: fieldAudit.field as AuditedTextField,
          originalCount: fieldAudit.originalCount!,
          retainedCount: fieldAudit.retainedCount!,
          droppedCount: fieldAudit.droppedCount,
          limit: fieldAudit.limit,
          surrogateBoundaryAdjusted:
            fieldAudit.surrogateBoundaryAdjusted ?? false,
        });
      }
      if (fieldAudit.status === "omitted" && fieldAudit.kind === "text") {
        omittedFields.push({
          entryId: fieldAudit.entryId,
          listingIndex: fieldAudit.listingIndex,
          field: fieldAudit.field as AuditedTextField,
          originalCount: fieldAudit.originalCount!,
          retainedCount: 0,
          droppedCount: fieldAudit.droppedCount,
          limit: fieldAudit.limit,
        });
      }
    }

    for (const rejected of entry.rejectedLists) {
      rejectedLists.push(rejected);
    }
  }

  return {
    basis: "supplied-listings-only",
    reviewedListings: entries.length,
    convertedListings,
    rejectedListings,
    counts,
    shortenedFields,
    omittedFields,
    rejectedLists,
    entries,
  };
}
