import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { checkCategoryRetestEditedListings } from "../packages/core/src/category-retest-edited-listings.ts";

function listing(id, name, description) {
  return {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function set(sheet, id, category) {
  sheet.items.find((item) => item.id === id).category = category;
}

function index(sheet) {
  return new Map(sheet.items.map((item) => [item.id, item]));
}

test("screens revisions before retest, exposes labels, and reconciles worksheet counts", () => {
  const original = createCategoryReviewWorksheet([
    listing("stable", "stable", "Unchanged synthetic listing."),
    listing("edited", "old-name", "Original synthetic wording."),
    listing("renamed", "before", "Rename case."),
    listing("duplicate", "duplicate", "Duplicate answer case."),
    listing("blank", "blank", "Blank answer case."),
    listing("other", "other", "Deliberate other case."),
  ]);
  const revised = structuredClone(original);
  for (const sheet of [
    original.reviewers.reviewer1,
    original.reviewers.reviewer2,
    revised.reviewers.reviewer1,
    revised.reviewers.reviewer2,
  ]) {
    set(sheet, "stable", "security");
    set(sheet, "edited", "documents-and-files");
    set(sheet, "renamed", "security");
    set(sheet, "duplicate", "security");
    set(sheet, "other", "other");
  }
  for (const sheet of [
    revised.reviewers.reviewer1,
    revised.reviewers.reviewer2,
  ]) {
    index(sheet).get("edited").description = "Revised synthetic wording.";
    index(sheet).get("renamed").name = "after";
    sheet.items.reverse();
  }
  set(revised.reviewers.reviewer1, "stable", "other");
  set(revised.reviewers.reviewer1, "blank", "");
  set(revised.reviewers.reviewer2, "blank", "other");
  revised.reviewers.reviewer1.items.push(
    structuredClone(index(revised.reviewers.reviewer1).get("duplicate")),
  );

  const report = checkCategoryRetestEditedListings(original, revised);

  assert.deepEqual(
    report.revision.unchangedPairs.map(({ id }) => id),
    ["other", "stable"],
  );
  assert.deepEqual(report.revision.agreement, {
    eligible: 2,
    agreed: 1,
    rate: 0.5,
  });
  assert.deepEqual(report.retests.reviewer1.changedAnswers, [
    { id: "stable", fromCategory: "security", toCategory: "other" },
  ]);
  assert.deepEqual(report.retests.reviewer1.agreement, {
    comparableAnsweredPairs: 2,
    unchangedAnswers: 1,
    changedAnswers: 1,
    rate: 0.5,
  });
  assert.deepEqual(report.retests.reviewer2.changedAnswers, []);
  assert.deepEqual(
    report.labelReview.find(({ id }) => id === "edited"),
    {
      id: "edited",
      status: "needs-fresh-review",
      reasons: ["edited-description"],
      original: {
        reviewer1: "documents-and-files",
        reviewer2: "documents-and-files",
      },
      revised: {
        reviewer1: "documents-and-files",
        reviewer2: "documents-and-files",
      },
    },
  );
  assert.deepEqual(
    report.labelReview.find(({ id }) => id === "renamed").reasons,
    ["edited-name"],
  );
  assert.deepEqual(
    report.labelReview.find(({ id }) => id === "blank").reasons,
    ["incomplete-answer"],
  );
  assert.deepEqual(
    report.labelReview.find(({ id }) => id === "duplicate").reasons,
    ["duplicate-answer"],
  );
  assert.equal(
    report.labelReview.find(({ id }) => id === "stable").original.reviewer1,
    "security",
  );
  assert.equal(
    report.labelReview.find(({ id }) => id === "stable").revised.reviewer1,
    "other",
  );
  assert.equal(
    report.labelReview.find(({ id }) => id === "other").revised.reviewer1,
    "other",
  );
  assert.deepEqual(report.worksheetCounts.originalReviewer1, {
    rows: 6,
    answered: 5,
    unanswered: 1,
    byCategory: Object.fromEntries(
      CATEGORIES.map((category) => [
        category,
        category === "documents-and-files" || category === "other"
          ? 1
          : category === "security"
            ? 3
            : 0,
      ]),
    ),
  });
  assert.equal(report.worksheetCounts.revisedReviewer1.rows, 7);
  assert.equal(report.worksheetCounts.revisedReviewer1.answered, 6);
  assert.equal(report.worksheetCounts.revisedReviewer1.byCategory.security, 3);
  assert.equal(report.worksheetCounts.revisedReviewer1.byCategory.other, 2);
});

test("reordered unchanged worksheets keep all reconciliation and retest results stable", () => {
  const original = createCategoryReviewWorksheet([
    listing("a", "a", "Synthetic a."),
    listing("b", "b", "Synthetic b."),
  ]);
  const revised = structuredClone(original);
  for (const pair of [original, revised]) {
    set(pair.reviewers.reviewer1, "a", "security");
    set(pair.reviewers.reviewer1, "b", "other");
    set(pair.reviewers.reviewer2, "a", "security");
    set(pair.reviewers.reviewer2, "b", "other");
  }
  const expected = checkCategoryRetestEditedListings(original, revised);
  for (const pair of [original, revised]) {
    pair.reviewers.reviewer1.items.reverse();
    pair.reviewers.reviewer2.items.reverse();
  }
  assert.deepEqual(
    checkCategoryRetestEditedListings(original, revised),
    expected,
  );
});
