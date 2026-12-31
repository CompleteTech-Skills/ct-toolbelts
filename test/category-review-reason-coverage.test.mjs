import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategoryReviewReasonCoverage } from "../packages/core/src/category-review-reason-coverage.ts";

function worksheets(ids) {
  const pair = createCategoryReviewWorksheet(
    ids.map((id) => ({
      id,
      name: "same-name",
      description: "Fictional test listing.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    })),
  );
  return pair;
}

function answer(sheet, id, category, reason = "") {
  const item = sheet.items.find((row) => row.id === id);
  assert.ok(item);
  item.category = category;
  item.reason = reason;
}

test("joins reordered worksheets by id and keeps homonymous reviewer answers distinct", () => {
  const pair = worksheets(["item:a", "item:b", "item:c"]);
  const { reviewer1, reviewer2 } = pair.reviewers;
  answer(reviewer1, "item:a", "security", "Checks secrets.");
  answer(reviewer2, "item:a", "other", "General utility.");
  answer(reviewer1, "item:b", "other", " ");
  answer(reviewer2, "item:b", "security", " ");
  answer(reviewer1, "item:c", "testing-and-quality");
  answer(reviewer2, "item:c", "testing-and-quality", "Runs checks.");
  reviewer1.items.reverse();
  reviewer2.items = [
    reviewer2.items[1],
    reviewer2.items[2],
    reviewer2.items[0],
  ];

  const report = reportCategoryReviewReasonCoverage(pair);
  assert.deepEqual(report.agreement, {
    pairedCount: 3,
    agreedCount: 1,
    disputedCount: 2,
    incompleteCount: 0,
    partiallyAssignedCount: 0,
    unassignedCount: 0,
    agreementRate: 1 / 3,
  });
  assert.deepEqual(
    report.disagreements.map((entry) => ({
      id: entry.id,
      reasonCount: entry.reasonCount,
    })),
    [
      { id: "item:a", reasonCount: 2 },
      { id: "item:b", reasonCount: 0 },
    ],
  );
  assert.equal(report.disagreements[0].reviewer1.name, "same-name");
  assert.equal(report.disagreements[0].reviewer2.name, "same-name");
  assert.equal(report.disagreements[0].reviewer1.category, "security");
  assert.equal(report.disagreements[0].reviewer2.category, "other");
  assert.equal(report.reasonCoverage.withTwoReasons, 1);
  assert.equal(report.reasonCoverage.withNoReasons, 1);
});

test("keeps incomplete assignments separate from other and leaves agreement unchanged when a reason is added", () => {
  const pair = worksheets(["item:conflict", "item:partial", "item:blank"]);
  const { reviewer1, reviewer2 } = pair.reviewers;
  answer(reviewer1, "item:conflict", "other");
  answer(reviewer2, "item:conflict", "security");
  answer(reviewer1, "item:partial", "documents-and-files", "Has files.");
  answer(reviewer2, "item:blank", "");
  const before = reportCategoryReviewReasonCoverage(pair);
  assert.deepEqual(before.agreement, {
    pairedCount: 1,
    agreedCount: 0,
    disputedCount: 1,
    incompleteCount: 2,
    partiallyAssignedCount: 1,
    unassignedCount: 1,
    agreementRate: 0,
  });

  answer(reviewer1, "item:conflict", "other", "Does not fit the fixed list.");
  const after = reportCategoryReviewReasonCoverage(pair);
  assert.deepEqual(after.agreement, before.agreement);
  assert.equal(after.reasonCoverage.withOneReason, 1);
  assert.equal(after.disagreements[0].reasonCount, 1);
});

test("reports missing and repeated identities separately and never pairs ambiguous IDs", () => {
  const pair = worksheets(["item:shared", "item:missing-r2"]);
  const shared = pair.reviewers.reviewer2.items.find(
    (row) => row.id === "item:shared",
  );
  assert.ok(shared);
  pair.reviewers.reviewer2.items = [
    { ...shared, category: "security" },
    { id: "item:extra-r2", name: "same-name", category: "other", reason: "" },
    { ...shared, category: "other" },
  ];
  answer(pair.reviewers.reviewer1, "item:shared", "security");
  answer(pair.reviewers.reviewer1, "item:missing-r2", "other");

  const report = reportCategoryReviewReasonCoverage(pair);
  assert.deepEqual(report.identities, {
    missingFromReviewer1: ["item:extra-r2"],
    missingFromReviewer2: ["item:missing-r2"],
    repeatedByReviewer1: [],
    repeatedByReviewer2: ["item:shared"],
  });
  assert.equal(report.agreement.pairedCount, 0);
  assert.equal(report.disagreements.length, 0);
});

test("rejects invalid category lists and malformed judgments", () => {
  const pair = worksheets(["item:a"]);
  const invalid = structuredClone(pair);
  invalid.reviewers.reviewer1.items[0].category = "invented";
  assert.throws(
    () => reportCategoryReviewReasonCoverage(invalid),
    /valid fixed category/,
  );
  const invalidCategories = structuredClone(pair);
  invalidCategories.reviewers.reviewer2.categories = [...CATEGORIES].reverse();
  assert.throws(
    () => reportCategoryReviewReasonCoverage(invalidCategories),
    /CATEGORIES/,
  );
});
