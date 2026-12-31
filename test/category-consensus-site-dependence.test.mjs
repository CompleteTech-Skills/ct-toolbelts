import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { analyzeCategoryConsensusSiteDependence } from "../packages/core/src/category-consensus-site-dependence.ts";

function entry(id, sources) {
  return {
    id,
    name: id,
    kind: { value: "skill", origin: "stated" },
    sources: { value: sources, origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function set(worksheet, id, category) {
  const item = worksheet.items.find((row) => row.id === id);
  assert.ok(item, `missing ${id}`);
  item.category = category;
}

test("joins shuffled submissions by identity and retains shared agreed examples across site exclusions", () => {
  const entries = [
    entry("shared", ["site-a", "site-b"]),
    entry("solo", ["site-a"]),
    entry("split", ["site-b"]),
    entry("infra", ["site-c"]),
    entry("pending", ["site-c"]),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  set(reviewer1, "shared", "security");
  set(reviewer2, "shared", "security");
  set(reviewer1, "solo", "security");
  set(reviewer2, "solo", "security");
  set(reviewer1, "split", "other");
  set(reviewer2, "split", "writing-and-content");
  set(reviewer1, "infra", "infrastructure");
  set(reviewer2, "infra", "infrastructure");
  set(reviewer1, "pending", "infrastructure");
  reviewer1.items.reverse();
  reviewer2.items.reverse();

  const report = analyzeCategoryConsensusSiteDependence(worksheets, entries);
  const security = report.byCategory.find((row) => row.category === "security");
  assert.deepEqual(security.agreedListingIds, ["shared", "solo"]);
  assert.deepEqual(security.singleReviewerListingIds, []);
  assert.deepEqual(security.awaitingSecondLabelListingIds, []);
  assert.deepEqual(
    report.bySite.map(({ site, categoriesLost }) => ({ site, categoriesLost })),
    [
      { site: "site-a", categoriesLost: [] },
      { site: "site-b", categoriesLost: [] },
      { site: "site-c", categoriesLost: ["infrastructure"] },
    ],
  );
  assert.equal(report.agreement.agreedListingCount, 3);
  assert.equal(report.agreement.pairedListingCount, 4);
});

test("separates a one-sided label from an empty category and a waiting second label", () => {
  const entries = [
    entry("partial", ["site-a"]),
    entry("blank", ["site-b"]),
    entry("dispute", ["site-c"]),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  set(worksheets.reviewers.reviewer1, "partial", "design-and-media");
  set(worksheets.reviewers.reviewer1, "dispute", "security");
  set(worksheets.reviewers.reviewer2, "dispute", "other");
  const report = analyzeCategoryConsensusSiteDependence(worksheets, entries);
  const security = report.byCategory.find(
    ({ category }) => category === "security",
  );
  assert.equal(security.agreedCount, 0);
  assert.deepEqual(security.singleReviewerListingIds, ["dispute"]);
  assert.deepEqual(security.awaitingSecondLabelListingIds, []);
  const design = report.byCategory.find(
    ({ category }) => category === "design-and-media",
  );
  assert.deepEqual(design.singleReviewerListingIds, ["partial"]);
  assert.deepEqual(design.awaitingSecondLabelListingIds, ["partial"]);
  assert.equal(
    report.byCategory.find(({ category }) => category === "communication")
      .status,
    "no-examples",
  );
  assert.equal(
    report.byCategory.find(({ category }) => category === "security").status,
    "disagreements-only",
  );
});

test("marks categories with both disputed and awaiting listings as mixed", () => {
  const entries = [entry("pending", ["site-a"]), entry("dispute", ["site-b"])];
  const worksheets = createCategoryReviewWorksheet(entries);
  set(worksheets.reviewers.reviewer1, "pending", "security");
  set(worksheets.reviewers.reviewer1, "dispute", "security");
  set(worksheets.reviewers.reviewer2, "dispute", "other");

  const report = analyzeCategoryConsensusSiteDependence(worksheets, entries);
  const security = report.byCategory.find(
    ({ category }) => category === "security",
  );
  assert.equal(security.singleReviewerCount, 2);
  assert.equal(security.awaitingSecondLabelCount, 1);
  assert.deepEqual(security.singleReviewerListingIds, ["dispute", "pending"]);
  assert.deepEqual(security.awaitingSecondLabelListingIds, ["pending"]);
  assert.equal(security.status, "mixed");
});

test("rejects duplicate submissions and reconciles all-other agreement", () => {
  const entries = [entry("one", ["site-a"]), entry("two", ["site-b"])];
  const worksheets = createCategoryReviewWorksheet(entries);
  for (const worksheet of Object.values(worksheets.reviewers)) {
    set(worksheet, "one", "other");
    set(worksheet, "two", "other");
  }
  const report = analyzeCategoryConsensusSiteDependence(worksheets, entries);
  assert.equal(report.agreement.agreedListingCount, 2);
  assert.equal(
    report.byCategory.find(({ category }) => category === "other").agreedCount,
    2,
  );
  assert.equal(
    report.byCategory.find(({ category }) => category === "other").status,
    "available",
  );
  assert.ok(
    report.byCategory
      .filter(({ category }) => category !== "other")
      .every(({ status }) => status === "no-examples"),
  );

  worksheets.reviewers.reviewer1.items.push({
    ...worksheets.reviewers.reviewer1.items[0],
  });
  assert.throws(
    () => analyzeCategoryConsensusSiteDependence(worksheets, entries),
    /duplicate IDs/,
  );
  assert.deepEqual(worksheets.categories, [...CATEGORIES]);
});
