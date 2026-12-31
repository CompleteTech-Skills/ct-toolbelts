import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategoryReviewSourceAgreement } from "../packages/core/src/category-review-source-agreement.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skill:example/repo#skills/alpha",
    name: "alpha",
    description: "Synthetic alpha listing.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["source-a"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function setAnswer(worksheet, id, category, reason = "") {
  const item = worksheet.items.find((entry) => entry.id === id);
  assert.ok(item, `missing item ${id}`);
  item.category = category;
  item.reason = reason;
}

test("joins blind worksheets to entries by id and breaks exact agreement down by source", () => {
  const entries = [
    makeEntry({
      id: "skill:a/1",
      name: "alpha-one",
      sources: { value: ["source-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:a/2",
      name: "alpha-two",
      sources: { value: ["source-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:b/1",
      name: "beta-one",
      sources: { value: ["source-b"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:a/1", "software-development");
  setAnswer(reviewer2, "skill:a/1", "software-development");

  setAnswer(
    reviewer1,
    "skill:a/2",
    "security",
    "Scans packages for known issues.",
  );
  setAnswer(reviewer2, "skill:a/2", "testing-and-quality", "Runs audit suite.");

  setAnswer(reviewer1, "skill:b/1", "documents-and-files");
  setAnswer(reviewer2, "skill:b/1", "documents-and-files");

  const report = reportCategoryReviewSourceAgreement(worksheets, entries);

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.deepEqual(report.overall, {
    rowCount: 3,
    singleSourceRowCount: 3,
    multiSourceRowCount: 0,
    pairedCount: 3,
    agreedCount: 2,
    disputedCount: 1,
    agreementRate: 2 / 3,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
  });

  assert.deepEqual(report.disagreements, [
    {
      id: "skill:a/2",
      name: "alpha-two",
      sources: ["source-a"],
      multiSource: false,
      reviewer1: {
        reviewer: "reviewer-1",
        index: 1,
        id: "skill:a/2",
        category: "security",
        reason: "Scans packages for known issues.",
      },
      reviewer2: {
        reviewer: "reviewer-2",
        index: 1,
        id: "skill:a/2",
        category: "testing-and-quality",
        reason: "Runs audit suite.",
      },
    },
  ]);

  assert.equal(report.bySource.length, 2);
  assert.deepEqual(report.bySource[0], {
    source: "source-a",
    rowCount: 2,
    singleSourceRowCount: 2,
    multiSourceRowCount: 0,
    pairedCount: 2,
    agreedCount: 1,
    disputedCount: 1,
    agreementRate: 0.5,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
    disagreements: report.disagreements,
  });
  assert.deepEqual(report.bySource[1], {
    source: "source-b",
    rowCount: 1,
    singleSourceRowCount: 1,
    multiSourceRowCount: 0,
    pairedCount: 1,
    agreedCount: 1,
    disputedCount: 0,
    agreementRate: 1,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
    disagreements: [],
  });
  assert.deepEqual(report.multiSourceListings, []);
});

test("distinguishes explicit other judgments from missing judgments and conflicting labels", () => {
  const entries = [
    makeEntry({ id: "skill:1", name: "both-other" }),
    makeEntry({ id: "skill:2", name: "other-vs-security" }),
    makeEntry({ id: "skill:3", name: "other-vs-missing" }),
    makeEntry({ id: "skill:4", name: "missing-vs-other" }),
    makeEntry({ id: "skill:5", name: "both-missing" }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:1", "other", "No fixed category fits.");
  setAnswer(reviewer2, "skill:1", "other", "Outside the listed categories.");

  setAnswer(reviewer1, "skill:2", "other", "General utility.");
  setAnswer(reviewer2, "skill:2", "security", "Checks secrets.");

  setAnswer(reviewer1, "skill:3", "other", "Explicitly other.");
  // reviewer2 leaves skill:3 blank

  // reviewer1 leaves skill:4 blank
  setAnswer(reviewer2, "skill:4", "other", "Explicitly other.");

  // both leave skill:5 blank

  const report = reportCategoryReviewSourceAgreement(worksheets, entries);

  assert.deepEqual(report.overall, {
    rowCount: 5,
    singleSourceRowCount: 5,
    multiSourceRowCount: 0,
    pairedCount: 2,
    agreedCount: 1,
    disputedCount: 1,
    agreementRate: 0.5,
    incompleteCount: 3,
    partialCount: 2,
    unreviewedCount: 1,
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 1,
    explicitOtherCount: 4,
    missingJudgmentCount: 3,
  });

  assert.equal(report.disagreements.length, 1);
  assert.equal(report.disagreements[0].id, "skill:2");
  assert.equal(report.disagreements[0].reviewer1.category, "other");
  assert.equal(report.disagreements[0].reviewer2.category, "security");
});

test("reports a site with no completed pairs using a null agreement rate", () => {
  const entries = [
    makeEntry({
      id: "skill:complete/1",
      name: "done",
      sources: { value: ["source-complete"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:pending/1",
      name: "partial",
      sources: { value: ["source-pending"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:pending/2",
      name: "unreviewed",
      sources: { value: ["source-pending"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:complete/1", "infrastructure");
  setAnswer(reviewer2, "skill:complete/1", "infrastructure");

  setAnswer(reviewer1, "skill:pending/1", "data-and-analysis");

  const report = reportCategoryReviewSourceAgreement(worksheets, entries);

  const pending = report.bySource.find(
    (entry) => entry.source === "source-pending",
  );
  assert.deepEqual(pending, {
    source: "source-pending",
    rowCount: 2,
    singleSourceRowCount: 2,
    multiSourceRowCount: 0,
    pairedCount: 0,
    agreedCount: 0,
    disputedCount: 0,
    agreementRate: null,
    incompleteCount: 2,
    partialCount: 1,
    unreviewedCount: 1,
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 2,
    disagreements: [],
  });
});

test("handles reordered reviewers and entries while recording each reviewer's worksheet index", () => {
  const entries = [
    makeEntry({ id: "skill:a", name: "alpha" }),
    makeEntry({ id: "skill:b", name: "beta" }),
    makeEntry({ id: "skill:c", name: "gamma" }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:a", "writing-and-content", "Edits prose.");
  setAnswer(reviewer2, "skill:a", "communication", "Drafts messages.");

  setAnswer(reviewer1, "skill:b", "design-and-media");
  setAnswer(reviewer2, "skill:b", "design-and-media");

  setAnswer(reviewer1, "skill:c", "research-and-search");
  setAnswer(reviewer2, "skill:c", "research-and-search");

  const baseline = reportCategoryReviewSourceAgreement(worksheets, entries);

  // Reorder reviewer1, reviewer2, and entries independently
  const reorderedWorksheets = structuredClone(worksheets);
  reorderedWorksheets.reviewers.reviewer1.items.reverse(); // [c, b, a]
  reorderedWorksheets.reviewers.reviewer2.items = [
    reorderedWorksheets.reviewers.reviewer2.items[1], // b
    reorderedWorksheets.reviewers.reviewer2.items[0], // a
    reorderedWorksheets.reviewers.reviewer2.items[2], // c
  ];
  const reorderedEntries = [entries[2], entries[0], entries[1]];

  const reordered = reportCategoryReviewSourceAgreement(
    reorderedWorksheets,
    reorderedEntries,
  );

  assert.deepEqual(reordered.overall, baseline.overall);
  assert.equal(reordered.disagreements.length, 1);
  assert.equal(reordered.disagreements[0].id, "skill:a");
  assert.equal(reordered.disagreements[0].reviewer1.index, 2);
  assert.equal(reordered.disagreements[0].reviewer2.index, 1);
  assert.equal(reordered.disagreements[0].reviewer1.reason, "Edits prose.");
  assert.equal(reordered.disagreements[0].reviewer2.reason, "Drafts messages.");
});

test("counts a listing repeated across sources once overall and in each source breakdown", () => {
  const entries = [
    makeEntry({
      id: "skill:shared/1",
      name: "shared-skill",
      sources: { value: ["source-b", "source-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:only-a/1",
      name: "only-a",
      sources: { value: ["source-a", "source-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:only-b/1",
      name: "only-b",
      sources: { value: ["source-b"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:shared/1", "security", "Security scan.");
  setAnswer(reviewer2, "skill:shared/1", "infrastructure", "Cloud config.");

  setAnswer(reviewer1, "skill:only-a/1", "software-development");
  setAnswer(reviewer2, "skill:only-a/1", "software-development");

  setAnswer(reviewer1, "skill:only-b/1", "business-and-finance");
  setAnswer(reviewer2, "skill:only-b/1", "business-and-finance");

  const report = reportCategoryReviewSourceAgreement(worksheets, entries);

  assert.deepEqual(report.overall, {
    rowCount: 3,
    singleSourceRowCount: 2,
    multiSourceRowCount: 1,
    pairedCount: 3,
    agreedCount: 2,
    disputedCount: 1,
    agreementRate: 2 / 3,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
  });

  assert.equal(report.disagreements.length, 1);
  assert.equal(report.disagreements[0].multiSource, true);
  assert.deepEqual(report.disagreements[0].sources, ["source-a", "source-b"]);

  for (const sourceName of ["source-a", "source-b"]) {
    const bucket = report.bySource.find((item) => item.source === sourceName);
    assert.equal(bucket.rowCount, 2);
    assert.equal(bucket.singleSourceRowCount, 1);
    assert.equal(bucket.multiSourceRowCount, 1);
    assert.equal(bucket.pairedCount, 2);
    assert.equal(bucket.agreedCount, 1);
    assert.equal(bucket.disputedCount, 1);
    assert.equal(bucket.agreementRate, 0.5);
    assert.equal(bucket.disagreements.length, 1);
    assert.equal(bucket.disagreements[0].id, "skill:shared/1");
  }

  assert.deepEqual(report.multiSourceListings, [
    {
      id: "skill:shared/1",
      name: "shared-skill",
      sources: ["source-a", "source-b"],
      status: "disputed",
      reviewer1Category: "security",
      reviewer2Category: "infrastructure",
      contributesToSourceCount: 2,
    },
  ]);
});

test("joins homonymous listings strictly by id", () => {
  const entries = [
    makeEntry({
      id: "skill:org-a/helper",
      name: "helper",
      sources: { value: ["source-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:org-b/helper",
      name: "helper",
      sources: { value: ["source-b"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:org-a/helper", "software-development");
  setAnswer(reviewer2, "skill:org-a/helper", "software-development");

  setAnswer(reviewer1, "skill:org-b/helper", "security");
  setAnswer(reviewer2, "skill:org-b/helper", "testing-and-quality");

  const report = reportCategoryReviewSourceAgreement(worksheets, entries);
  assert.equal(report.bySource[0].disputedCount, 0);
  assert.equal(report.bySource[1].disputedCount, 1);
  assert.equal(report.disagreements[0].id, "skill:org-b/helper");
});

test("handles empty worksheets and entries cleanly", () => {
  const worksheets = createCategoryReviewWorksheet([]);
  const report = reportCategoryReviewSourceAgreement(worksheets, []);

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.deepEqual(report.overall, {
    rowCount: 0,
    singleSourceRowCount: 0,
    multiSourceRowCount: 0,
    pairedCount: 0,
    agreedCount: 0,
    disputedCount: 0,
    agreementRate: null,
    incompleteCount: 0,
    partialCount: 0,
    unreviewedCount: 0,
    reviewer1OnlyCount: 0,
    reviewer2OnlyCount: 0,
    explicitOtherCount: 0,
    missingJudgmentCount: 0,
  });
  assert.deepEqual(report.bySource, []);
  assert.deepEqual(report.disagreements, []);
  assert.deepEqual(report.multiSourceListings, []);
});

test("rejects tampered categories, invalid judgments, duplicate IDs, and mismatched join sets", () => {
  const entries = [makeEntry({ id: "skill:a" })];
  const valid = createCategoryReviewWorksheet(entries);

  const badCategories = structuredClone(valid);
  badCategories.categories.pop();
  assert.throws(
    () => reportCategoryReviewSourceAgreement(badCategories, entries),
    /CATEGORIES/,
  );

  const wrongReviewer = structuredClone(valid);
  wrongReviewer.reviewers.reviewer2.reviewer = "reviewer-1";
  assert.throws(
    () => reportCategoryReviewSourceAgreement(wrongReviewer, entries),
    /reviewer-2/,
  );

  const badCategory = structuredClone(valid);
  badCategory.reviewers.reviewer1.items[0].category = "unknown-category";
  assert.throws(
    () => reportCategoryReviewSourceAgreement(badCategory, entries),
    /valid fixed category/,
  );

  const dupEntry = [makeEntry({ id: "skill:a" }), makeEntry({ id: "skill:a" })];
  assert.throws(
    () => reportCategoryReviewSourceAgreement(valid, dupEntry),
    /duplicate entry IDs: skill:a/,
  );

  const dupWorksheet = structuredClone(valid);
  dupWorksheet.reviewers.reviewer1.items.push(
    structuredClone(dupWorksheet.reviewers.reviewer1.items[0]),
  );
  assert.throws(
    () => reportCategoryReviewSourceAgreement(dupWorksheet, entries),
    /duplicate IDs: skill:a/,
  );

  const unknownInSheet = structuredClone(valid);
  unknownInSheet.reviewers.reviewer1.items.push({
    id: "skill:ghost",
    name: "ghost",
    category: "other",
    reason: "",
  });
  assert.throws(
    () => reportCategoryReviewSourceAgreement(unknownInSheet, entries),
    /unknown IDs: skill:ghost/,
  );

  const extraEntries = [
    makeEntry({ id: "skill:a" }),
    makeEntry({ id: "skill:missing" }),
  ];
  assert.throws(
    () => reportCategoryReviewSourceAgreement(valid, extraEntries),
    /missing IDs: skill:missing/,
  );

  assert.throws(
    () => reportCategoryReviewSourceAgreement(valid, "not-an-array"),
    /entries must be an array/,
  );
});

test("mutating the returned report does not alter inputs or CATEGORIES", () => {
  const entries = [
    makeEntry({
      id: "skill:shared",
      sources: { value: ["source-a", "source-b"], origin: "stated" },
    }),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  setAnswer(worksheets.reviewers.reviewer1, "skill:shared", "security", "r1");
  setAnswer(worksheets.reviewers.reviewer2, "skill:shared", "other", "r2");

  const entriesSnapshot = structuredClone(entries);
  const worksheetsSnapshot = structuredClone(worksheets);
  const categoriesSnapshot = [...CATEGORIES];

  const report = reportCategoryReviewSourceAgreement(worksheets, entries);
  report.categories.push("custom");
  report.disagreements[0].sources.push("source-c");
  report.bySource[0].disagreements[0].reviewer1.reason = "changed";

  assert.deepEqual(CATEGORIES, categoriesSnapshot);
  assert.deepEqual(entries, entriesSnapshot);
  assert.deepEqual(worksheets, worksheetsSnapshot);
  assert.equal(report.bySource[1].disagreements[0].reviewer1.reason, "r1");
});
