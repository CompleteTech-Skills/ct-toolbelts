import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCategoryOtherAgreement } from "../packages/core/src/category-other-agreement.ts";
import { reportCategoryReviewIdenticalTextCohorts } from "../packages/core/src/category-review-identical-text-cohorts.ts";
import { reportCategoryReviewSourceAgreement } from "../packages/core/src/category-review-source-agreement.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";

function makeEntry(id, name, description) {
  const entry = {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (description !== undefined) entry.description = description;
  return entry;
}

function answer(worksheet, id, category, reason = "") {
  const item = worksheet.items.find((candidate) => candidate.id === id);
  assert.ok(item, `missing worksheet item ${id}`);
  item.category = category;
  item.reason = reason;
}

test("returns empty report with null rates for empty worksheets", () => {
  const worksheets = createCategoryReviewWorksheet([]);
  const report = reportCategoryReviewIdenticalTextCohorts(worksheets);

  assert.equal(report.overall.rowCount, 0);
  assert.equal(report.overall.cohortCount, 0);
  assert.equal(report.overall.repeatedCohortCount, 0);
  assert.equal(report.overall.repeatedRowCount, 0);
  assert.equal(report.overall.agreementRate, null);
  assert.equal(report.singleRowCohorts.agreementRate, null);
  assert.equal(report.repeatedCohorts.agreementRate, null);
  assert.equal(report.cohortLevel.evaluatedCohortCount, 0);
  assert.equal(report.cohortLevel.macroAgreementRate, null);
  assert.equal(report.cohortLevel.agreementRateDelta, null);
  assert.deepEqual(report.cohorts, []);
  assert.deepEqual(report.sameReviewerConflicts, []);
  assert.equal(report.reconciliation.allReconciled, true);
});

test("separates identical names with missing, empty-string, and differing descriptions", () => {
  const entries = [
    makeEntry("skill:a", "helper", undefined),
    makeEntry("skill:b", "helper", "Alpha synthetic description."),
    makeEntry("skill:c", "helper", "Beta synthetic description."),
    makeEntry("skill:d", "helper", "Alpha synthetic description."),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  // Manually introduce an extra entry with explicit empty-string description
  // to confirm missing description stays distinct from supplied empty text.
  const emptyDescItemR1 = {
    id: "skill:e",
    name: "helper",
    description: "",
    category: "other",
    reason: "Empty description supplied.",
  };
  const emptyDescItemR2 = {
    id: "skill:e",
    name: "helper",
    description: "",
    category: "other",
    reason: "Also chose other.",
  };
  reviewer1.items.push(emptyDescItemR1);
  reviewer2.items.push(emptyDescItemR2);

  answer(reviewer1, "skill:a", "security", "Missing desc.");
  answer(reviewer2, "skill:a", "security", "Missing desc.");
  answer(reviewer1, "skill:b", "testing-and-quality", "Runs checks.");
  answer(reviewer2, "skill:b", "testing-and-quality", "Runs checks.");
  answer(reviewer1, "skill:c", "data-and-analysis", "Parses tables.");
  answer(reviewer2, "skill:c", "documents-and-files", "Reads files.");
  answer(reviewer1, "skill:d", "testing-and-quality", "Runs checks.");
  answer(reviewer2, "skill:d", "testing-and-quality", "Runs checks.");

  const report = reportCategoryReviewIdenticalTextCohorts(worksheets);
  assert.equal(report.cohorts.length, 4);

  const missingDesc = report.cohorts.find((c) => !c.hasDescription);
  assert.ok(missingDesc);
  assert.equal(Object.hasOwn(missingDesc, "description"), false);
  assert.deepEqual(missingDesc.ids, ["skill:a"]);

  const emptyStringDesc = report.cohorts.find(
    (c) => c.hasDescription && c.description === "",
  );
  assert.ok(emptyStringDesc);
  assert.equal(emptyStringDesc.description, "");
  assert.deepEqual(emptyStringDesc.ids, ["skill:e"]);

  const alphaDesc = report.cohorts.find(
    (c) => c.hasDescription && c.description === "Alpha synthetic description.",
  );
  assert.ok(alphaDesc);
  assert.equal(alphaDesc.repeated, true);
  assert.deepEqual(alphaDesc.ids, ["skill:b", "skill:d"]);

  const betaDesc = report.cohorts.find(
    (c) => c.hasDescription && c.description === "Beta synthetic description.",
  );
  assert.ok(betaDesc);
  assert.equal(betaDesc.repeated, false);
  assert.deepEqual(betaDesc.ids, ["skill:c"]);
  assert.equal(report.reconciliation.allReconciled, true);
});

test("detects repeated-text skew, same-reviewer conflicts, and ties", () => {
  const entries = [
    // Cohort 1: repeated 4 times, all agreed (skews overall rate upward)
    makeEntry("skill:dup-1", "shared-tool", "Identical synthetic copy."),
    makeEntry("skill:dup-2", "shared-tool", "Identical synthetic copy."),
    makeEntry("skill:dup-3", "shared-tool", "Identical synthetic copy."),
    makeEntry("skill:dup-4", "shared-tool", "Identical synthetic copy."),
    // Cohort 2: repeated 2 times, 1 agreed and 1 disputed (exact tie)
    // and reviewer-2 switches categories on identical text
    makeEntry("skill:tie-1", "tie-tool", "Same tie description."),
    makeEntry("skill:tie-2", "tie-tool", "Same tie description."),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  for (const id of [
    "skill:dup-1",
    "skill:dup-2",
    "skill:dup-3",
    "skill:dup-4",
  ]) {
    answer(reviewer1, id, "software-development", "Builds code.");
    answer(reviewer2, id, "software-development", "Builds code.");
  }

  answer(reviewer1, "skill:tie-1", "security", "Checks access.");
  answer(reviewer2, "skill:tie-1", "security", "Checks access.");
  answer(reviewer1, "skill:tie-2", "security", "Checks access.");
  answer(reviewer2, "skill:tie-2", "infrastructure", "Manages hosts.");

  const report = reportCategoryReviewIdenticalTextCohorts(worksheets);
  assert.equal(report.overall.rowCount, 6);
  assert.equal(report.overall.cohortCount, 2);
  assert.equal(report.overall.repeatedCohortCount, 2);
  assert.equal(report.overall.repeatedRowCount, 6);
  assert.equal(report.overall.agreedCount, 5);
  assert.equal(report.overall.disputedCount, 1);
  assert.equal(report.overall.agreementRate, 5 / 6);

  // Macro average across cohorts: (1.0 + 0.5) / 2 = 0.75
  assert.equal(report.cohortLevel.evaluatedCohortCount, 2);
  assert.equal(report.cohortLevel.agreedCohortCount, 1);
  assert.equal(report.cohortLevel.disputedCohortCount, 0);
  assert.equal(report.cohortLevel.tiedCohortCount, 1);
  assert.equal(report.cohortLevel.unanimousAgreedCohortCount, 1);
  assert.equal(report.cohortLevel.unanimousDisputedCohortCount, 0);
  assert.equal(report.cohortLevel.mixedCohortCount, 1);
  assert.equal(report.cohortLevel.macroAgreementRate, 0.75);
  assert.ok(
    Math.abs(report.cohortLevel.agreementRateDelta - (5 / 6 - 0.75)) < 1e-12,
  );

  const dupCohort = report.cohorts.find((c) => c.name === "shared-tool");
  assert.equal(dupCohort.outcome, "agreed");
  assert.equal(dupCohort.shareOfPairedRows, 4 / 6);
  assert.equal(dupCohort.inconsistency.hasSameReviewerConflict, false);

  const tieCohort = report.cohorts.find((c) => c.name === "tie-tool");
  assert.equal(tieCohort.outcome, "tied");
  assert.equal(tieCohort.agreementRate, 0.5);
  assert.equal(tieCohort.shareOfPairedRows, 2 / 6);
  assert.equal(tieCohort.inconsistency.reviewer1.hasConflict, false);
  assert.equal(tieCohort.inconsistency.reviewer2.hasConflict, true);
  assert.deepEqual(tieCohort.inconsistency.reviewer2.distinctChoices, [
    "infrastructure",
    "security",
  ]);
  assert.deepEqual(tieCohort.inconsistency.reviewer2.choiceCounts, [
    { category: "infrastructure", count: 1, ids: ["skill:tie-2"] },
    { category: "security", count: 1, ids: ["skill:tie-1"] },
  ]);

  assert.equal(report.sameReviewerConflicts.length, 1);
  assert.equal(report.sameReviewerConflicts[0].cohortId, tieCohort.cohortId);
  assert.equal(report.reconciliation.allReconciled, true);
});

test("is invariant to reordered submissions from either reviewer", () => {
  const entries = [
    makeEntry("skill:1", "alpha", "Desc A"),
    makeEntry("skill:2", "beta", "Desc B"),
    makeEntry("skill:3", "alpha", "Desc A"),
    makeEntry("skill:4", "gamma", undefined),
  ];
  const baseline = createCategoryReviewWorksheet(entries);
  answer(baseline.reviewers.reviewer1, "skill:1", "security", "r1");
  answer(baseline.reviewers.reviewer2, "skill:1", "security", "r2");
  answer(baseline.reviewers.reviewer1, "skill:2", "other", "r1");
  answer(baseline.reviewers.reviewer2, "skill:2", "communication", "r2");
  answer(baseline.reviewers.reviewer1, "skill:3", "testing-and-quality", "r1");
  answer(baseline.reviewers.reviewer2, "skill:3", "security", "r2");
  answer(baseline.reviewers.reviewer1, "skill:4", "research-and-search", "r1");

  const reordered = structuredClone(baseline);
  reordered.reviewers.reviewer1.items.reverse();
  reordered.reviewers.reviewer2.items = [
    reordered.reviewers.reviewer2.items[2],
    reordered.reviewers.reviewer2.items[0],
    reordered.reviewers.reviewer2.items[3],
    reordered.reviewers.reviewer2.items[1],
  ];

  assert.deepEqual(
    reportCategoryReviewIdenticalTextCohorts(reordered),
    reportCategoryReviewIdenticalTextCohorts(baseline),
  );
});

test("keeps unfilled choices separate from other and reconciles with existing agreement reports", () => {
  const entries = [
    makeEntry("skill:1", "same", "Shared copy."),
    makeEntry("skill:2", "same", "Shared copy."),
    makeEntry("skill:3", "same", "Shared copy."),
    makeEntry("skill:4", "unique", "Unique copy."),
    makeEntry("skill:5", "unreviewed", "Unreviewed copy."),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  // skill:1: both explicit "other"
  answer(reviewer1, "skill:1", "other", "Fits nowhere.");
  answer(reviewer2, "skill:1", "other", "No fixed label.");
  // skill:2: reviewer1 explicit "other", reviewer2 left unfilled ""
  answer(reviewer1, "skill:2", "other", "No fit.");
  // skill:3: reviewer1 unfilled "", reviewer2 filled "security"
  answer(reviewer2, "skill:3", "security", "Checks secrets.");
  // skill:4: agreed specific category
  answer(reviewer1, "skill:4", "writing-and-content", "Edits docs.");
  answer(reviewer2, "skill:4", "writing-and-content", "Edits docs.");
  // skill:5: neither filled

  const report = reportCategoryReviewIdenticalTextCohorts(worksheets);
  const otherReport = analyzeCategoryOtherAgreement(worksheets);
  const sourceReport = reportCategoryReviewSourceAgreement(worksheets, entries);

  // Reconcile row counts with analyzeCategoryOtherAgreement
  assert.equal(report.overall.rowCount, otherReport.listingCount);
  assert.equal(
    report.overall.pairedCount,
    otherReport.overallAgreement.denominator,
  );
  assert.equal(
    report.overall.agreedCount,
    otherReport.overallAgreement.agreedCount,
  );
  assert.equal(report.overall.agreementRate, otherReport.overallAgreement.rate);
  assert.equal(report.overall.bothOtherCount, otherReport.bothOtherCount);
  assert.equal(
    report.overall.reviewer1OnlyCount,
    otherReport.incomplete.reviewer1OnlyCount,
  );
  assert.equal(
    report.overall.reviewer2OnlyCount,
    otherReport.incomplete.reviewer2OnlyCount,
  );
  assert.equal(
    report.overall.unreviewedCount,
    otherReport.incomplete.neitherCount,
  );
  assert.equal(
    report.overall.incompleteCount,
    otherReport.incomplete.totalCount,
  );

  // Reconcile row counts with reportCategoryReviewSourceAgreement
  assert.equal(report.overall.rowCount, sourceReport.overall.rowCount);
  assert.equal(report.overall.pairedCount, sourceReport.overall.pairedCount);
  assert.equal(report.overall.agreedCount, sourceReport.overall.agreedCount);
  assert.equal(
    report.overall.disputedCount,
    sourceReport.overall.disputedCount,
  );
  assert.equal(
    report.overall.incompleteCount,
    sourceReport.overall.incompleteCount,
  );
  assert.equal(report.overall.partialCount, sourceReport.overall.partialCount);
  assert.equal(
    report.overall.unreviewedCount,
    sourceReport.overall.unreviewedCount,
  );
  assert.equal(
    report.overall.explicitOtherCount,
    sourceReport.overall.explicitOtherCount,
  );
  assert.equal(
    report.overall.missingJudgmentCount,
    sourceReport.overall.missingJudgmentCount,
  );

  // Unfilled "" is kept separate from explicit "other" in consistency analysis
  const sameCohort = report.cohorts.find((c) => c.name === "same");
  assert.deepEqual(sameCohort.inconsistency.reviewer1.distinctChoices, [
    "other",
  ]);
  assert.deepEqual(sameCohort.inconsistency.reviewer1.unfilledIds, ["skill:3"]);
  assert.equal(sameCohort.inconsistency.reviewer1.hasConflict, false);
  assert.deepEqual(sameCohort.inconsistency.reviewer2.distinctChoices, [
    "other",
    "security",
  ]);
  assert.deepEqual(sameCohort.inconsistency.reviewer2.unfilledIds, ["skill:2"]);
  assert.equal(sameCohort.inconsistency.reviewer2.hasConflict, true);
  assert.equal(report.reconciliation.allReconciled, true);
});

test("rejects invalid worksheets without mutating inputs", () => {
  const entries = [makeEntry("skill:a", "alpha", "Description.")];
  const worksheets = createCategoryReviewWorksheet(entries);
  const snapshot = structuredClone(worksheets);

  const missingR2 = structuredClone(worksheets);
  missingR2.reviewers.reviewer2.items = [];
  assert.throws(
    () => reportCategoryReviewIdenticalTextCohorts(missingR2),
    /reviewer2 is missing IDs: skill:a/,
  );

  const mismatchedText = structuredClone(worksheets);
  mismatchedText.reviewers.reviewer2.items[0].description = "Different.";
  assert.throws(
    () => reportCategoryReviewIdenticalTextCohorts(mismatchedText),
    /visible text mismatch between reviewers for listing ID skill:a/,
  );

  const missingVsEmpty = structuredClone(worksheets);
  delete missingVsEmpty.reviewers.reviewer1.items[0].description;
  missingVsEmpty.reviewers.reviewer2.items[0].description = "";
  assert.throws(
    () => reportCategoryReviewIdenticalTextCohorts(missingVsEmpty),
    /visible text mismatch between reviewers for listing ID skill:a/,
  );

  const duplicateId = structuredClone(worksheets);
  duplicateId.reviewers.reviewer1.items.push(
    structuredClone(duplicateId.reviewers.reviewer1.items[0]),
  );
  assert.throws(
    () => reportCategoryReviewIdenticalTextCohorts(duplicateId),
    /duplicate IDs: skill:a/,
  );

  const invalidCategory = structuredClone(worksheets);
  invalidCategory.reviewers.reviewer1.items[0].category = "not-a-category";
  assert.throws(
    () => reportCategoryReviewIdenticalTextCohorts(invalidCategory),
    /valid fixed category/,
  );

  assert.throws(
    () => reportCategoryReviewIdenticalTextCohorts({ ...worksheets, extra: 1 }),
    /unknown key extra/,
  );

  assert.deepEqual(worksheets, snapshot);
});
