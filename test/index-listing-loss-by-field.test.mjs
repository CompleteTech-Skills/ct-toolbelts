import assert from "node:assert/strict";
import test from "node:test";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { auditIndexEntryRepresentationLoss } from "../packages/core/src/index-entry-representation-loss.ts";

function listing(overrides = {}) {
  return {
    name: "Synthetic field loss fixture",
    listingUrl: "https://catalog.test/field-loss",
    sources: ["hand-labelled-fixture"],
    ...overrides,
  };
}

function convertAndAudit(input) {
  const entry = entryFromListing(input, { mayBeSaved: true });
  assert.deepEqual(checkIndexEntry(entry), entry);
  const report = auditIndexEntryRepresentationLoss([input]);
  assert.equal(report.basis, "supplied-listings-only");
  assert.equal(report.reviewedListings, 1);
  assert.equal(report.convertedListings, 1);
  assert.equal(report.rejectedListings, 0);
  assert.equal(report.entries[0].converted, true);
  return { entry, report };
}

function fieldAudit(report, field) {
  return report.entries[0].fields.find((item) => item.field === field);
}

test("paired labels retain their original source-field positions", () => {
  const overlap = listing({
    tags: ["shared", "repeat", "repeat"],
    categories: ["shared", "repeat", "repeat"],
  });
  const oneField = listing({
    tags: ["shared", "repeat", "repeat", "shared", "repeat", "repeat"],
  });
  const overlapping = convertAndAudit(overlap);
  const singleSource = convertAndAudit(oneField);

  assert.deepEqual(overlapping.entry.sourceTags, [
    "shared",
    "repeat",
    "repeat",
  ]);
  assert.deepEqual(overlapping.entry.sourceCategories, [
    "shared",
    "repeat",
    "repeat",
  ]);
  assert.equal(overlapping.entry.category, undefined);
  assert.deepEqual(singleSource.entry.sourceTags, [
    "shared",
    "repeat",
    "repeat",
    "shared",
    "repeat",
    "repeat",
  ]);
  assert.equal(singleSource.entry.sourceCategories, undefined);
  assert.equal(singleSource.entry.category, undefined);

  for (const [result, tagsCount, categoriesCount] of [
    [overlapping, 3, 3],
    [singleSource, 6, null],
  ]) {
    assert.equal(fieldAudit(result.report, "tags").status, "preserved");
    assert.equal(fieldAudit(result.report, "tags").originalCount, tagsCount);
    assert.equal(fieldAudit(result.report, "tags").retainedCount, tagsCount);
    if (categoriesCount === null) {
      assert.equal(fieldAudit(result.report, "categories").status, "absent");
    } else {
      assert.equal(fieldAudit(result.report, "categories").status, "preserved");
      assert.equal(
        fieldAudit(result.report, "categories").originalCount,
        categoriesCount,
      );
      assert.equal(
        fieldAudit(result.report, "categories").retainedCount,
        categoriesCount,
      );
    }
  }
});

test("a shared supported category remains metadata and separately selects the fixed category", () => {
  const overlap = listing({
    tags: ["security", "security"],
    categories: ["security"],
  });
  const oneField = listing({ tags: ["security", "security", "security"] });
  const overlapping = convertAndAudit(overlap);
  const singleSource = convertAndAudit(oneField);

  assert.deepEqual(overlapping.entry.sourceTags, ["security", "security"]);
  assert.deepEqual(overlapping.entry.sourceCategories, ["security"]);
  assert.deepEqual(overlapping.entry.category, {
    value: "security",
    origin: "stated",
  });
  assert.deepEqual(singleSource.entry.sourceTags, [
    "security",
    "security",
    "security",
  ]);
  assert.equal(singleSource.entry.sourceCategories, undefined);
  assert.equal(singleSource.entry.category, undefined);
  assert.equal(fieldAudit(overlapping.report, "categories").retainedCount, 1);
  assert.equal(fieldAudit(singleSource.report, "categories").status, "absent");
});

test("description clipping is counted while paired label spellings retain their positions", () => {
  const description = `${"d".repeat(2000)}tail`;
  const overlap = listing({
    description,
    tags: ["shared", "tag-only"],
    categories: ["shared", "category-only"],
  });
  const oneField = listing({
    description,
    tags: ["shared", "tag-only", "shared", "category-only"],
  });
  const overlapping = convertAndAudit(overlap);
  const singleSource = convertAndAudit(oneField);

  for (const result of [overlapping, singleSource]) {
    assert.equal(result.entry.description, "d".repeat(2000));
    assert.deepEqual(result.report.shortenedFields, [
      {
        entryId: result.entry.id,
        listingIndex: 0,
        field: "description",
        originalCount: 2004,
        retainedCount: 2000,
        droppedCount: 4,
        limit: 2000,
        surrogateBoundaryAdjusted: false,
      },
    ]);
  }
  assert.deepEqual(overlapping.entry.sourceTags, ["shared", "tag-only"]);
  assert.deepEqual(overlapping.entry.sourceCategories, [
    "shared",
    "category-only",
  ]);
  assert.deepEqual(singleSource.entry.sourceTags, [
    "shared",
    "tag-only",
    "shared",
    "category-only",
  ]);
  assert.equal(singleSource.entry.sourceCategories, undefined);
});

test("positions beyond the list limit reject the whole source field in both paired fixtures", () => {
  const labels = Array.from({ length: 21 }, (_, index) => `label-${index}`);
  const overlap = listing({ tags: ["shared"], categories: labels });
  const oneField = listing({ tags: ["shared", ...labels] });

  for (const [input, rejectedField] of [
    [overlap, "categories"],
    [oneField, "tags"],
  ]) {
    assert.throws(
      () => entryFromListing(input, { mayBeSaved: true }),
      /at most 20/,
    );
    const report = auditIndexEntryRepresentationLoss([input]);
    assert.equal(report.convertedListings, 0);
    assert.equal(report.rejectedListings, 1);
    assert.equal(report.entries[0].converted, false);
    assert.equal(report.rejectedLists.length, 1);
    assert.deepEqual(report.rejectedLists[0], {
      entryId: report.entries[0].entryId,
      field: rejectedField,
      originalCount: rejectedField === "tags" ? 22 : 21,
      retainedCount: 0,
      maxCount: 20,
      maxItemLength: 120,
      reasons: ["too-many-items"],
      emptyItemCount: 0,
      tooLongItemCount: 0,
      invalidItemCount: 0,
      sparseItemCount: 0,
      listingIndex: 0,
    });
    assert.equal(fieldAudit(report, rejectedField).status, "rejected");
    assert.equal(fieldAudit(report, rejectedField).retainedCount, 0);
  }
});

test("overlong label text rejects its whole field rather than clipping an item", () => {
  const overlap = listing({
    tags: ["shared", "x".repeat(121)],
    categories: ["shared"],
  });
  const oneField = listing({
    tags: ["shared", "shared"],
    categories: ["x".repeat(121)],
  });

  for (const input of [overlap, oneField]) {
    assert.throws(
      () => entryFromListing(input, { mayBeSaved: true }),
      /at most 120/,
    );
    const report = auditIndexEntryRepresentationLoss([input]);
    assert.equal(report.convertedListings, 0);
    assert.equal(report.rejectedListings, 1);
    assert.equal(report.rejectedLists.length, 1);
    assert.deepEqual(report.rejectedLists[0].reasons, ["item-too-long"]);
    assert.equal(report.rejectedLists[0].retainedCount, 0);
  }
});
