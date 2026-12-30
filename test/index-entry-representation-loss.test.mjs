import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import {
  auditIndexEntryRepresentationLoss,
  auditListingRepresentation,
} from "../packages/core/src/index-entry-representation-loss.ts";

const EMOJI = "🧵";
const MUSICAL = "𝄞";

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    freezeDeep(value[key]);
  }
  return Object.freeze(value);
}

function makeListing(overrides = {}) {
  return {
    name: "Synthetic Tool",
    listingUrl: "https://catalog.test/synthetic-tool",
    repo: "example-org/synthetic-tools",
    path: "skills/synthetic-tool",
    sources: ["synthetic-a"],
    ...overrides,
  };
}

function expectedId(listing) {
  return listing.repo && listing.path
    ? `skill:${JSON.stringify(["repo", listing.repo, listing.path])}`
    : `skill:${JSON.stringify(["url", listing.listingUrl])}`;
}

test("listing with only required fields distinguishes absent optional fields from preserved required fields", () => {
  const listing = freezeDeep({
    name: "Minimal Synthetic",
    listingUrl: "https://catalog.test/minimal",
    sources: ["source-one"],
  });
  const snapshot = JSON.stringify(listing);

  const report = auditIndexEntryRepresentationLoss([listing]);
  const entry = entryFromListing(listing, { mayBeSaved: true });

  assert.equal(report.basis, "supplied-listings-only");
  assert.equal(report.reviewedListings, 1);
  assert.equal(report.convertedListings, 1);
  assert.equal(report.rejectedListings, 0);
  assert.deepEqual(report.shortenedFields, []);
  assert.deepEqual(report.omittedFields, []);
  assert.deepEqual(report.rejectedLists, []);

  const row = report.entries[0];
  assert.equal(row.entryId, entry.id);
  assert.equal(row.converted, true);
  assert.equal(row.conversionError, undefined);

  const byField = Object.fromEntries(row.fields.map((f) => [f.field, f]));
  assert.equal(byField.name.status, "preserved");
  assert.equal(byField.name.originalCount, listing.name.length);
  assert.equal(byField.name.retainedCount, entry.name.length);
  assert.equal(byField.name.droppedCount, 0);

  assert.equal(byField.sources.status, "preserved");
  assert.equal(byField.sources.originalCount, 1);
  assert.equal(byField.sources.retainedCount, 1);
  assert.equal(byField.sources.unit, "items");

  for (const field of [
    "description",
    "version",
    "provider",
    "tags",
    "categories",
  ]) {
    assert.equal(byField[field].status, "absent");
    assert.equal(byField[field].originalCount, null);
    assert.equal(byField[field].retainedCount, null);
    assert.equal(byField[field].droppedCount, 0);
  }

  assert.equal(report.counts.absent, 5);
  assert.equal(report.counts.preserved, 2);
  assert.equal(report.counts.shortened, 0);
  assert.equal(report.counts.omitted, 0);
  assert.equal(report.counts.rejected, 0);
  assert.equal(JSON.stringify(listing), snapshot);
});

test("exact text limits preserve values with zero loss", () => {
  const listing = freezeDeep(
    makeListing({
      name: `${"n".repeat(198)}${EMOJI}`,
      description: `${"d".repeat(1998)}${MUSICAL}`,
      version: `${"v".repeat(118)}${EMOJI}`,
      provider: `${"p".repeat(118)}${MUSICAL}`,
      sources: ["s1", "s2", "s3"],
      tags: ["alpha", "alpha", "beta"],
      categories: ["documents-and-files"],
    }),
  );

  const entry = entryFromListing(listing, { mayBeSaved: true });
  const audit = auditListingRepresentation(listing);

  assert.equal(audit.converted, true);
  assert.equal(audit.entryId, entry.id);
  assert.deepEqual(audit.shortenedFields, []);
  assert.deepEqual(audit.omittedFields, []);
  assert.deepEqual(audit.rejectedLists, []);

  const byField = Object.fromEntries(audit.fields.map((f) => [f.field, f]));
  assert.equal(byField.name.status, "preserved");
  assert.equal(byField.name.originalCount, 200);
  assert.equal(byField.name.retainedCount, 200);
  assert.equal(byField.description.status, "preserved");
  assert.equal(byField.description.originalCount, 2000);
  assert.equal(byField.description.retainedCount, 2000);
  assert.equal(byField.version.status, "preserved");
  assert.equal(byField.version.originalCount, 120);
  assert.equal(byField.version.retainedCount, 120);
  assert.equal(byField.provider.status, "preserved");
  assert.equal(byField.provider.originalCount, 120);
  assert.equal(byField.provider.retainedCount, 120);
  assert.equal(byField.sources.status, "preserved");
  assert.equal(byField.sources.originalCount, 3);
  assert.equal(byField.sources.retainedCount, 3);
  assert.equal(byField.tags.status, "preserved");
  assert.equal(byField.tags.originalCount, 3);
  assert.equal(byField.tags.retainedCount, 3);
});

test("detects text overflows across surrogate boundaries and agrees with entryFromListing", () => {
  const specs = [
    { field: "name", limit: 200, read: (entry) => entry.name },
    { field: "description", limit: 2000, read: (entry) => entry.description },
    { field: "version", limit: 120, read: (entry) => entry.version },
    { field: "provider", limit: 120, read: (entry) => entry.provider?.value },
  ];

  for (const { field, limit, read } of specs) {
    const cases = [
      {
        label: "surrogate fits at limit",
        input: `${"a".repeat(limit - 2)}${EMOJI}tail`,
        expectedLen: limit,
        adjusted: false,
      },
      {
        label: "surrogate straddles limit",
        input: `${"b".repeat(limit - 1)}${MUSICAL}tail`,
        expectedLen: limit - 1,
        adjusted: true,
      },
      {
        label: "surrogate starts after limit",
        input: `${"c".repeat(limit)}${EMOJI}tail`,
        expectedLen: limit,
        adjusted: false,
      },
    ];

    for (const { label, input, expectedLen, adjusted } of cases) {
      const listing = freezeDeep(makeListing({ [field]: input }));
      const entry = entryFromListing(listing, { mayBeSaved: false });
      const report = auditIndexEntryRepresentationLoss([listing], {
        mayBeSaved: false,
      });

      assert.equal(read(entry).length, expectedLen, `${field}: ${label}`);
      assert.equal(report.shortenedFields.length, 1, `${field}: ${label}`);
      assert.equal(report.shortenedFields[0].entryId, entry.id);
      assert.equal(report.shortenedFields[0].field, field);
      assert.equal(report.shortenedFields[0].originalCount, input.length);
      assert.equal(report.shortenedFields[0].retainedCount, read(entry).length);
      assert.equal(
        report.shortenedFields[0].droppedCount,
        input.length - read(entry).length,
      );
      assert.equal(report.shortenedFields[0].limit, limit);
      assert.equal(
        report.shortenedFields[0].surrogateBoundaryAdjusted,
        adjusted,
        `${field}: ${label}`,
      );
    }
  }
});

test("distinguishes omission of whitespace-only optional text fields without copying descriptions", () => {
  const sentinel = "SENSITIVE_DESCRIPTION_SENTINEL_12345";
  const listing = freezeDeep(
    makeListing({
      description: `${sentinel}${"x".repeat(2005)}`,
      version: "   \t  ",
      provider: "",
    }),
  );

  const entry = entryFromListing(listing, { mayBeSaved: true });
  const report = auditIndexEntryRepresentationLoss([listing]);
  const serialized = JSON.stringify(report);

  assert.ok(!serialized.includes(sentinel));
  assert.equal(entry.version, undefined);
  assert.equal(entry.provider, undefined);
  assert.equal(report.counts.shortened, 1);
  assert.equal(report.counts.omitted, 2);

  assert.deepEqual(
    report.omittedFields.map((item) => ({
      field: item.field,
      originalCount: item.originalCount,
      retainedCount: item.retainedCount,
      droppedCount: item.droppedCount,
    })),
    [
      { field: "version", originalCount: 6, retainedCount: 0, droppedCount: 6 },
      {
        field: "provider",
        originalCount: 0,
        retainedCount: 0,
        droppedCount: 0,
      },
    ],
  );
  assert.equal(report.shortenedFields[0].field, "description");
  assert.equal(report.shortenedFields[0].entryId, entry.id);
  assert.equal(report.shortenedFields[0].originalCount, sentinel.length + 2005);
  assert.equal(report.shortenedFields[0].retainedCount, 2000);
});

test("preserves repeated tags and multiple sources exactly up to the 20-item limit", () => {
  const twentySources = Array.from({ length: 20 }, (_, i) => `source-${i + 1}`);
  const twentyRepeatedTags = Array.from({ length: 20 }, (_, i) =>
    i % 2 === 0 ? "repeat" : `tag-${i + 1}`,
  );
  const exactItem = `${"u".repeat(118)}${EMOJI}`;
  const listing = freezeDeep(
    makeListing({
      sources: twentySources,
      tags: twentyRepeatedTags,
      categories: [exactItem, "other"],
    }),
  );
  const snapshot = JSON.stringify(listing);

  const entry = entryFromListing(listing, { mayBeSaved: true });
  const report = auditIndexEntryRepresentationLoss([listing]);

  assert.equal(report.convertedListings, 1);
  assert.equal(report.rejectedListings, 0);
  assert.deepEqual(report.rejectedLists, []);
  assert.deepEqual(entry.sources.value, twentySources);
  assert.deepEqual(entry.sourceTags, twentyRepeatedTags);

  const byField = Object.fromEntries(
    report.entries[0].fields.map((f) => [f.field, f]),
  );
  assert.equal(byField.sources.status, "preserved");
  assert.equal(byField.sources.originalCount, 20);
  assert.equal(byField.sources.retainedCount, 20);
  assert.equal(byField.tags.status, "preserved");
  assert.equal(byField.tags.originalCount, 20);
  assert.equal(byField.tags.retainedCount, 20);
  assert.equal(byField.categories.status, "preserved");
  assert.equal(byField.categories.originalCount, 2);
  assert.equal(byField.categories.retainedCount, 2);
  assert.equal(JSON.stringify(listing), snapshot);
});

test("records rejected lists separately without truncating or modifying inputs", () => {
  const tooManyTags = Array.from({ length: 21 }, (_, i) => `tag-${i}`);
  const tooLongSource = "s".repeat(121);
  const listing = freezeDeep(
    makeListing({
      name: "Overflow Lists",
      description: "DESCRIPTION_MUST_NOT_APPEAR_IN_SUMMARY",
      sources: ["ok-source", tooLongSource],
      tags: tooManyTags,
      categories: ["   ", "c".repeat(121)],
    }),
  );
  const snapshot = JSON.stringify(listing);

  assert.throws(() => entryFromListing(listing, { mayBeSaved: true }));

  const report = auditIndexEntryRepresentationLoss([listing]);
  const serialized = JSON.stringify(report);

  assert.ok(!serialized.includes("DESCRIPTION_MUST_NOT_APPEAR_IN_SUMMARY"));
  assert.equal(report.reviewedListings, 1);
  assert.equal(report.convertedListings, 0);
  assert.equal(report.rejectedListings, 1);
  assert.equal(report.entries[0].converted, false);
  assert.equal(report.entries[0].entryId, expectedId(listing));
  assert.equal(report.rejectedLists.length, 3);

  const byField = Object.fromEntries(
    report.rejectedLists.map((item) => [item.field, item]),
  );
  assert.equal(byField.sources.originalCount, 2);
  assert.equal(byField.sources.retainedCount, 0);
  assert.deepEqual(byField.sources.reasons, ["item-too-long"]);
  assert.equal(byField.sources.tooLongItemCount, 1);

  assert.equal(byField.tags.originalCount, 21);
  assert.equal(byField.tags.retainedCount, 0);
  assert.deepEqual(byField.tags.reasons, ["too-many-items"]);

  assert.equal(byField.categories.originalCount, 2);
  assert.equal(byField.categories.retainedCount, 0);
  assert.deepEqual(byField.categories.reasons, ["item-empty", "item-too-long"]);
  assert.equal(byField.categories.emptyItemCount, 1);
  assert.equal(byField.categories.tooLongItemCount, 1);

  assert.equal(JSON.stringify(listing), snapshot);
});

test("counts every supplied field as rejected when conversion fails", () => {
  const invalidName = freezeDeep(
    makeListing({
      name: "",
      description: "d".repeat(2500),
      sources: ["valid-source"],
      tags: ["valid-tag"],
    }),
  );
  const invalidUrl = freezeDeep(
    makeListing({
      listingUrl: `https://catalog.test/${"u".repeat(601)}`,
      repo: undefined,
      path: undefined,
      tags: ["valid-tag"],
    }),
  );

  const report = auditIndexEntryRepresentationLoss([invalidName, invalidUrl]);
  assert.equal(report.convertedListings, 0);
  assert.equal(report.rejectedListings, 2);
  assert.equal(report.counts.preserved, 0);
  assert.equal(report.counts.shortened, 0);
  assert.equal(report.counts.omitted, 0);
  assert.equal(report.counts.rejected, 7);

  const invalidNameFields = Object.fromEntries(
    report.entries[0].fields.map((field) => [field.field, field]),
  );
  assert.equal(invalidNameFields.name.status, "rejected");
  assert.equal(invalidNameFields.name.retainedCount, 0);
  assert.equal(invalidNameFields.description.status, "rejected");
  assert.equal(invalidNameFields.description.retainedCount, 0);
  assert.equal(invalidNameFields.description.originalCount, 2500);
  assert.equal(invalidNameFields.sources.status, "rejected");
  assert.equal(invalidNameFields.sources.retainedCount, 0);
  assert.equal(invalidNameFields.tags.status, "rejected");
  assert.equal(invalidNameFields.tags.retainedCount, 0);
  assert.equal(invalidNameFields.version.status, "absent");
  assert.equal(invalidNameFields.provider.status, "absent");
  assert.deepEqual(report.entries[0].rejectedLists, []);

  const invalidUrlFields = Object.fromEntries(
    report.entries[1].fields.map((field) => [field.field, field]),
  );
  assert.equal(invalidUrlFields.name.status, "rejected");
  assert.equal(invalidUrlFields.name.retainedCount, 0);
  assert.equal(invalidUrlFields.tags.status, "rejected");
  assert.equal(invalidUrlFields.tags.retainedCount, 0);
});

test("records empty sources as rejected while allowing empty tags and categories", () => {
  const emptyOptional = freezeDeep(
    makeListing({
      listingUrl: "https://catalog.test/empty-optional",
      repo: undefined,
      path: undefined,
      tags: [],
      categories: [],
    }),
  );
  const emptySources = freezeDeep(
    makeListing({
      listingUrl: "https://catalog.test/empty-sources",
      repo: undefined,
      path: undefined,
      sources: [],
    }),
  );

  const report = auditIndexEntryRepresentationLoss([
    emptyOptional,
    emptySources,
  ]);
  assert.equal(report.reviewedListings, 2);
  assert.equal(report.convertedListings, 1);
  assert.equal(report.rejectedListings, 1);

  const optionalByField = Object.fromEntries(
    report.entries[0].fields.map((f) => [f.field, f]),
  );
  assert.equal(optionalByField.tags.status, "preserved");
  assert.equal(optionalByField.tags.originalCount, 0);
  assert.equal(optionalByField.tags.retainedCount, 0);
  assert.equal(optionalByField.categories.status, "preserved");
  assert.equal(optionalByField.categories.originalCount, 0);
  assert.equal(optionalByField.categories.retainedCount, 0);

  assert.equal(report.rejectedLists.length, 1);
  assert.equal(report.rejectedLists[0].entryId, expectedId(emptySources));
  assert.equal(report.rejectedLists[0].field, "sources");
  assert.equal(report.rejectedLists[0].originalCount, 0);
  assert.equal(report.rejectedLists[0].retainedCount, 0);
  assert.deepEqual(report.rejectedLists[0].reasons, ["empty-list"]);
});

test("detects sparse arrays in list fields without mutating or truncating", () => {
  const sparseTags = [];
  sparseTags[0] = "present";
  sparseTags[2] = "after-hole";
  const listing = makeListing({ tags: sparseTags });

  assert.throws(() => entryFromListing(listing, { mayBeSaved: true }));

  const audit = auditListingRepresentation(listing);
  assert.equal(audit.converted, false);
  assert.equal(audit.rejectedLists.length, 1);
  assert.equal(audit.rejectedLists[0].field, "tags");
  assert.equal(audit.rejectedLists[0].originalCount, 3);
  assert.equal(audit.rejectedLists[0].sparseItemCount, 1);
  assert.deepEqual(audit.rejectedLists[0].reasons, ["sparse-array"]);
  assert.equal(Object.hasOwn(listing.tags, 1), false);
});
