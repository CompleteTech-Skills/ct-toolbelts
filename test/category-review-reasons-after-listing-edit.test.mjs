import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { reportCategoryReviewReasonCoverage } from "../packages/core/src/category-review-reason-coverage.ts";

function worksheets(first, second) {
  return {
    categories: [...CATEGORIES],
    reviewers: {
      reviewer1: {
        reviewer: "reviewer-1",
        categories: [...CATEGORIES],
        items: first,
      },
      reviewer2: {
        reviewer: "reviewer-2",
        categories: [...CATEGORIES],
        items: second,
      },
    },
  };
}

function answer(listing, category = "", reason = "") {
  return { ...listing, category, reason };
}

const chart = { id: "chart", name: "Chart", description: "Plot sales." };
const draft = { id: "draft", name: "Draft", description: "Write a reply." };
const files = { id: "files", name: "Files" };
const notes = { id: "notes", name: "Notes" };

function checkTotals(report, uniquePairs, agreedCount, reasonCoverage) {
  const disputedCount =
    reasonCoverage.withTwoReasons +
    reasonCoverage.withOneReason +
    reasonCoverage.withNoReasons;
  const pairedCount = agreedCount + disputedCount;
  assert.deepEqual(report.agreement, {
    pairedCount,
    agreedCount,
    disputedCount,
    incompleteCount: 0,
    partiallyAssignedCount: 0,
    unassignedCount: 0,
    agreementRate: pairedCount === 0 ? null : agreedCount / pairedCount,
  });
  assert.deepEqual(report.reasonCoverage, reasonCoverage);
  assert.equal(report.disagreements.length, disputedCount);
  assert.equal(pairedCount + report.needsFreshReview.length, uniquePairs);
}

test("only matching listings contribute to agreement and reasons on reordered sheets", () => {
  const first = [
    answer(files, "documents-and-files"),
    answer(chart, "data-and-analysis", "Compares sales."),
    answer(notes, "writing-and-content", "  "),
    answer(draft, "communication", ""),
  ];
  const second = [
    answer(draft, "writing-and-content", "\t"),
    answer(notes, "documents-and-files", "Organizes notes."),
    answer(files, "documents-and-files"),
    answer(chart, "design-and-media", "Draws charts."),
  ];
  const pair = worksheets(first, second);
  const original = reportCategoryReviewReasonCoverage(pair);

  second[2].name = "Folders";
  second[3].description = "Plot expenses.";
  delete first[3].description;
  const snapshot = structuredClone(pair);
  const edited = reportCategoryReviewReasonCoverage(pair);
  assert.deepEqual(pair, snapshot);
  checkTotals(edited, 4, 0, {
    withTwoReasons: 0,
    withOneReason: 1,
    withNoReasons: 0,
  });
  assert.deepEqual(edited.needsFreshReview, [
    { id: "chart", reviewer1Index: 1, reviewer2Index: 3 },
    { id: "draft", reviewer1Index: 3, reviewer2Index: 0 },
    { id: "files", reviewer1Index: 0, reviewer2Index: 2 },
  ]);
  assert.deepEqual(edited.disagreements, [
    {
      id: "notes",
      reviewer1: {
        index: 2,
        name: "Notes",
        category: "writing-and-content",
        reason: "  ",
      },
      reviewer2: {
        index: 1,
        name: "Notes",
        category: "documents-and-files",
        reason: "Organizes notes.",
      },
      reasonCount: 1,
    },
  ]);
  assert.deepEqual(edited.identities, original.identities);

  second[2].name = files.name;
  second[3].description = chart.description;
  first[3].description = draft.description;
  checkTotals(original, 4, 1, {
    withTwoReasons: 1,
    withOneReason: 1,
    withNoReasons: 1,
  });
  assert.deepEqual(original.needsFreshReview, []);
  assert.deepEqual(reportCategoryReviewReasonCoverage(pair), original);
});

const noReasons = { withTwoReasons: 0, withOneReason: 0, withNoReasons: 0 };

test("exact text and description presence take priority even over incomplete answers", () => {
  const pair = worksheets(
    [answer(notes), answer(files, "other"), answer(chart, "other")],
    [
      answer({ ...notes, description: "" }),
      answer({ ...files, name: "files" }),
      answer({ ...chart, description: "Plot sales. " }, "other"),
    ],
  );
  const report = reportCategoryReviewReasonCoverage(pair);
  checkTotals(report, 3, 0, noReasons);
  assert.deepEqual(report.needsFreshReview, [
    { id: "chart", reviewer1Index: 2, reviewer2Index: 2 },
    { id: "files", reviewer1Index: 1, reviewer2Index: 1 },
    { id: "notes", reviewer1Index: 0, reviewer2Index: 0 },
  ]);
  const empty = reportCategoryReviewReasonCoverage(worksheets([], []));
  checkTotals(empty, 0, 0, noReasons);
  assert.deepEqual(empty.needsFreshReview, []);
});

test("missing and repeated IDs stay separate from listing edits", () => {
  const pair = worksheets(
    [answer(chart), answer(chart), answer(draft), answer(files)],
    [
      answer({ ...chart, name: "Changed" }),
      answer({ ...draft, description: "Changed" }),
      answer(draft),
      answer(notes),
    ],
  );
  const report = reportCategoryReviewReasonCoverage(pair);
  assert.deepEqual(report.identities, {
    missingFromReviewer1: ["notes"],
    missingFromReviewer2: ["files"],
    repeatedByReviewer1: ["chart"],
    repeatedByReviewer2: ["draft"],
  });
  assert.deepEqual(report.needsFreshReview, []);
  checkTotals(report, 0, 0, noReasons);
});
