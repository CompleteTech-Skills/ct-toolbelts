import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCategoryReviewUnusedLabels } from "../packages/core/src/category-review-unused-labels.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { auditListingRepresentation } from "../packages/core/src/index-entry-representation-loss.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { auditWorksheetIndistinguishableListings } from "../packages/core/src/worksheet-indistinguishable-listings.ts";

const prefix = "Synthetic listing description ".padEnd(2000, "x");

function listing(id, details = {}) {
  return {
    name: "Synthetic helper",
    listingUrl: `https://listings.synthetic.example.test/${id}`,
    sources: ["synthetic-source"],
    description: prefix,
    ...details,
  };
}

function byId(items) {
  return new Map(items.map((item) => [item.id, item]));
}

function answer(items, id, category) {
  const item = byId(items).get(id);
  assert.ok(item, `missing worksheet listing ${id}`);
  item.category = category;
}

test("audits evidence lost to blind category sheets and keeps identities through retest", () => {
  const tagA = listing("tag-a", {
    name: "Synthetic tagged helper",
    tags: ["file-conversion"],
  });
  const tagB = listing("tag-b", {
    name: "Synthetic tagged helper",
    tags: ["file-search"],
  });
  const categoryA = listing("category-a", {
    name: "Synthetic categorized helper",
    categories: ["security"],
  });
  const categoryB = listing("category-b", {
    name: "Synthetic categorized helper",
    categories: ["infrastructure"],
  });
  const descriptionA = listing("description-a", {
    name: "Synthetic described helper",
    description: `${prefix} alpha`,
  });
  const descriptionB = listing("description-b", {
    name: "Synthetic described helper",
    description: `${prefix} bravo`,
  });
  const listings = [
    tagA,
    tagB,
    categoryA,
    categoryB,
    descriptionA,
    descriptionB,
  ];

  for (const source of listings) {
    const audit = auditListingRepresentation(source);
    assert.equal(audit.converted, true);
    assert.deepEqual(audit.omittedFields, []);
  }
  for (const source of [tagA, tagB, categoryA, categoryB]) {
    assert.deepEqual(auditListingRepresentation(source).shortenedFields, []);
  }
  for (const source of [descriptionA, descriptionB]) {
    assert.deepEqual(
      auditListingRepresentation(source)
        .fields.filter(({ status }) => status === "shortened")
        .map(({ field, originalCount, retainedCount, limit }) => ({
          field,
          originalCount,
          retainedCount,
          limit,
        })),
      [
        {
          field: "description",
          originalCount: 2006,
          retainedCount: 2000,
          limit: 2000,
        },
      ],
    );
  }
  assert.equal(
    auditListingRepresentation(tagA).fields.find(
      ({ field }) => field === "tags",
    ).status,
    "preserved",
  );
  assert.equal(
    auditListingRepresentation(categoryA).fields.find(
      ({ field }) => field === "categories",
    ).status,
    "preserved",
  );

  const entries = listings.map((source) =>
    entryFromListing(source, { mayBeSaved: true }),
  );
  // A worked-out label is not a stated source category and is omitted from the blind sheet.
  const workedOut = entryFromListing(
    listing("inferred", { name: "Synthetic inferred helper" }),
    { mayBeSaved: true },
  );
  workedOut.category = { value: "security", origin: "worked-out" };
  entries.push(workedOut);

  const first = createCategoryReviewWorksheet(entries);
  const firstIds = byId(first.reviewers.reviewer1.items);
  assert.equal(firstIds.get(entries[0].id).name, "Synthetic tagged helper");
  assert.deepEqual(
    first.reviewers.reviewer1.items.map(
      ({ id, description, category, reason }) => ({
        id,
        description,
        category,
        reason,
      }),
    ),
    first.reviewers.reviewer1.items.map((item) => ({
      id: item.id,
      description: prefix,
      category: "",
      reason: "",
    })),
  );
  assert.ok(!Object.hasOwn(firstIds.get(workedOut.id), "sourceCategories"));
  assert.ok(!Object.hasOwn(firstIds.get(workedOut.id), "categoryOrigin"));

  const firstAudit = auditWorksheetIndistinguishableListings(first);
  assert.deepEqual(firstAudit.indistinguishableRows, [
    {
      name: "Synthetic categorized helper",
      description: prefix,
      ids: [entries[2].id, entries[3].id].sort(),
    },
    {
      name: "Synthetic described helper",
      description: prefix,
      ids: [entries[4].id, entries[5].id].sort(),
    },
    {
      name: "Synthetic tagged helper",
      description: prefix,
      ids: [entries[0].id, entries[1].id].sort(),
    },
  ]);

  const ids = Object.fromEntries(entries.map((entry) => [entry.id, entry.id]));
  answer(first.reviewers.reviewer1.items, ids[entries[0].id], "security");
  answer(first.reviewers.reviewer1.items, ids[entries[1].id], "other");
  answer(first.reviewers.reviewer1.items, ids[entries[2].id], "infrastructure");
  answer(first.reviewers.reviewer1.items, ids[entries[3].id], "security");
  answer(first.reviewers.reviewer1.items, ids[entries[4].id], "security");
  answer(first.reviewers.reviewer1.items, ids[entries[5].id], "other");
  answer(first.reviewers.reviewer2.items, ids[entries[0].id], "other");
  answer(first.reviewers.reviewer2.items, ids[entries[1].id], "security");
  answer(first.reviewers.reviewer2.items, ids[entries[2].id], "security");
  answer(first.reviewers.reviewer2.items, ids[entries[3].id], "other");
  answer(first.reviewers.reviewer2.items, ids[entries[4].id], "security");
  answer(first.reviewers.reviewer2.items, ids[entries[5].id], "security");

  first.reviewers.reviewer1.items.reverse();
  first.reviewers.reviewer2.items.reverse();
  const firstReport = analyzeCategoryReviewUnusedLabels(first);
  assert.deepEqual(firstReport.disagreements, [
    {
      id: entries[2].id,
      reviewer1Category: "infrastructure",
      reviewer2Category: "security",
    },
    {
      id: entries[3].id,
      reviewer1Category: "security",
      reviewer2Category: "other",
    },
    {
      id: entries[5].id,
      reviewer1Category: "other",
      reviewer2Category: "security",
    },
    {
      id: entries[0].id,
      reviewer1Category: "security",
      reviewer2Category: "other",
    },
    {
      id: entries[1].id,
      reviewer1Category: "other",
      reviewer2Category: "security",
    },
  ]);
  assert.deepEqual(
    auditWorksheetIndistinguishableListings(
      first,
    ).betweenReviewerDisagreements.map(
      ({ entryId, reviewer1Category, reviewer2Category }) => ({
        entryId,
        reviewer1Category,
        reviewer2Category,
      }),
    ),
    firstReport.disagreements.map(({ id, ...record }) => ({
      entryId: id,
      ...record,
    })),
  );

  const secondListings = [
    { ...descriptionA, description: `${prefix.slice(0, 1990)}alpha` },
    { ...descriptionB, description: `${prefix.slice(0, 1990)}bravo` },
  ];
  const secondEntries = secondListings.map((source) =>
    entryFromListing(source, { mayBeSaved: true }),
  );
  const second = createCategoryReviewWorksheet(secondEntries);
  const prefixAudits = secondListings.map(auditListingRepresentation);
  assert.ok(prefixAudits.every((audit) => audit.converted));
  assert.ok(
    prefixAudits.every(
      (audit) =>
        audit.fields.find(({ field }) => field === "description").status ===
        "preserved",
    ),
  );
  assert.deepEqual(
    auditWorksheetIndistinguishableListings(second).indistinguishableRows,
    [],
  );
  assert.notEqual(
    byId(second.reviewers.reviewer1.items).get(secondEntries[0].id).description,
    byId(second.reviewers.reviewer1.items).get(secondEntries[1].id).description,
  );
  assert.deepEqual(
    secondEntries.map(({ id }) => id),
    [entries[4].id, entries[5].id],
  );
  answer(second.reviewers.reviewer1.items, entries[4].id, "security");
  answer(second.reviewers.reviewer1.items, entries[5].id, "other");
  answer(second.reviewers.reviewer2.items, entries[4].id, "security");
  answer(second.reviewers.reviewer2.items, entries[5].id, "security");
  second.reviewers.reviewer1.items.reverse();
  second.reviewers.reviewer2.items.reverse();
  assert.deepEqual(analyzeCategoryReviewUnusedLabels(second).disagreements, [
    {
      id: entries[5].id,
      reviewer1Category: "other",
      reviewer2Category: "security",
    },
  ]);
});
