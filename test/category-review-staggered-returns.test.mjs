import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reconcileStaggeredCategoryReturns } from "../packages/core/src/category-review-staggered-returns.ts";

function makeEntry(id, name, description, extra = {}) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function answer(worksheet, id, category, reason) {
  const item = worksheet.items.find((row) => row.id === id);
  assert.ok(item, `expected item ${id} in worksheet`);
  item.category = category;
  item.reason = reason;
  return item;
}

test("reconciles staggered returns when one reviewer misses a new row without disclosing the other's work", () => {
  const rev1Listings = [
    makeEntry("skill:a", "PDF extractor", "Convert a PDF file to plain text"),
    makeEntry("skill:b", "Test runner", "Run unit tests for a package"),
  ];
  const rev2Listings = [
    ...rev1Listings,
    makeEntry("skill:c", "Link checker", "Check links in a documentation site"),
  ];

  const r1 = createCategoryReviewWorksheet(rev1Listings).reviewers.reviewer1;
  const r2 = createCategoryReviewWorksheet(rev2Listings).reviewers.reviewer2;

  answer(r1, "skill:a", "documents-and-files", "Transforms PDF files");
  answer(r1, "skill:b", "testing-and-quality", "Runs test checks");

  answer(r2, "skill:a", "documents-and-files", "Reads PDF documents");
  answer(r2, "skill:b", "software-development", "Part of dev workflow");
  answer(r2, "skill:c", "testing-and-quality", "Checks doc quality");

  const result = reconcileStaggeredCategoryReturns(rev2Listings, r1, r2);

  assert.deepEqual(result.retiredIdentifiers, []);
  assert.deepEqual(result.agreement, {
    totalListings: 3,
    compared: 2,
    agreed: 1,
    disagreed: 1,
    pending: 1,
    agreementRate: 0.5,
  });

  assert.deepEqual(result.disagreements, [
    {
      id: "skill:b",
      name: "Test runner",
      description: "Run unit tests for a package",
      reviewer1: {
        category: "testing-and-quality",
        reason: "Runs test checks",
      },
      reviewer2: {
        category: "software-development",
        reason: "Part of dev workflow",
      },
    },
  ]);

  assert.deepEqual(result.revisit.reviewer1.items, [
    {
      id: "skill:c",
      name: "Link checker",
      description: "Check links in a documentation site",
      category: "",
      reason: "",
      revisitReason: "missing",
    },
  ]);
  assert.deepEqual(result.revisit.reviewer2.items, []);

  // Reviewer 2's valid work on skill:c is preserved in reviewer 2's worksheet.
  const r2ItemC = result.worksheets.reviewers.reviewer2.items.find(
    (item) => item.id === "skill:c",
  );
  assert.deepEqual(r2ItemC, {
    id: "skill:c",
    name: "Link checker",
    description: "Check links in a documentation site",
    category: "testing-and-quality",
    reason: "Checks doc quality",
  });

  // Reviewer 1's worksheet has skill:c blank and does not disclose reviewer 2's answer.
  const r1ItemC = result.worksheets.reviewers.reviewer1.items.find(
    (item) => item.id === "skill:c",
  );
  assert.deepEqual(r1ItemC, {
    id: "skill:c",
    name: "Link checker",
    description: "Check links in a documentation site",
    category: "",
    reason: "",
  });

  // Revisit list for reviewer 1 carries no fields revealing reviewer 2's answer.
  assert.deepEqual(Object.keys(result.revisit.reviewer1.items[0]).sort(), [
    "category",
    "description",
    "id",
    "name",
    "reason",
    "revisitReason",
  ]);
});

test("marks edits between returns as changed only for the stale reviewer", () => {
  const rev1Listings = [
    makeEntry("skill:name", "Old Name", "Stable description"),
    makeEntry("skill:desc", "Stable Name", "Old description"),
    makeEntry("skill:added", "No Desc Yet"),
    makeEntry("skill:removed", "Had Desc", "Will be removed"),
    makeEntry("skill:same", "Unchanged", "Same description"),
  ];
  const rev2Listings = [
    makeEntry("skill:name", "New Name", "Stable description", {
      version: "2.0.0",
      category: { value: "security", origin: "stated" },
      sourceCategories: ["security"],
    }),
    makeEntry("skill:desc", "Stable Name", "New description"),
    makeEntry("skill:added", "No Desc Yet", "Now has a description"),
    makeEntry("skill:removed", "Had Desc"),
    makeEntry("skill:same", "Unchanged", "Same description"),
  ];

  const r1 = createCategoryReviewWorksheet(rev1Listings).reviewers.reviewer1;
  const r2 = createCategoryReviewWorksheet(rev2Listings).reviewers.reviewer2;

  answer(r1, "skill:name", "security", "r1 old name");
  answer(r1, "skill:desc", "infrastructure", "r1 old desc");
  answer(r1, "skill:added", "other", "r1 no desc");
  answer(r1, "skill:removed", "communication", "r1 had desc");
  answer(r1, "skill:same", "data-and-analysis", "r1 same");

  answer(r2, "skill:name", "security", "r2 new name");
  answer(r2, "skill:desc", "documents-and-files", "r2 new desc");
  answer(r2, "skill:added", "writing-and-content", "r2 now desc");
  answer(r2, "skill:removed", "communication", "r2 removed desc");
  answer(r2, "skill:same", "data-and-analysis", "r2 same");

  const result = reconcileStaggeredCategoryReturns(rev2Listings, r1, r2);

  assert.deepEqual(result.agreement, {
    totalListings: 5,
    compared: 1,
    agreed: 1,
    disagreed: 0,
    pending: 4,
    agreementRate: 1,
  });
  assert.deepEqual(result.disagreements, []);

  assert.deepEqual(
    result.revisit.reviewer1.items.map((item) => ({
      id: item.id,
      revisitReason: item.revisitReason,
      hasDescription: Object.hasOwn(item, "description"),
    })),
    [
      { id: "skill:added", revisitReason: "changed", hasDescription: true },
      { id: "skill:desc", revisitReason: "changed", hasDescription: true },
      { id: "skill:name", revisitReason: "changed", hasDescription: true },
      { id: "skill:removed", revisitReason: "changed", hasDescription: false },
    ],
  );
  assert.deepEqual(result.revisit.reviewer2.items, []);

  // No non-visible listing metadata leaks into revisit or worksheet rows.
  const revisitName = result.revisit.reviewer1.items.find(
    (item) => item.id === "skill:name",
  );
  assert.equal(Object.hasOwn(revisitName, "version"), false);
  assert.equal(Object.hasOwn(revisitName, "sourceCategories"), false);
  assert.equal(Object.hasOwn(revisitName, "sources"), false);

  // Reviewer 2's valid work on all 5 current rows is preserved.
  assert.equal(
    result.worksheets.reviewers.reviewer2.items.every(
      (item) => item.category !== "",
    ),
    true,
  );
  // Reviewer 1 only keeps skill:same.
  assert.deepEqual(
    result.worksheets.reviewers.reviewer1.items
      .filter((item) => item.category !== "")
      .map((item) => item.id),
    ["skill:same"],
  );
});

test("excludes retired listings from active worksheets, counts, and disagreements", () => {
  const rev1Listings = [
    makeEntry("skill:keep", "Keep", "Still active"),
    makeEntry("skill:retired-r1", "Old R1", "Dropped before current"),
    makeEntry("skill:retired-both", "Old Both", "Dropped for both"),
  ];
  const rev2Listings = [
    makeEntry("skill:keep", "Keep", "Still active"),
    makeEntry("skill:retired-r2", "Old R2", "Dropped after r2"),
    makeEntry("skill:retired-both", "Old Both", "Dropped for both"),
  ];
  const currentListings = [makeEntry("skill:keep", "Keep", "Still active")];

  const r1 = createCategoryReviewWorksheet(rev1Listings).reviewers.reviewer1;
  const r2 = createCategoryReviewWorksheet(rev2Listings).reviewers.reviewer2;

  answer(r1, "skill:keep", "security", "r1 keep");
  answer(r1, "skill:retired-r1", "other", "r1 retired");
  answer(r1, "skill:retired-both", "communication", "r1 both");

  answer(r2, "skill:keep", "security", "r2 keep");
  answer(r2, "skill:retired-r2", "infrastructure", "r2 retired");
  answer(r2, "skill:retired-both", "design-and-media", "r2 both");

  const result = reconcileStaggeredCategoryReturns(currentListings, r1, r2);

  assert.deepEqual(result.retiredIdentifiers, [
    "skill:retired-both",
    "skill:retired-r1",
    "skill:retired-r2",
  ]);
  assert.deepEqual(result.agreement, {
    totalListings: 1,
    compared: 1,
    agreed: 1,
    disagreed: 0,
    pending: 0,
    agreementRate: 1,
  });
  assert.deepEqual(result.disagreements, []);
  assert.deepEqual(result.revisit.reviewer1.items, []);
  assert.deepEqual(result.revisit.reviewer2.items, []);
  assert.deepEqual(
    result.worksheets.reviewers.reviewer1.items.map((item) => item.id),
    ["skill:keep"],
  );
  assert.deepEqual(
    result.worksheets.reviewers.reviewer2.items.map((item) => item.id),
    ["skill:keep"],
  );
});

test("reconciles reordered answers identically and sorts output deterministically", () => {
  const listings = [
    makeEntry("skill:z", "Zeta", "Last item"),
    makeEntry("skill:a", "Alpha", "First item"),
    makeEntry("skill:m", "Middle", "Middle item"),
  ];
  const r1 = createCategoryReviewWorksheet(listings).reviewers.reviewer1;
  const r2 = createCategoryReviewWorksheet(listings).reviewers.reviewer2;

  answer(r1, "skill:a", "software-development", "r1 a");
  answer(r1, "skill:m", "security", "r1 m");
  answer(r1, "skill:z", "other", "r1 z");

  answer(r2, "skill:a", "software-development", "r2 a");
  answer(r2, "skill:m", "testing-and-quality", "r2 m");
  answer(r2, "skill:z", "other", "r2 z");

  const ordered = reconcileStaggeredCategoryReturns(listings, r1, r2);

  const shuffledListings = [listings[1], listings[2], listings[0]];
  const shuffledR1 = {
    ...r1,
    items: [r1.items[2], r1.items[0], r1.items[1]],
  };
  const shuffledR2 = {
    ...r2,
    items: [r2.items[1], r2.items[2], r2.items[0]],
  };

  const reordered = reconcileStaggeredCategoryReturns(
    shuffledListings,
    shuffledR1,
    shuffledR2,
  );

  assert.deepEqual(reordered, ordered);
  assert.deepEqual(
    reordered.worksheets.reviewers.reviewer1.items.map((item) => item.id),
    ["skill:a", "skill:m", "skill:z"],
  );
  assert.deepEqual(
    reordered.disagreements.map((item) => item.id),
    ["skill:m"],
  );
});

test("tracks unanswered current rows in revisit without counting them as compared", () => {
  const listings = [
    makeEntry("skill:a", "Alpha", "First"),
    makeEntry("skill:b", "Beta", "Second"),
  ];
  const r1 = createCategoryReviewWorksheet(listings).reviewers.reviewer1;
  const r2 = createCategoryReviewWorksheet(listings).reviewers.reviewer2;

  answer(r1, "skill:a", "security", "clear fit");
  answer(r1, "skill:b", "", "need to double-check");

  answer(r2, "skill:a", "", "");
  answer(r2, "skill:b", "infrastructure", "runs servers");

  const result = reconcileStaggeredCategoryReturns(listings, r1, r2);

  assert.deepEqual(result.agreement, {
    totalListings: 2,
    compared: 0,
    agreed: 0,
    disagreed: 0,
    pending: 2,
    agreementRate: null,
  });
  assert.deepEqual(result.disagreements, []);
  assert.deepEqual(result.revisit.reviewer1.items, [
    {
      id: "skill:b",
      name: "Beta",
      description: "Second",
      category: "",
      reason: "",
      revisitReason: "unanswered",
    },
  ]);
  assert.deepEqual(result.revisit.reviewer2.items, [
    {
      id: "skill:a",
      name: "Alpha",
      description: "First",
      category: "",
      reason: "",
      revisitReason: "unanswered",
    },
  ]);
  // Reviewer 1's draft note on the current unanswered row is preserved in their own worksheet.
  assert.equal(
    result.worksheets.reviewers.reviewer1.items[1].reason,
    "need to double-check",
  );
});

test("reviewer 1 revisit list and worksheet are invariant to reviewer 2 answers", () => {
  const listings = [
    makeEntry("skill:a", "Alpha", "First"),
    makeEntry("skill:b", "Beta", "Second"),
  ];
  const r1 = createCategoryReviewWorksheet(listings).reviewers.reviewer1;
  answer(r1, "skill:a", "security", "r1 choice");

  const r2Empty = createCategoryReviewWorksheet(listings).reviewers.reviewer2;
  const r2Filled = createCategoryReviewWorksheet(listings).reviewers.reviewer2;
  answer(r2Filled, "skill:a", "other", "completely different r2 choice");
  answer(r2Filled, "skill:b", "business-and-finance", "r2 choice for b");

  const resEmpty = reconcileStaggeredCategoryReturns(listings, r1, r2Empty);
  const resFilled = reconcileStaggeredCategoryReturns(listings, r1, r2Filled);

  assert.deepEqual(resFilled.revisit.reviewer1, resEmpty.revisit.reviewer1);
  assert.deepEqual(
    resFilled.worksheets.reviewers.reviewer1,
    resEmpty.worksheets.reviewers.reviewer1,
  );
});

test("rejects duplicate responses in either reviewer worksheet without mutating inputs", () => {
  const listings = [
    makeEntry("skill:a", "Alpha", "First"),
    makeEntry("skill:b", "Beta", "Second"),
  ];
  const r1 = createCategoryReviewWorksheet(listings).reviewers.reviewer1;
  const r2 = createCategoryReviewWorksheet(listings).reviewers.reviewer2;

  r1.items.push({ ...r1.items[0], category: "other", reason: "dup" });
  const r1Snapshot = structuredClone(r1);
  const r2Snapshot = structuredClone(r2);

  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, r1, r2),
    /duplicate.*skill:a/i,
  );
  assert.deepEqual(r1, r1Snapshot);
  assert.deepEqual(r2, r2Snapshot);

  const cleanR1 = createCategoryReviewWorksheet(listings).reviewers.reviewer1;
  r2.items.push({ ...r2.items[1], category: "security", reason: "dup" });
  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, cleanR1, r2),
    /duplicate.*skill:b/i,
  );
});

test("rejects invalid reviewer labels, categories, unknown fields, and malformed entries", () => {
  const listings = [makeEntry("skill:a", "Alpha", "First")];
  const pair = createCategoryReviewWorksheet(listings);
  const r1 = pair.reviewers.reviewer1;
  const r2 = pair.reviewers.reviewer2;

  // Swapped reviewer labels.
  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, r2, r1),
    /reviewer-1/i,
  );

  // Modified categories list.
  const badCats = structuredClone(r1);
  badCats.categories.pop();
  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, badCats, r2),
    /categories/i,
  );

  // Unknown item field.
  const extraField = structuredClone(r1);
  extraField.items[0].note = "unexpected";
  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, extraField, r2),
    /unknown/i,
  );

  // Invalid category value.
  const badCategory = structuredClone(r2);
  badCategory.items[0].category = "invented-category";
  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, r1, badCategory),
    /category/i,
  );

  // Sparse array hole.
  const sparse = structuredClone(r1);
  delete sparse.items[0];
  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, sparse, r2),
    /missing/i,
  );

  // Non-object worksheet.
  assert.throws(
    () => reconcileStaggeredCategoryReturns(listings, null, r2),
    /object/i,
  );

  // Returned worksheets are cloned, not shared references.
  const ok = reconcileStaggeredCategoryReturns(listings, r1, r2);
  ok.worksheets.reviewers.reviewer1.items[0].category = "other";
  assert.equal(r1.items[0].category, "");
});
