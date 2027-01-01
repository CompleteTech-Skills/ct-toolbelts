import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { summarizeIndexReviewBlindCoverage } from "../packages/core/src/index-review-blind-coverage.ts";

function entry(id, name, sources) {
  return {
    id,
    name,
    description: `Synthetic ${id}.`,
    kind: { value: "skill", origin: "stated" },
    sources: { value: sources, origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function answer(worksheet, id, category) {
  const row = worksheet.items.find((item) => item.id === id);
  assert.ok(row, `missing worksheet row ${id}`);
  row.category = category;
}

test("cross tabulates source and category coverage and bounds possible agreement", () => {
  const entries = [
    entry("listing:1", "Same name", ["source-a", "source-b"]),
    entry("listing:2", "Same name", ["source-a"]),
    entry("listing:3", "third", ["source-b"]),
    entry("listing:4", "fourth", ["source-a"]),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "listing:1", "security");
  answer(reviewer2, "listing:1", "security");
  answer(reviewer1, "listing:2", "security");
  answer(reviewer2, "listing:2", "other");
  answer(reviewer1, "listing:3", "other");
  // listing:3 is missing for reviewer 2; listing:4 is unanswered by both.

  const report = summarizeIndexReviewBlindCoverage(worksheets, entries);
  assert.deepEqual(report.overall, {
    rowCount: 4,
    bothAnswered: 2,
    reviewer1Only: 1,
    reviewer2Only: 0,
    neitherAnswered: 1,
    observedAgreements: 1,
    observedDisagreements: 1,
    observedAgreementFraction: 0.5,
    agreementFractionIfPendingAgree: 0.75,
    agreementFractionIfPendingDisagree: 0.25,
  });
  assert.deepEqual(
    report.bySource.map(({ source, counts }) => [source, counts]),
    [
      [
        "source-a",
        {
          rowCount: 3,
          bothAnswered: 2,
          reviewer1Only: 0,
          reviewer2Only: 0,
          neitherAnswered: 1,
          observedAgreements: 1,
          observedDisagreements: 1,
          observedAgreementFraction: 0.5,
          agreementFractionIfPendingAgree: 2 / 3,
          agreementFractionIfPendingDisagree: 1 / 3,
        },
      ],
      [
        "source-b",
        {
          rowCount: 2,
          bothAnswered: 1,
          reviewer1Only: 1,
          reviewer2Only: 0,
          neitherAnswered: 0,
          observedAgreements: 1,
          observedDisagreements: 0,
          observedAgreementFraction: 1,
          agreementFractionIfPendingAgree: 1,
          agreementFractionIfPendingDisagree: 0.5,
        },
      ],
    ],
  );
  const security = report.bySource[0].byCategory.find(
    (row) => row.category === "security",
  );
  assert.deepEqual(security, {
    category: "security",
    bothAnswered: 1,
    reviewer1Only: 1,
    reviewer2Only: 0,
    neitherAnswered: 1,
  });
  assert.equal(report.overall.rowCount, 4);
  assert.equal(
    report.bySource[0].counts.rowCount + report.bySource[1].counts.rowCount,
    5,
  );
});

test("handles missing answers concentrated in one reviewer and an unanswered sheet", () => {
  const entries = [
    entry("one", "one", ["source"]),
    entry("two", "two", ["source"]),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  answer(worksheets.reviewers.reviewer1, "one", "other");
  answer(worksheets.reviewers.reviewer1, "two", "software-development");
  const report = summarizeIndexReviewBlindCoverage(worksheets, entries);
  assert.equal(report.overall.reviewer1Only, 2);
  assert.equal(report.overall.reviewer2Only, 0);
  assert.equal(report.overall.neitherAnswered, 0);
  assert.equal(report.overall.observedAgreementFraction, null);
  assert.equal(report.overall.agreementFractionIfPendingAgree, 1);
  assert.equal(report.overall.agreementFractionIfPendingDisagree, 0);

  const blank = createCategoryReviewWorksheet(entries);
  const blankReport = summarizeIndexReviewBlindCoverage(blank, entries);
  assert.equal(blankReport.overall.neitherAnswered, 2);
  assert.equal(blankReport.overall.agreementFractionIfPendingAgree, 1);
  assert.equal(blankReport.overall.agreementFractionIfPendingDisagree, 0);
});

test("uses IDs rather than repeated display names and counts explicit other labels", () => {
  const entries = [
    entry("id-a", "Repeated", ["source"]),
    entry("id-b", "Repeated", ["source"]),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  answer(worksheets.reviewers.reviewer1, "id-a", "other");
  answer(worksheets.reviewers.reviewer2, "id-a", "other");
  answer(worksheets.reviewers.reviewer1, "id-b", "security");
  answer(worksheets.reviewers.reviewer2, "id-b", "security");
  const report = summarizeIndexReviewBlindCoverage(worksheets, entries);
  assert.equal(report.overall.observedAgreements, 2);
  assert.equal(report.overall.rowCount, 2);
  assert.equal(report.bySource[0].byCategory.length, CATEGORIES.length);
  assert.deepEqual(
    report.bySource[0].byCategory.find((row) => row.category === "other"),
    {
      category: "other",
      bothAnswered: 1,
      reviewer1Only: 0,
      reviewer2Only: 0,
      neitherAnswered: 1,
    },
  );
});
