import assert from "node:assert/strict";
import test from "node:test";
import {
  auditIndexEntryRepresentationLoss,
  auditListingRepresentation,
} from "../packages/core/src/index-entry-representation-loss.ts";

function listing(listingUrl, overrides = {}) {
  return {
    name: "Shared skill",
    listingUrl,
    repo: "example-org/shared-repo",
    path: "skills/shared",
    sources: ["source-one"],
    ...overrides,
  };
}

function findingView(entry) {
  return {
    entryId: entry.entryId,
    converted: entry.converted,
    fields: entry.fields.map(
      ({ field, status, originalCount, retainedCount }) => ({
        field,
        status,
        originalCount,
        retainedCount,
      }),
    ),
    rejectedLists: entry.rejectedLists.map(({ field, reasons }) => ({
      field,
      reasons,
    })),
  };
}

test("aggregate findings identify the input listing through identity collisions and reordering", () => {
  const first = listing("https://catalog.test/first", {
    description: "a".repeat(2001),
  });
  const second = listing("https://catalog.test/second", {
    description: "b".repeat(2200),
  });
  const rejected = listing("https://catalog.test/rejected", {
    tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`),
  });
  const omitted = listing("https://catalog.test/omitted", { version: "   " });
  const inputs = [first, second, first, rejected, omitted];

  const report = auditIndexEntryRepresentationLoss(inputs);

  assert.equal(new Set(report.entries.map((entry) => entry.entryId)).size, 1);
  assert.deepEqual(
    report.entries.map((entry) => entry.listingIndex),
    [0, 1, 2, 3, 4],
  );
  assert.deepEqual(
    report.shortenedFields.map(({ listingIndex, field, originalCount }) => ({
      listingIndex,
      field,
      originalCount,
    })),
    [
      { listingIndex: 0, field: "description", originalCount: 2001 },
      { listingIndex: 1, field: "description", originalCount: 2200 },
      { listingIndex: 2, field: "description", originalCount: 2001 },
    ],
  );
  assert.deepEqual(
    report.rejectedLists.map(({ listingIndex, field, reasons }) => ({
      listingIndex,
      field,
      reasons,
    })),
    [{ listingIndex: 3, field: "tags", reasons: ["too-many-items"] }],
  );
  assert.equal(report.omittedFields.length, 1);
  assert.equal(report.omittedFields[0].listingIndex, 4);
  assert.equal(report.omittedFields[0].field, "version");
  assert.equal(report.convertedListings, 4);
  assert.equal(report.rejectedListings, 1);
  assert.equal(report.counts.shortened, 3);
  assert.equal(report.counts.omitted, 1);
  assert.equal(report.counts.rejected, 3);

  for (const [listingIndex, input] of inputs.entries()) {
    assert.deepEqual(
      findingView(report.entries[listingIndex]),
      findingView(auditListingRepresentation(input)),
    );
    assert.ok(
      report.entries[listingIndex].fields.every(
        (field) => field.listingIndex === listingIndex,
      ),
    );
  }

  const reordered = [rejected, omitted, first, second, first];
  const reorderedReport = auditIndexEntryRepresentationLoss(reordered);
  assert.deepEqual(
    reorderedReport.shortenedFields.map(({ listingIndex, originalCount }) => ({
      listingIndex,
      originalCount,
    })),
    [
      { listingIndex: 2, originalCount: 2001 },
      { listingIndex: 3, originalCount: 2200 },
      { listingIndex: 4, originalCount: 2001 },
    ],
  );
  assert.equal(reorderedReport.rejectedLists[0].listingIndex, 0);
  assert.equal(reorderedReport.omittedFields[0].listingIndex, 1);
  assert.deepEqual(reorderedReport.counts, report.counts);
  assert.equal(reorderedReport.convertedListings, report.convertedListings);
  assert.equal(reorderedReport.rejectedListings, report.rejectedListings);

  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes(first.description));
  assert.ok(!serialized.includes(second.description));
});
