import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategoryReviewSourcePairs } from "../packages/core/src/category-review-source-pairs.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skill:example/repo#skills/alpha",
    name: "alpha",
    description: "Synthetic alpha listing.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["site-a"], origin: "stated" },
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

test("compares single-source and multi-source disagreement across overlapping sites", () => {
  const entries = [
    makeEntry({
      id: "skill:a/1",
      name: "alpha-one",
      sources: { value: ["site-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:b/1",
      name: "beta-one",
      sources: { value: ["site-b"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:ab/1",
      name: "shared-ab-1",
      sources: { value: ["site-b", "site-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:ab/2",
      name: "shared-ab-2",
      sources: { value: ["site-a", "site-b"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:abc/1",
      name: "shared-abc-1",
      sources: { value: ["site-c", "site-a", "site-b"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  // Single-source: 2 agreed, 0 disputed -> 0% disagreement
  setAnswer(reviewer1, "skill:a/1", "software-development");
  setAnswer(reviewer2, "skill:a/1", "software-development");
  setAnswer(reviewer1, "skill:b/1", "documents-and-files");
  setAnswer(reviewer2, "skill:b/1", "documents-and-files");

  // Multi-source (site-a + site-b): 1 agreed, 1 disputed
  setAnswer(reviewer1, "skill:ab/1", "security", "Scans packages.");
  setAnswer(reviewer2, "skill:ab/1", "testing-and-quality", "Runs audits.");
  setAnswer(reviewer1, "skill:ab/2", "infrastructure");
  setAnswer(reviewer2, "skill:ab/2", "infrastructure");

  // Multi-source (site-a + site-b + site-c): 1 disputed
  setAnswer(reviewer1, "skill:abc/1", "security", "Checks secrets.");
  setAnswer(reviewer2, "skill:abc/1", "infrastructure", "Deploys vaults.");

  const report = reportCategoryReviewSourcePairs(worksheets, entries);

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.equal(report.overall.rowCount, 5);
  assert.equal(report.overall.pairedCount, 5);
  assert.equal(report.overall.agreedCount, 3);
  assert.equal(report.overall.disputedCount, 2);
  assert.equal(report.overall.agreementRate, 3 / 5);
  assert.equal(report.overall.disagreementRate, 2 / 5);

  assert.equal(report.singleSource.pairedCount, 2);
  assert.equal(report.singleSource.disputedCount, 0);
  assert.equal(report.singleSource.disagreementRate, 0);

  assert.equal(report.multiSource.pairedCount, 3);
  assert.equal(report.multiSource.disputedCount, 2);
  assert.equal(report.multiSource.disagreementRate, 2 / 3);

  assert.deepEqual(report.comparison, {
    singleSourceDisagreementRate: 0,
    multiSourceDisagreementRate: 2 / 3,
    disagreementRateDelta: 2 / 3,
    multiSourceHigherDisagreement: true,
  });

  // Four distinct combinations ordered by source count then key
  assert.deepEqual(
    report.bySourceCombination.map((item) => item.sources),
    [
      ["site-a"],
      ["site-b"],
      ["site-a", "site-b"],
      ["site-a", "site-b", "site-c"],
    ],
  );

  const ab = report.bySourceCombination[2];
  assert.equal(ab.multiSource, true);
  assert.equal(ab.rowCount, 2);
  assert.equal(ab.pairedCount, 2);
  assert.equal(ab.agreedCount, 1);
  assert.equal(ab.disputedCount, 1);
  assert.equal(ab.disputedCategoryPairs.length, 1);
  assert.deepEqual(ab.disputedCategoryPairs[0].categories, [
    "security",
    "testing-and-quality",
  ]);
  assert.equal(ab.disputedCategoryPairs[0].count, 1);
  assert.equal(ab.disputedCategoryPairs[0].listings[0].id, "skill:ab/1");

  const abc = report.bySourceCombination[3];
  assert.equal(abc.sourceCount, 3);
  assert.equal(abc.disputedCount, 1);
  assert.deepEqual(abc.disputedCategoryPairs[0].categories, [
    "infrastructure",
    "security",
  ]);
});

test("collapses repeated source labels and ignores source order", () => {
  const entries = [
    makeEntry({
      id: "skill:dup-single",
      name: "dup-single",
      sources: { value: ["site-a", "site-a", "site-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:order-1",
      name: "order-one",
      sources: { value: ["site-b", "site-a", "site-b"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:order-2",
      name: "order-two",
      sources: { value: ["site-a", "site-b"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:dup-single", "software-development");
  setAnswer(reviewer2, "skill:dup-single", "software-development");

  setAnswer(reviewer1, "skill:order-1", "security");
  setAnswer(reviewer2, "skill:order-1", "infrastructure");

  setAnswer(reviewer1, "skill:order-2", "infrastructure");
  setAnswer(reviewer2, "skill:order-2", "infrastructure");

  const report = reportCategoryReviewSourcePairs(worksheets, entries);

  assert.equal(report.singleSource.rowCount, 1);
  assert.equal(report.multiSource.rowCount, 2);
  assert.deepEqual(
    report.bySourceCombination.map((item) => ({
      sources: item.sources,
      rowCount: item.rowCount,
      pairedCount: item.pairedCount,
      agreedCount: item.agreedCount,
      disputedCount: item.disputedCount,
    })),
    [
      {
        sources: ["site-a"],
        rowCount: 1,
        pairedCount: 1,
        agreedCount: 1,
        disputedCount: 0,
      },
      {
        sources: ["site-a", "site-b"],
        rowCount: 2,
        pairedCount: 2,
        agreedCount: 1,
        disputedCount: 1,
      },
    ],
  );
});

test("merges opposite disagreement directions while preserving each reviewer vote", () => {
  const entries = [
    makeEntry({
      id: "skill:1",
      name: "first",
      sources: { value: ["site-a", "site-b"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:2",
      name: "second",
      sources: { value: ["site-b", "site-a"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:1", "security", "r1 says security");
  setAnswer(reviewer2, "skill:1", "testing-and-quality", "r2 says testing");

  setAnswer(reviewer1, "skill:2", "testing-and-quality", "r1 says testing");
  setAnswer(reviewer2, "skill:2", "security", "r2 says security");

  const report = reportCategoryReviewSourcePairs(worksheets, entries);

  assert.equal(report.disputedCategoryPairs.length, 1);
  const pair = report.disputedCategoryPairs[0];
  assert.deepEqual(pair.categories, ["security", "testing-and-quality"]);
  assert.equal(pair.count, 2);
  assert.deepEqual(
    pair.listings.map((item) => ({
      id: item.id,
      r1: item.reviewer1.category,
      r1Reason: item.reviewer1.reason,
      r2: item.reviewer2.category,
      r2Reason: item.reviewer2.reason,
    })),
    [
      {
        id: "skill:1",
        r1: "security",
        r1Reason: "r1 says security",
        r2: "testing-and-quality",
        r2Reason: "r2 says testing",
      },
      {
        id: "skill:2",
        r1: "testing-and-quality",
        r1Reason: "r1 says testing",
        r2: "security",
        r2Reason: "r2 says security",
      },
    ],
  );
});

test("keeps explicit other distinct from missing answers in incomplete worksheets", () => {
  const entries = [
    makeEntry({ id: "skill:1", name: "both-other" }),
    makeEntry({ id: "skill:2", name: "other-vs-security" }),
    makeEntry({ id: "skill:3", name: "other-vs-missing" }),
    makeEntry({ id: "skill:4", name: "missing-vs-other" }),
    makeEntry({ id: "skill:5", name: "both-missing" }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:1", "other", "No listed category fits.");
  setAnswer(reviewer2, "skill:1", "other", "Outside fixed list.");

  setAnswer(reviewer1, "skill:2", "other", "General helper.");
  setAnswer(reviewer2, "skill:2", "security", "Checks secrets.");

  setAnswer(reviewer1, "skill:3", "other", "Explicit other.");
  // reviewer2 leaves skill:3 blank

  // reviewer1 leaves skill:4 blank
  setAnswer(reviewer2, "skill:4", "other", "Explicit other.");

  // both leave skill:5 blank

  const report = reportCategoryReviewSourcePairs(worksheets, entries);

  assert.deepEqual(report.overall, {
    rowCount: 5,
    pairedCount: 2,
    agreedCount: 1,
    disputedCount: 1,
    agreementRate: 0.5,
    disagreementRate: 0.5,
    incompleteCount: 3,
    partialCount: 2,
    unreviewedCount: 1,
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 1,
    explicitOtherCount: 4,
    missingAnswerCount: 3,
  });

  // Only the two-sided disagreement (other vs security) enters disputedCategoryPairs
  assert.equal(report.disputedCategoryPairs.length, 1);
  assert.deepEqual(report.disputedCategoryPairs[0].categories, [
    "other",
    "security",
  ]);
  assert.equal(report.disputedCategoryPairs[0].listings[0].id, "skill:2");

  // No multi-source listings means comparison delta is null
  assert.deepEqual(report.comparison, {
    singleSourceDisagreementRate: 0.5,
    multiSourceDisagreementRate: null,
    disagreementRateDelta: null,
    multiSourceHigherDisagreement: null,
  });
});

test("handles incomplete multi-source combination with null rates", () => {
  const entries = [
    makeEntry({
      id: "skill:single",
      sources: { value: ["site-a"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:multi-1",
      sources: { value: ["site-a", "site-b"], origin: "stated" },
    }),
    makeEntry({
      id: "skill:multi-2",
      sources: { value: ["site-a", "site-b"], origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:single", "data-and-analysis");
  setAnswer(reviewer2, "skill:single", "data-and-analysis");
  setAnswer(reviewer1, "skill:multi-1", "security");
  // reviewer2 leaves multi-1 blank; both leave multi-2 blank

  const report = reportCategoryReviewSourcePairs(worksheets, entries);
  const multiCombo = report.bySourceCombination.find(
    (item) => item.multiSource,
  );
  assert.ok(multiCombo);
  assert.equal(multiCombo.pairedCount, 0);
  assert.equal(multiCombo.agreementRate, null);
  assert.equal(multiCombo.disagreementRate, null);
  assert.equal(multiCombo.incompleteCount, 2);
  assert.equal(multiCombo.partialCount, 1);
  assert.equal(multiCombo.unreviewedCount, 1);
  assert.equal(multiCombo.missingAnswerCount, 2);
  assert.equal(report.comparison.disagreementRateDelta, null);
  assert.equal(report.comparison.multiSourceHigherDisagreement, null);
});

test("handles empty worksheets and entries cleanly", () => {
  const worksheets = createCategoryReviewWorksheet([]);
  const report = reportCategoryReviewSourcePairs(worksheets, []);

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.equal(report.overall.rowCount, 0);
  assert.equal(report.overall.pairedCount, 0);
  assert.equal(report.overall.agreementRate, null);
  assert.equal(report.overall.disagreementRate, null);
  assert.deepEqual(report.bySourceCombination, []);
  assert.deepEqual(report.disputedCategoryPairs, []);
  assert.deepEqual(report.comparison, {
    singleSourceDisagreementRate: null,
    multiSourceDisagreementRate: null,
    disagreementRateDelta: null,
    multiSourceHigherDisagreement: null,
  });
});

test("rejects tampered categories, duplicate IDs, unknown categories, and mismatched join sets", () => {
  const entries = [makeEntry({ id: "skill:a" })];
  const valid = createCategoryReviewWorksheet(entries);

  const badCategories = structuredClone(valid);
  badCategories.categories.pop();
  assert.throws(
    () => reportCategoryReviewSourcePairs(badCategories, entries),
    /CATEGORIES/,
  );

  const wrongReviewer = structuredClone(valid);
  wrongReviewer.reviewers.reviewer2.reviewer = "reviewer-1";
  assert.throws(
    () => reportCategoryReviewSourcePairs(wrongReviewer, entries),
    /reviewer-2/,
  );

  const badCategory = structuredClone(valid);
  badCategory.reviewers.reviewer1.items[0].category = "unknown-category";
  assert.throws(
    () => reportCategoryReviewSourcePairs(badCategory, entries),
    /valid fixed category/,
  );

  const dupEntry = [makeEntry({ id: "skill:a" }), makeEntry({ id: "skill:a" })];
  assert.throws(
    () => reportCategoryReviewSourcePairs(valid, dupEntry),
    /duplicate entry IDs: skill:a/,
  );

  const dupWorksheet = structuredClone(valid);
  dupWorksheet.reviewers.reviewer1.items.push(
    structuredClone(dupWorksheet.reviewers.reviewer1.items[0]),
  );
  assert.throws(
    () => reportCategoryReviewSourcePairs(dupWorksheet, entries),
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
    () => reportCategoryReviewSourcePairs(unknownInSheet, entries),
    /unknown IDs: skill:ghost/,
  );

  const extraEntries = [
    makeEntry({ id: "skill:a" }),
    makeEntry({ id: "skill:missing" }),
  ];
  assert.throws(
    () => reportCategoryReviewSourcePairs(valid, extraEntries),
    /missing IDs: skill:missing/,
  );

  assert.throws(
    () => reportCategoryReviewSourcePairs(valid, "not-an-array"),
    /entries must be an array/,
  );
});

test("mutating the returned report does not alter inputs or CATEGORIES", () => {
  const entries = [
    makeEntry({
      id: "skill:shared",
      sources: { value: ["site-a", "site-b"], origin: "stated" },
    }),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  setAnswer(worksheets.reviewers.reviewer1, "skill:shared", "security", "r1");
  setAnswer(worksheets.reviewers.reviewer2, "skill:shared", "other", "r2");

  const entriesSnapshot = structuredClone(entries);
  const worksheetsSnapshot = structuredClone(worksheets);
  const categoriesSnapshot = [...CATEGORIES];

  const report = reportCategoryReviewSourcePairs(worksheets, entries);
  report.categories.push("custom");
  report.disputedCategoryPairs[0].listings[0].sources.push("site-c");
  report.disputedCategoryPairs[0].listings[0].reviewer1.reason = "changed";

  assert.deepEqual(CATEGORIES, categoriesSnapshot);
  assert.deepEqual(entries, entriesSnapshot);
  assert.deepEqual(worksheets, worksheetsSnapshot);
  assert.equal(
    report.bySourceCombination[0].disputedCategoryPairs[0].listings[0].reviewer1
      .reason,
    "r1",
  );
  assert.deepEqual(
    report.bySourceCombination[0].disputedCategoryPairs[0].listings[0].sources,
    ["site-a", "site-b"],
  );
});
