import assert from "node:assert/strict";
import test from "node:test";
import {
  CATEGORIES,
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import {
  auditIndexEntryRepresentationLoss,
  auditListingRepresentation,
} from "../packages/core/src/index-entry-representation-loss.ts";

const LIST_LIMIT = 20;
const LABEL_LIMIT = 120;
const DESCRIPTION_LIMIT = 2000;
const PROVIDER_LIMIT = 120;
const FIXED_CATEGORY_SET = new Set(CATEGORIES);

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    freezeDeep(value[key]);
  }
  return Object.freeze(value);
}

function makeListing(overrides = {}) {
  return {
    name: "Synthetic Label Fixture",
    listingUrl: "https://catalog.test/synthetic-label-fixture",
    repo: "example-org/synthetic-label-fixtures",
    path: "skills/synthetic-label-fixture",
    sources: ["synthetic-catalog"],
    ...overrides,
  };
}

function makeExactLabel(prefix, suffix, length = LABEL_LIMIT) {
  const padLength = length - prefix.length - suffix.length;
  assert.ok(padLength >= 0, `label parts exceed target length ${length}`);
  const result = `${prefix}${"x".repeat(padLength)}${suffix}`;
  assert.equal(result.length, length);
  return result;
}

function roundTripAndValidate(entry) {
  const serialized = JSON.stringify(entry);
  const parsed = JSON.parse(serialized);
  return checkIndexEntry(parsed);
}

function traceRepresentablePositions(original, retained) {
  const representable = [];
  const dropped = [];
  for (let index = 0; index < original.length; index++) {
    if (
      retained !== undefined &&
      index < retained.length &&
      retained[index] === original[index]
    ) {
      representable.push(index);
    } else {
      dropped.push(index);
    }
  }
  return { representable, dropped };
}

function assertEveryRetainedLabelHasSourceWitness(source, retained) {
  for (let index = 0; index < retained.length; index++) {
    assert.equal(
      retained[index],
      source[index],
      `retained label at index ${index} must match its source witness`,
    );
  }
}

function byField(audit) {
  return Object.fromEntries(audit.fields.map((item) => [item.field, item]));
}

test("short unmodified control preserves every label position across conversion, validation and JSON round trip", () => {
  const tags = ["convert a PDF to text", "search local notes", "export csv"];
  const categories = ["documents-and-files"];
  const listing = freezeDeep(
    makeListing({
      name: "Short Control",
      tags,
      categories,
      description: "Convert a PDF to text from a local file.",
      provider: "Synthetic Publisher",
    }),
  );
  const snapshot = JSON.stringify(listing);

  const entry = entryFromListing(listing, { mayBeSaved: true });
  const roundTripped = roundTripAndValidate(entry);

  assert.deepEqual(roundTripped, entry);
  assert.equal(roundTripped.tasks, undefined);
  assert.deepEqual(roundTripped.category, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.ok(FIXED_CATEGORY_SET.has(roundTripped.category.value));

  assertEveryRetainedLabelHasSourceWitness(tags, roundTripped.sourceTags);
  assertEveryRetainedLabelHasSourceWitness(
    categories,
    roundTripped.sourceCategories,
  );
  assert.deepEqual(traceRepresentablePositions(tags, roundTripped.sourceTags), {
    representable: [0, 1, 2],
    dropped: [],
  });
  assert.deepEqual(
    traceRepresentablePositions(categories, roundTripped.sourceCategories),
    { representable: [0], dropped: [] },
  );

  const audit = auditListingRepresentation(listing);
  const fields = byField(audit);
  assert.equal(audit.converted, true);
  assert.deepEqual(audit.shortenedFields, []);
  assert.deepEqual(audit.omittedFields, []);
  assert.deepEqual(audit.rejectedLists, []);
  assert.equal(fields.tags.status, "preserved");
  assert.equal(fields.tags.originalCount, 3);
  assert.equal(fields.tags.retainedCount, 3);
  assert.equal(fields.tags.droppedCount, 0);
  assert.equal(fields.categories.status, "preserved");
  assert.equal(fields.categories.originalCount, 1);
  assert.equal(fields.categories.retainedCount, 1);
  assert.equal(fields.categories.droppedCount, 0);
  assert.equal(JSON.stringify(listing), snapshot);
});

test("exact 120-character labels with shared prefix, repeats and later short labels remain representable at 20 items", () => {
  const sharedTagPrefix = makeExactLabel("tag-group-", "", 114);
  const sharedCategoryPrefix = makeExactLabel("documents-and-files-", "", 114);

  const tags = [
    ...Array.from(
      { length: 10 },
      (_, index) => `${sharedTagPrefix}t${String(index).padStart(5, "0")}`,
    ),
    `${sharedTagPrefix}repeat`,
    `${sharedTagPrefix}repeat`,
    `${sharedTagPrefix}after1`,
    `${sharedTagPrefix}after2`,
    "short-a",
    "short-b",
    "short-c",
    "short-d",
    "short-e",
    "short-f",
  ];
  const categories = [
    ...Array.from(
      { length: 10 },
      (_, index) => `${sharedCategoryPrefix}c${String(index).padStart(5, "0")}`,
    ),
    `${sharedCategoryPrefix}repeat`,
    `${sharedCategoryPrefix}repeat`,
    `${sharedCategoryPrefix}after1`,
    `${sharedCategoryPrefix}after2`,
    "security",
    "testing-and-quality",
    "data-and-analysis",
    "research-and-search",
    "writing-and-content",
    "other",
  ];

  assert.equal(tags.length, LIST_LIMIT);
  assert.equal(categories.length, LIST_LIMIT);
  assert.equal(
    new Set(tags.slice(0, 10)).size,
    10,
    "initial long tags must be distinct",
  );
  assert.equal(
    new Set(tags.slice(0, 10).map((item) => item.slice(0, 114))).size,
    1,
    "initial long tags must share the 114-char prefix",
  );
  assert.equal(tags[10], tags[11]);
  assert.equal(categories[10], categories[11]);

  const listing = freezeDeep(
    makeListing({
      name: "Exact Boundary Control",
      tags,
      categories,
    }),
  );

  const entry = entryFromListing(listing, { mayBeSaved: true });
  const roundTripped = roundTripAndValidate(entry);

  assert.deepEqual(roundTripped, entry);
  assert.equal(roundTripped.tasks, undefined);
  assert.equal(roundTripped.category, undefined);

  assertEveryRetainedLabelHasSourceWitness(tags, roundTripped.sourceTags);
  assertEveryRetainedLabelHasSourceWitness(
    categories,
    roundTripped.sourceCategories,
  );
  assert.deepEqual(traceRepresentablePositions(tags, roundTripped.sourceTags), {
    representable: Array.from({ length: LIST_LIMIT }, (_, index) => index),
    dropped: [],
  });
  assert.deepEqual(
    traceRepresentablePositions(categories, roundTripped.sourceCategories),
    {
      representable: Array.from({ length: LIST_LIMIT }, (_, index) => index),
      dropped: [],
    },
  );
  assert.equal(
    new Set(roundTripped.sourceTags.slice(0, 10)).size,
    10,
    "distinct long tags must stay distinct after JSON round trip",
  );
  assert.equal(roundTripped.sourceTags[10], roundTripped.sourceTags[11]);
  assert.deepEqual(roundTripped.sourceTags.slice(14), tags.slice(14));
  assert.deepEqual(
    roundTripped.sourceCategories.slice(14),
    categories.slice(14),
  );

  const audit = auditListingRepresentation(listing);
  const fields = byField(audit);
  assert.equal(audit.converted, true);
  assert.equal(fields.tags.status, "preserved");
  assert.equal(fields.tags.originalCount, LIST_LIMIT);
  assert.equal(fields.tags.retainedCount, LIST_LIMIT);
  assert.equal(fields.categories.status, "preserved");
  assert.equal(fields.categories.originalCount, LIST_LIMIT);
  assert.equal(fields.categories.retainedCount, LIST_LIMIT);
});

test("tags sharing a 120-character prefix with distinct suffixes past the limit are rejected instead of collapsed", () => {
  const sharedPrefix = makeExactLabel(
    "convert-a-pdf-to-text-",
    "",
    LABEL_LIMIT,
  );
  const tags = [
    `${sharedPrefix}-variant-a`,
    `${sharedPrefix}-variant-b`,
    `${sharedPrefix}-repeat`,
    `${sharedPrefix}-repeat`,
    "late-short-one",
    "late-short-two",
  ];
  assert.equal(new Set(tags).size, 5, "source tags have 5 distinct values");
  assert.equal(
    new Set(tags.slice(0, 4).map((item) => item.slice(0, LABEL_LIMIT))).size,
    1,
    "first four source tags collapse only if clipped to 120 characters",
  );

  const listing = freezeDeep(
    makeListing({
      name: "Overlong Common Prefix Tags",
      tags,
      categories: ["documents-and-files"],
    }),
  );

  assert.throws(
    () => entryFromListing(listing, { mayBeSaved: true }),
    /sourceTags\[0\] must be a non-empty string of at most 120 characters/,
  );

  const candidate = {
    ...entryFromListing(makeListing({ categories: ["documents-and-files"] }), {
      mayBeSaved: true,
    }),
    sourceTags: [...tags],
  };
  assert.throws(
    () => checkIndexEntry(candidate),
    /sourceTags\[0\] must be a non-empty string of at most 120 characters/,
  );

  // Confirm none of the original positions become partially representable.
  assert.deepEqual(traceRepresentablePositions(tags, undefined), {
    representable: [],
    dropped: [0, 1, 2, 3, 4, 5],
  });

  const audit = auditListingRepresentation(listing);
  const fields = byField(audit);
  assert.equal(audit.converted, false);
  assert.equal(fields.tags.status, "rejected");
  assert.equal(fields.tags.originalCount, 6);
  assert.equal(fields.tags.retainedCount, 0);
  assert.equal(fields.tags.droppedCount, 6);
  assert.deepEqual(fields.tags.reasons, ["item-too-long"]);
  assert.equal(audit.rejectedLists.length, 1);
  assert.equal(audit.rejectedLists[0].field, "tags");
  assert.equal(audit.rejectedLists[0].tooLongItemCount, 4);
  assert.equal(audit.rejectedLists[0].maxItemLength, LABEL_LIMIT);
});

test("categories beyond list and label limits with repeats at the cutoff are rejected without dropping later short labels", () => {
  const sharedPrefix = makeExactLabel(
    "documents-and-files-custom-",
    "",
    LABEL_LIMIT,
  );
  const categories = [
    ...Array.from(
      { length: 18 },
      (_, index) => `custom-cat-${String(index).padStart(2, "0")}`,
    ),
    `${sharedPrefix}-a`,
    `${sharedPrefix}-b`,
    `${sharedPrefix}-b`,
    "security",
    "other",
  ];
  assert.equal(categories.length, 23);
  assert.equal(categories[19], categories[20]);
  assert.equal(
    categories[18].slice(0, LABEL_LIMIT),
    categories[19].slice(0, LABEL_LIMIT),
  );

  const listing = freezeDeep(
    makeListing({
      name: "Overlong Categories Past Cutoff",
      categories,
    }),
  );

  assert.throws(
    () => entryFromListing(listing, { mayBeSaved: true }),
    /sourceCategories must be a list of at most 20 values/,
  );

  const candidate = {
    ...entryFromListing(makeListing(), { mayBeSaved: true }),
    sourceCategories: [...categories],
  };
  assert.throws(
    () => checkIndexEntry(candidate),
    /sourceCategories must be a list of at most 20 values/,
  );

  const audit = auditListingRepresentation(listing);
  const fields = byField(audit);
  assert.equal(audit.converted, false);
  assert.equal(fields.categories.status, "rejected");
  assert.equal(fields.categories.originalCount, 23);
  assert.equal(fields.categories.retainedCount, 0);
  assert.equal(fields.categories.droppedCount, 23);
  assert.deepEqual(fields.categories.reasons, [
    "too-many-items",
    "item-too-long",
  ]);
  assert.equal(audit.rejectedLists.length, 1);
  assert.equal(audit.rejectedLists[0].tooLongItemCount, 3);
  assert.equal(audit.rejectedLists[0].maxCount, LIST_LIMIT);
});

test("single raw category hint prefixed with a fixed category past 120 characters is rejected, never promoted", () => {
  const paddedHint = `${"documents-and-files"}${" ".repeat(LABEL_LIMIT - "documents-and-files".length)}-unsupported-suffix`;
  assert.ok(paddedHint.length > LABEL_LIMIT);
  assert.equal(
    paddedHint.slice(0, LABEL_LIMIT).trim(),
    "documents-and-files",
    "prefix would falsely match a fixed category if clipped",
  );

  const listing = freezeDeep(
    makeListing({
      name: "Raw Category Hint Past Limit",
      categories: [paddedHint],
    }),
  );

  assert.throws(
    () => entryFromListing(listing, { mayBeSaved: true }),
    /sourceCategories\[0\] must be a non-empty string of at most 120 characters/,
  );

  const unsupportedShort = freezeDeep(
    makeListing({
      name: "Unsupported Short Category Hint",
      categories: ["documents-and-files-custom"],
    }),
  );
  const entry = entryFromListing(unsupportedShort, { mayBeSaved: true });
  const roundTripped = roundTripAndValidate(entry);
  assert.equal(roundTripped.category, undefined);
  assert.equal(roundTripped.tasks, undefined);
  assert.deepEqual(roundTripped.sourceCategories, [
    "documents-and-files-custom",
  ]);

  const otherOnly = freezeDeep(
    makeListing({
      name: "Other Category Control",
      categories: ["other"],
    }),
  );
  const otherEntry = roundTripAndValidate(
    entryFromListing(otherOnly, { mayBeSaved: true }),
  );
  assert.equal(otherEntry.category, undefined);
  assert.deepEqual(otherEntry.sourceCategories, ["other"]);
});

test("shortening description and provider never invents stated tasks or alters retained labels", () => {
  const longDescription = `${"d".repeat(DESCRIPTION_LIMIT)} Convert a PDF to text.`;
  const longProvider = `${"p".repeat(PROVIDER_LIMIT)} extra-provider-hint`;
  const tags = ["raw-tag-one", "raw-tag-two"];
  const categories = ["documents-and-files", "research-and-search"];
  const listing = freezeDeep(
    makeListing({
      name: "Shortened Text With Raw Hints",
      description: longDescription,
      provider: longProvider,
      tags,
      categories,
    }),
  );

  const entry = entryFromListing(listing, { mayBeSaved: true });
  const roundTripped = roundTripAndValidate(entry);

  assert.equal(roundTripped.tasks, undefined);
  assert.equal(roundTripped.category, undefined);
  assert.equal(roundTripped.description.length, DESCRIPTION_LIMIT);
  assert.equal(roundTripped.provider.value.length, PROVIDER_LIMIT);
  assert.equal(roundTripped.provider.origin, "stated");
  assert.ok(!roundTripped.description.includes("Convert a PDF to text."));
  assertEveryRetainedLabelHasSourceWitness(tags, roundTripped.sourceTags);
  assertEveryRetainedLabelHasSourceWitness(
    categories,
    roundTripped.sourceCategories,
  );

  const audit = auditListingRepresentation(listing);
  const fields = byField(audit);
  assert.equal(audit.converted, true);
  assert.deepEqual(audit.shortenedFields, ["description", "provider"]);
  assert.equal(fields.description.status, "shortened");
  assert.equal(
    fields.description.droppedCount,
    longDescription.length - DESCRIPTION_LIMIT,
  );
  assert.equal(fields.provider.status, "shortened");
  assert.equal(
    fields.provider.droppedCount,
    longProvider.length - PROVIDER_LIMIT,
  );
  assert.equal(fields.tags.status, "preserved");
  assert.equal(fields.categories.status, "preserved");
});

test("aggregate representation-loss report aligns with control, exact-limit and rejected synthetic listings", () => {
  const sharedTagPrefix = makeExactLabel("batch-tag-", "", LABEL_LIMIT);
  const listings = freezeDeep([
    makeListing({
      listingUrl: "https://catalog.test/0",
      path: "skills/0",
      tags: ["short-tag"],
      categories: ["security"],
    }),
    makeListing({
      listingUrl: "https://catalog.test/1",
      path: "skills/1",
      tags: Array.from(
        { length: LIST_LIMIT },
        (_, index) => `exact-${String(index).padStart(2, "0")}`,
      ),
      categories: ["other"],
    }),
    makeListing({
      listingUrl: "https://catalog.test/2",
      path: "skills/2",
      tags: [`${sharedTagPrefix}-a`, `${sharedTagPrefix}-b`, "late-short"],
    }),
  ]);
  const snapshot = JSON.stringify(listings);

  const report = auditIndexEntryRepresentationLoss(listings);
  assert.equal(report.basis, "supplied-listings-only");
  assert.equal(report.reviewedListings, 3);
  assert.equal(report.convertedListings, 2);
  assert.equal(report.rejectedListings, 1);
  assert.deepEqual(
    report.entries.map((entry) => entry.listingIndex),
    [0, 1, 2],
  );
  assert.equal(report.rejectedLists.length, 1);
  assert.equal(report.rejectedLists[0].listingIndex, 2);
  assert.equal(report.rejectedLists[0].field, "tags");
  assert.equal(report.rejectedLists[0].tooLongItemCount, 2);
  assert.equal(report.counts.rejected > 0, true);
  assert.equal(JSON.stringify(listings), snapshot);
});
