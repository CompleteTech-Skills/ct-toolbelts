import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategoryReviewSourceAgreement } from "../packages/core/src/category-review-source-agreement.ts";
import { summarizeCategoryReviewPairedOmissions } from "../packages/core/src/category-review-paired-omissions.ts";

function entries(ids) {
  return ids.map((id, index) => ({
    id,
    name: id.split(":").at(-1),
    kind: { value: "skill", origin: "stated" },
    sources: {
      value: [index % 2 === 0 ? "source-a" : "source-b"],
      origin: "stated",
    },
    private: false,
    mayBeSaved: true,
  }));
}

function worksheetsFor(ids) {
  return createCategoryReviewWorksheet(entries(ids));
}

test("reports category-specific missing second judgments and reconciles paired totals", () => {
  const ids = [
    "syn:both",
    "syn:first-only",
    "syn:second-only",
    "syn:neither",
    "syn:other",
  ];
  const worksheets = worksheetsFor(ids);
  const first = new Map(
    worksheets.reviewers.reviewer1.items.map((item) => [item.id, item]),
  );
  const second = new Map(
    worksheets.reviewers.reviewer2.items.map((item) => [item.id, item]),
  );
  first.get("syn:both").category = "security";
  second.get("syn:both").category = "security";
  first.get("syn:first-only").category = "security";
  first.get("syn:second-only").category = "infrastructure";
  second.get("syn:second-only").category = "security";
  second.get("syn:other").category = "other";

  const report = summarizeCategoryReviewPairedOmissions(
    worksheets,
    entries(ids),
  );
  const agreement = reportCategoryReviewSourceAgreement(
    worksheets,
    entries(ids),
  );

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.deepEqual(report.overall, {
    rowCount: 5,
    pairedCount: 2,
    agreedCount: 1,
    disputedCount: 1,
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 1,
    unreviewedCount: 1,
    missingJudgmentCount: 3,
    agreementRate: 0.5,
  });
  assert.equal(report.overall.pairedCount, agreement.overall.pairedCount);
  assert.equal(report.overall.agreedCount, agreement.overall.agreedCount);
  assert.equal(report.overall.disputedCount, agreement.overall.disputedCount);

  const security = report.byCategory.find((row) => row.category === "security");
  assert.deepEqual(security, {
    category: "security",
    bothReviewersCount: 1,
    oneReviewerCount: 2,
    neitherReviewerCount: 2,
    missingSecondJudgmentCount: 1,
    listingsNeedingSecondJudgment: [
      {
        id: "syn:first-only",
        name: "first-only",
        reviewer: "reviewer-1",
        category: "security",
      },
    ],
  });
  const infrastructure = report.byCategory.find(
    (row) => row.category === "infrastructure",
  );
  assert.deepEqual(infrastructure?.listingsNeedingSecondJudgment, []);
  const other = report.byCategory.find((row) => row.category === "other");
  assert.equal(other?.oneReviewerCount, 1);
  assert.equal(other?.missingSecondJudgmentCount, 1);
  assert.equal(other?.listingsNeedingSecondJudgment[0].category, "other");

  assert.deepEqual(
    report.listings.map(({ id, status }) => ({ id, status })),
    [
      { id: "syn:both", status: "both" },
      { id: "syn:first-only", status: "one" },
      { id: "syn:neither", status: "neither" },
      { id: "syn:other", status: "one" },
      { id: "syn:second-only", status: "both" },
    ],
  );
});

test("joins reordered worksheets by ID and preserves gaps on either reviewer side", () => {
  const ids = ["syn:a", "syn:b", "syn:c"];
  const worksheets = worksheetsFor(ids);
  worksheets.reviewers.reviewer1.items[0].category = "security";
  worksheets.reviewers.reviewer2.items[1].category = "security";
  worksheets.reviewers.reviewer1.items.reverse();
  worksheets.reviewers.reviewer2.items.reverse();

  const report = summarizeCategoryReviewPairedOmissions(
    worksheets,
    entries(ids),
  );
  assert.deepEqual(
    report.byCategory.find((row) => row.category === "security")
      ?.listingsNeedingSecondJudgment,
    [
      { id: "syn:a", name: "a", reviewer: "reviewer-1", category: "security" },
      { id: "syn:b", name: "b", reviewer: "reviewer-2", category: "security" },
    ],
  );
});

test("rejects duplicate listing names as identity and mismatched worksheet revisions", () => {
  const duplicateNameEntries = entries([
    "syn:org-a/helper",
    "syn:org-b/helper",
  ]);
  duplicateNameEntries[0].name = "helper";
  duplicateNameEntries[1].name = "helper";
  const worksheets = createCategoryReviewWorksheet(duplicateNameEntries);
  worksheets.reviewers.reviewer1.items[0].category = "security";
  worksheets.reviewers.reviewer2.items[1].category = "security";
  const report = summarizeCategoryReviewPairedOmissions(
    worksheets,
    duplicateNameEntries,
  );
  assert.deepEqual(
    report.listings.map((row) => row.id),
    ["syn:org-a/helper", "syn:org-b/helper"],
  );

  worksheets.reviewers.reviewer2.items[0].name = "revised listing name";
  assert.throws(
    () =>
      summarizeCategoryReviewPairedOmissions(worksheets, duplicateNameEntries),
    /visible listing mismatch/,
  );
});
