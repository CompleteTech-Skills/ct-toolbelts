import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { summarizeCategoryReviewSampleOverlap } from "../packages/core/src/category-review-sample-overlap.ts";

function makeItem(id, name, category = "", reason = "", description) {
  const item = { id, name, category, reason };
  if (description !== undefined) {
    item.description = description;
  }
  return item;
}

function makeWorksheet(reviewer, items) {
  return {
    reviewer,
    categories: [...CATEGORIES],
    items,
  };
}

test("distinguishes partial returns with identical headline agreement but different sample coverage", () => {
  const lowCoverage = summarizeCategoryReviewSampleOverlap(
    makeWorksheet("reviewer-1", [
      makeItem("skill:fx/1", "item-1", "security", "Checks signatures.", "A"),
      makeItem("skill:fx/2", "item-2", "security", "Audits config.", "B"),
      makeItem("skill:fx/3", "item-3", "data-and-analysis", "", "C"),
      makeItem("skill:fx/4", "item-4", "testing-and-quality", "", "D"),
      makeItem("skill:fx/5", "item-5", "other", "Unclear fit.", "E"),
      makeItem("skill:fx/6", "item-6", "", "", "F"),
      makeItem("skill:fx/7", "item-7", "infrastructure", "", "G"),
      makeItem("skill:fx/8", "item-8", "communication", "", "H"),
      makeItem("skill:fx/9", "item-9", "security", "", "I"),
      makeItem("skill:fx/10", "item-10", "security", "", "J"),
    ]),
    makeWorksheet("reviewer-2", [
      makeItem("skill:fx/1", "item-1", "security", "Checks signatures.", "A"),
      makeItem("skill:fx/2", "item-2", "security", "Audits config.", "B"),
      makeItem("skill:fx/3", "item-3", "", "", "C"),
      makeItem("skill:fx/4", "item-4", "", "", "D"),
      makeItem("skill:fx/5", "item-5", "", "", "E"),
      makeItem("skill:fx/6", "item-6", "security", "", "F"),
      makeItem("skill:fx/7", "item-7", "", "", "G"),
      makeItem("skill:fx/8", "item-8", "", "", "H"),
      makeItem("skill:fx/9", "item-9", "", "", "I"),
      makeItem("skill:fx/10", "item-10", "", "", "J"),
    ]),
  );

  const highCoverage = summarizeCategoryReviewSampleOverlap(
    makeWorksheet("reviewer-1", [
      makeItem("skill:fx/1", "item-1", "security", "", "A"),
      makeItem("skill:fx/2", "item-2", "security", "", "B"),
      makeItem("skill:fx/3", "item-3", "security", "", "C"),
      makeItem("skill:fx/4", "item-4", "security", "", "D"),
      makeItem("skill:fx/5", "item-5", "security", "", "E"),
      makeItem("skill:fx/6", "item-6", "security", "", "F"),
      makeItem("skill:fx/7", "item-7", "security", "", "G"),
      makeItem("skill:fx/8", "item-8", "security", "", "H"),
      makeItem("skill:fx/9", "item-9", "security", "", "I"),
      makeItem("skill:fx/10", "item-10", "security", "", "J"),
    ]),
    makeWorksheet("reviewer-2", [
      makeItem("skill:fx/1", "item-1", "security", "", "A"),
      makeItem("skill:fx/2", "item-2", "security", "", "B"),
      makeItem("skill:fx/3", "item-3", "security", "", "C"),
      makeItem("skill:fx/4", "item-4", "security", "", "D"),
      makeItem("skill:fx/5", "item-5", "security", "", "E"),
      makeItem("skill:fx/6", "item-6", "security", "", "F"),
      makeItem("skill:fx/7", "item-7", "security", "", "G"),
      makeItem("skill:fx/8", "item-8", "security", "", "H"),
      makeItem("skill:fx/9", "item-9", "", "", "I"),
      makeItem("skill:fx/10", "item-10", "", "", "J"),
    ]),
  );

  assert.equal(lowCoverage.agreement.agreementRate, 1);
  assert.equal(highCoverage.agreement.agreementRate, 1);
  assert.equal(lowCoverage.agreement.eligibleCount, 2);
  assert.equal(highCoverage.agreement.eligibleCount, 8);
  assert.equal(lowCoverage.agreement.sampleCoverageRate, 0.2);
  assert.equal(highCoverage.agreement.sampleCoverageRate, 0.8);

  assert.deepEqual(lowCoverage.byCategory, [
    {
      category: "security",
      chosenByEitherCount: 2,
      agreedCount: 2,
      disagreedCount: 0,
      agreementRate: 1,
      sampleFraction: 0.2,
      reviewer1Count: 2,
      reviewer2Count: 2,
      listingIds: ["skill:fx/1", "skill:fx/2"],
    },
  ]);
  assert.deepEqual(highCoverage.byCategory[0].sampleFraction, 0.8);
  assert.equal(highCoverage.byCategory[0].chosenByEitherCount, 8);
});

test("is invariant to swapped reviewer worksheet order and reordered sheets", () => {
  const sheet1 = makeWorksheet("reviewer-1", [
    makeItem(
      "skill:fx/b",
      "shared-name",
      "other",
      "  Keep leading spaces & CRLF\r\nline 2  ",
      "Desc B",
    ),
    makeItem(
      "skill:fx/a",
      "shared-name",
      "security",
      "Checks access.",
      "Desc A",
    ),
    makeItem("skill:fx/c", "only-one", "infrastructure", "", "Desc C"),
  ]);
  const sheet2 = makeWorksheet("reviewer-2", [
    makeItem(
      "skill:fx/a",
      "shared-name",
      "security",
      "Checks access.",
      "Desc A",
    ),
    makeItem(
      "skill:fx/b",
      "shared-name",
      "testing-and-quality",
      "Runs synthetic checks.\nSecond line.",
      "Desc B",
    ),
    makeItem("skill:fx/d", "only-two", "communication", "", "Desc D"),
  ]);

  const forward = summarizeCategoryReviewSampleOverlap(sheet1, sheet2);
  const swapped = summarizeCategoryReviewSampleOverlap(sheet2, sheet1);
  const reordered = summarizeCategoryReviewSampleOverlap(
    makeWorksheet("reviewer-2", [...sheet2.items].reverse()),
    makeWorksheet("reviewer-1", [...sheet1.items].reverse()),
  );

  assert.deepEqual(swapped, forward);
  assert.deepEqual(reordered, forward);
  assert.equal(forward.agreement.originalSampleCount, 4);
  assert.equal(forward.agreement.eligibleCount, 2);
  assert.equal(forward.agreement.agreedCount, 1);
  assert.equal(forward.agreement.disagreedCount, 1);
  assert.equal(forward.agreement.agreementRate, 0.5);
  assert.deepEqual(forward.disagreements, [
    {
      id: "skill:fx/b",
      name: "shared-name",
      description: "Desc B",
      reviewer1: {
        category: "other",
        reason: "  Keep leading spaces & CRLF\r\nline 2  ",
      },
      reviewer2: {
        category: "testing-and-quality",
        reason: "Runs synthetic checks.\nSecond line.",
      },
    },
  ]);
});

test("splits exclusions into changed prompt, missing counterpart, blank on either side, and ambiguous duplicates", () => {
  const sheet1 = makeWorksheet("reviewer-1", [
    makeItem("skill:fx/renamed", "old-name", "security", "", "Same desc"),
    makeItem("skill:fx/desc-edit", "same-name", "security", "", "Old desc"),
    makeItem("skill:fx/desc-drop", "same-name", "security", "", "Has desc"),
    makeItem("skill:fx/missing-r2", "missing-r2", "security", "", "Only r1"),
    makeItem(
      "skill:fx/blank-r1",
      "blank-r1",
      "",
      "Abstained here.",
      "Blank r1",
    ),
    makeItem(
      "skill:fx/blank-r2",
      "blank-r2",
      "other",
      "Explicit other.",
      "Blank r2",
    ),
    makeItem("skill:fx/blank-both", "blank-both", "", "", "Blank both"),
    makeItem("skill:fx/dup-r1", "dup-r1", "security", "", "Dup"),
    makeItem("skill:fx/dup-r1", "dup-r1", "other", "", "Dup"),
    makeItem("skill:fx/eligible", "ok", "other", "Explicit other.", "Match"),
  ]);
  const sheet2 = makeWorksheet("reviewer-2", [
    makeItem("skill:fx/renamed", "new-name", "security", "", "Same desc"),
    makeItem("skill:fx/desc-edit", "same-name", "security", "", "New desc"),
    makeItem("skill:fx/desc-drop", "same-name", "security", ""),
    makeItem("skill:fx/missing-r1", "missing-r1", "security", "", "Only r2"),
    makeItem(
      "skill:fx/blank-r1",
      "blank-r1",
      "other",
      "Explicit other.",
      "Blank r1",
    ),
    makeItem("skill:fx/blank-r2", "blank-r2", "", "", "Blank r2"),
    makeItem("skill:fx/blank-both", "blank-both", "", "", "Blank both"),
    makeItem("skill:fx/dup-r1", "dup-r1", "security", "", "Dup"),
    makeItem(
      "skill:fx/eligible",
      "ok",
      "other",
      "Both explicit other.",
      "Match",
    ),
  ]);

  const report = summarizeCategoryReviewSampleOverlap(sheet1, sheet2);

  assert.equal(report.agreement.originalSampleCount, 10);
  assert.equal(report.agreement.eligibleCount, 1);
  assert.equal(report.agreement.excludedCount, 9);
  assert.equal(report.agreement.agreedCount, 1);
  assert.equal(report.agreement.disagreedCount, 0);
  assert.equal(report.agreement.agreementRate, 1);
  assert.equal(report.agreement.sampleCoverageRate, 0.1);

  assert.deepEqual(
    report.exclusions.changedPrompt.map((entry) => ({
      id: entry.id,
      fields: entry.changedFields,
    })),
    [
      { id: "skill:fx/desc-drop", fields: ["description"] },
      { id: "skill:fx/desc-edit", fields: ["description"] },
      { id: "skill:fx/renamed", fields: ["name"] },
    ],
  );
  assert.deepEqual(report.exclusions.missingCounterpart, [
    { id: "skill:fx/missing-r1", missingReviewer: "reviewer-1" },
    { id: "skill:fx/missing-r2", missingReviewer: "reviewer-2" },
  ]);
  assert.deepEqual(report.exclusions.blankOnEitherSide, [
    {
      id: "skill:fx/blank-both",
      reviewer1Category: "",
      reviewer2Category: "",
      reviewer1Reason: "",
      reviewer2Reason: "",
      abstainingReviewers: ["reviewer-1", "reviewer-2"],
      explicitOtherReviewers: [],
    },
    {
      id: "skill:fx/blank-r1",
      reviewer1Category: "",
      reviewer2Category: "other",
      reviewer1Reason: "Abstained here.",
      reviewer2Reason: "Explicit other.",
      abstainingReviewers: ["reviewer-1"],
      explicitOtherReviewers: ["reviewer-2"],
    },
    {
      id: "skill:fx/blank-r2",
      reviewer1Category: "other",
      reviewer2Category: "",
      reviewer1Reason: "Explicit other.",
      reviewer2Reason: "",
      abstainingReviewers: ["reviewer-2"],
      explicitOtherReviewers: ["reviewer-1"],
    },
  ]);
  assert.deepEqual(report.exclusions.ambiguousDuplicates, [
    { id: "skill:fx/dup-r1", reviewer1Count: 2, reviewer2Count: 1 },
  ]);

  assert.deepEqual(report.otherVsAbstention, {
    eligibleBothOtherCount: 1,
    eligibleOneOtherCount: 0,
    excludedBlankWithOtherCount: 2,
    excludedBlankBothCount: 1,
    excludedBlankWithSpecificCount: 0,
  });
  assert.deepEqual(report.byCategory, [
    {
      category: "other",
      chosenByEitherCount: 1,
      agreedCount: 1,
      disagreedCount: 0,
      agreementRate: 1,
      sampleFraction: 0.1,
      reviewer1Count: 1,
      reviewer2Count: 1,
      listingIds: ["skill:fx/eligible"],
    },
  ]);
});

test("reports null rates for empty samples or zero eligible overlap", () => {
  const empty = summarizeCategoryReviewSampleOverlap(
    makeWorksheet("reviewer-1", []),
    makeWorksheet("reviewer-2", []),
  );
  assert.deepEqual(empty.agreement, {
    originalSampleCount: 0,
    eligibleCount: 0,
    excludedCount: 0,
    agreedCount: 0,
    disagreedCount: 0,
    agreementRate: null,
    sampleCoverageRate: null,
  });
  assert.deepEqual(empty.byCategory, []);
  assert.deepEqual(empty.disagreements, []);

  const zeroEligible = summarizeCategoryReviewSampleOverlap(
    makeWorksheet("reviewer-1", [makeItem("skill:fx/1", "one", "other", "")]),
    makeWorksheet("reviewer-2", [makeItem("skill:fx/1", "one", "", "")]),
  );
  assert.equal(zeroEligible.agreement.originalSampleCount, 1);
  assert.equal(zeroEligible.agreement.eligibleCount, 0);
  assert.equal(zeroEligible.agreement.agreementRate, null);
  assert.equal(zeroEligible.agreement.sampleCoverageRate, 0);
  assert.deepEqual(zeroEligible.byCategory, []);
});

test("rejects invalid worksheets, duplicate reviewer labels, and leaves inputs untouched", () => {
  const sheet1 = makeWorksheet("reviewer-1", [
    makeItem("skill:fx/1", "one", "security", "r1", "D1"),
  ]);
  const sheet2 = makeWorksheet("reviewer-2", [
    makeItem("skill:fx/1", "one", "other", "r2", "D1"),
  ]);
  const snapshot1 = structuredClone(sheet1);
  const snapshot2 = structuredClone(sheet2);

  summarizeCategoryReviewSampleOverlap(sheet1, sheet2);
  assert.deepEqual(sheet1, snapshot1);
  assert.deepEqual(sheet2, snapshot2);

  assert.throws(
    () => summarizeCategoryReviewSampleOverlap(sheet1, structuredClone(sheet1)),
    /distinct reviewers/,
  );
  assert.throws(
    () =>
      summarizeCategoryReviewSampleOverlap({ ...sheet1, extra: true }, sheet2),
    /unknown key/,
  );
  assert.throws(
    () =>
      summarizeCategoryReviewSampleOverlap(
        makeWorksheet("reviewer-1", [
          makeItem("skill:fx/1", "one", "not-a-category", ""),
        ]),
        sheet2,
      ),
    /category/,
  );
});
