import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCategoryOtherAgreement } from "../packages/core/src/category-other-agreement.ts";

function worksheet(reviewer, rows) {
  return {
    reviewer,
    items: rows.map(([id, category]) => ({
      id,
      name: id,
      category,
      reason: "Synthetic choice.",
    })),
  };
}

function pair(firstRows, secondRows) {
  return {
    reviewers: {
      reviewer1: worksheet("reviewer-1", firstRows),
      reviewer2: worksheet("reviewer-2", secondRows),
    },
  };
}

test("matches reversed worksheet order by listing ID and separates fallback patterns", () => {
  const report = analyzeCategoryOtherAgreement(
    pair(
      [
        ["same", "security"],
        ["different", "security"],
        ["both-other", "other"],
        ["r1-other", "other"],
        ["r2-other", "data-and-analysis"],
        ["r1-only", "security"],
        ["r2-only", ""],
      ],
      [
        ["r2-only", "security"],
        ["r2-other", "other"],
        ["r1-other", "documents-and-files"],
        ["both-other", "other"],
        ["different", "infrastructure"],
        ["same", "security"],
      ],
    ),
  );
  assert.equal(report.listingCount, 7);
  assert.deepEqual(report.overallAgreement, {
    agreedCount: 2,
    denominator: 5,
    rate: 2 / 5,
  });
  assert.deepEqual(report.specificAgreement, {
    agreedCount: 1,
    denominator: 2,
    rate: 1 / 2,
  });
  assert.deepEqual(report.pairedSpecificChoices, [
    {
      reviewer1Category: "security",
      reviewer2Category: "infrastructure",
      count: 1,
    },
    { reviewer1Category: "security", reviewer2Category: "security", count: 1 },
  ]);
  assert.equal(report.bothOtherCount, 1);
  assert.deepEqual(report.oneOther.reviewer1Other, {
    count: 1,
    otherReviewerCategories: [{ category: "documents-and-files", count: 1 }],
  });
  assert.deepEqual(report.oneOther.reviewer2Other, {
    count: 1,
    otherReviewerCategories: [{ category: "data-and-analysis", count: 1 }],
  });
  assert.deepEqual(report.incomplete, {
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 1,
    neitherCount: 0,
    totalCount: 2,
  });
});

test("reports unavailable agreement when every complete pair chooses other", () => {
  const report = analyzeCategoryOtherAgreement(
    pair(
      [
        ["a", "other"],
        ["b", "other"],
      ],
      [
        ["b", "other"],
        ["a", "other"],
      ],
    ),
  );
  assert.deepEqual(report.overallAgreement, {
    agreedCount: 2,
    denominator: 2,
    rate: 1,
  });
  assert.deepEqual(report.specificAgreement, {
    agreedCount: 0,
    denominator: 0,
    rate: null,
  });
  assert.deepEqual(report.pairedSpecificChoices, []);
  assert.equal(report.bothOtherCount, 2);
});

test("counts skipped worksheet rows as incomplete and uses unavailable empty denominators", () => {
  const report = analyzeCategoryOtherAgreement(
    pair([["one", "security"]], [["two", "other"]]),
  );
  assert.deepEqual(report.overallAgreement, {
    agreedCount: 0,
    denominator: 0,
    rate: null,
  });
  assert.deepEqual(report.specificAgreement, {
    agreedCount: 0,
    denominator: 0,
    rate: null,
  });
  assert.deepEqual(report.incomplete, {
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 1,
    neitherCount: 0,
    totalCount: 2,
  });
});
