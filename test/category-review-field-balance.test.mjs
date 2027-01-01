import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategoryReviewFieldBalance } from "../packages/core/src/category-review-field-balance.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skill:synthetic/example",
    name: "synthetic-entry",
    description: "Synthetic fixture for offline balance checks.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["source-a"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function setAnswer(worksheet, id, category, reason = "") {
  const item = worksheet.items.find((entry) => entry.id === id);
  assert.ok(item, `missing worksheet item ${id}`);
  item.category = category;
  item.reason = reason;
}

test("skewed completion shows overall agreement hiding an unreviewed group", () => {
  const entries = [
    makeEntry({
      id: "skill:s/both-1",
      name: "both-1",
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [{ verb: "run", object: "a synthetic test suite" }],
        origin: "stated",
      },
    }),
    makeEntry({
      id: "skill:s/both-2",
      name: "both-2",
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "scan", object: "synthetic packages" }],
        origin: "stated",
      },
    }),
    makeEntry({
      id: "skill:s/cat-only-1",
      name: "cat-only-1",
      category: { value: "documents-and-files", origin: "stated" },
      tasks: {
        value: [{ verb: "convert", object: "a synthetic file" }],
        origin: "worked-out",
      },
    }),
    makeEntry({
      id: "skill:s/tasks-only-1",
      name: "tasks-only-1",
      category: { value: "infrastructure", origin: "worked-out" },
      tasks: {
        value: [{ verb: "deploy", object: "a synthetic service" }],
        origin: "stated",
      },
    }),
    makeEntry({
      id: "skill:s/neither-1",
      name: "neither-1",
    }),
    makeEntry({
      id: "skill:s/neither-2",
      name: "neither-2",
      category: { value: "communication", origin: "worked-out" },
      tasks: {
        value: [{ verb: "draft", object: "a synthetic reply" }],
        origin: "worked-out",
      },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  // Double-rate and agree on both bothStated items -> 100% overall agreement.
  setAnswer(reviewer1, "skill:s/both-1", "testing-and-quality");
  setAnswer(reviewer2, "skill:s/both-1", "testing-and-quality");
  setAnswer(reviewer1, "skill:s/both-2", "security");
  setAnswer(reviewer2, "skill:s/both-2", "security");

  // Single-rate cat-only-1 and leave tasks-only-1 double-rated with disagreement.
  setAnswer(reviewer1, "skill:s/cat-only-1", "documents-and-files");
  setAnswer(reviewer1, "skill:s/tasks-only-1", "infrastructure");
  setAnswer(
    reviewer2,
    "skill:s/tasks-only-1",
    "software-development",
    "Builds tooling rather than operating hosts.",
  );

  // Leave neitherStated completely unrated (neither-1 and neither-2).
  const report = reportCategoryReviewFieldBalance(worksheets, entries);

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.equal(report.overall.eligibleCount, 6);
  assert.equal(report.overall.doubleRatedCount, 3);
  assert.equal(report.overall.singleRatedCount, 1);
  assert.equal(report.overall.reviewer1OnlyCount, 1);
  assert.equal(report.overall.reviewer2OnlyCount, 0);
  assert.equal(report.overall.unratedCount, 2);
  assert.equal(report.overall.agreedCount, 2);
  assert.equal(report.overall.disagreedCount, 1);
  assert.equal(report.overall.doubleRatedRate, 0.5);
  assert.equal(report.overall.agreementRate, 2 / 3);

  // Worked-out values stay distinct from stated and missing values.
  assert.equal(report.byStatedCategory.stated.eligibleCount, 3);
  assert.equal(report.byStatedCategory.workedOut.eligibleCount, 2);
  assert.equal(report.byStatedCategory.missing.eligibleCount, 1);
  assert.equal(report.byStatedTasks.stated.eligibleCount, 3);
  assert.equal(report.byStatedTasks.workedOut.eligibleCount, 2);
  assert.equal(report.byStatedTasks.missing.eligibleCount, 1);

  assert.equal(report.byPresence.bothStated.agreementRate, 1);
  assert.equal(report.byPresence.bothStated.doubleRatedCount, 2);

  assert.equal(report.byPresence.statedCategoryOnly.eligibleCount, 1);
  assert.equal(report.byPresence.statedCategoryOnly.doubleRatedCount, 0);
  assert.equal(report.byPresence.statedCategoryOnly.singleRatedCount, 1);
  assert.equal(report.byPresence.statedCategoryOnly.workedOutTasksCount, 1);
  assert.equal(report.byPresence.statedCategoryOnly.agreementRate, null);

  assert.equal(report.byPresence.statedTasksOnly.eligibleCount, 1);
  assert.equal(report.byPresence.statedTasksOnly.doubleRatedCount, 1);
  assert.equal(report.byPresence.statedTasksOnly.agreedCount, 0);
  assert.equal(report.byPresence.statedTasksOnly.disagreedCount, 1);
  assert.equal(report.byPresence.statedTasksOnly.workedOutCategoryCount, 1);
  assert.equal(report.byPresence.statedTasksOnly.agreementRate, 0);

  assert.equal(report.byPresence.neitherStated.eligibleCount, 2);
  assert.equal(report.byPresence.neitherStated.unratedCount, 2);
  assert.equal(report.byPresence.neitherStated.doubleRatedCount, 0);
  assert.equal(report.byPresence.neitherStated.workedOutCategoryCount, 1);
  assert.equal(report.byPresence.neitherStated.workedOutTasksCount, 1);
  assert.equal(report.byPresence.neitherStated.missingCategoryCount, 1);
  assert.equal(report.byPresence.neitherStated.missingTasksCount, 1);
  assert.equal(report.byPresence.neitherStated.agreementRate, null);

  assert.deepEqual(report.unreviewedPresenceGroups, [
    "statedCategoryOnly",
    "neitherStated",
  ]);
});

test("keeps a stated other category distinct from missing and worked-out", () => {
  const entries = [
    makeEntry({
      id: "skill:other/stated",
      name: "stated-other",
      category: { value: "other", origin: "stated" },
    }),
    makeEntry({
      id: "skill:other/missing",
      name: "missing-cat",
    }),
    makeEntry({
      id: "skill:other/worked",
      name: "worked-other",
      category: { value: "other", origin: "worked-out" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:other/stated", "other");
  setAnswer(reviewer2, "skill:other/stated", "other");
  setAnswer(reviewer1, "skill:other/worked", "other");
  setAnswer(reviewer2, "skill:other/worked", "research-and-search");

  const report = reportCategoryReviewFieldBalance(worksheets, entries);

  assert.equal(report.byStatedCategory.stated.eligibleCount, 1);
  assert.equal(report.byStatedCategory.stated.statedOtherCategoryCount, 1);
  assert.equal(report.byStatedCategory.stated.agreedCount, 1);
  assert.equal(report.byStatedCategory.stated.explicitOtherAnswerCount, 1);

  assert.equal(report.byStatedCategory.workedOut.eligibleCount, 1);
  assert.equal(report.byStatedCategory.workedOut.statedOtherCategoryCount, 0);
  assert.equal(report.byStatedCategory.workedOut.disagreedCount, 1);
  assert.equal(report.byStatedCategory.workedOut.explicitOtherAnswerCount, 1);

  assert.equal(report.byStatedCategory.missing.eligibleCount, 1);
  assert.equal(report.byStatedCategory.missing.unratedCount, 1);
  assert.equal(report.byStatedCategory.missing.statedOtherCategoryCount, 0);

  assert.deepEqual(report.byPresence.statedCategoryOnly.listingIds, [
    "skill:other/stated",
  ]);
  assert.equal(report.listings[1].statedCategoryIsOther, true);
  assert.equal(report.listings[2].statedCategoryIsOther, false);
});

test("produces identical reports when entries and worksheets are reordered", () => {
  const entries = [
    makeEntry({
      id: "skill:z/one",
      name: "z-one",
      category: { value: "security", origin: "stated" },
    }),
    makeEntry({
      id: "skill:a/two",
      name: "a-two",
      tasks: {
        value: [{ verb: "index", object: "synthetic docs" }],
        origin: "stated",
      },
    }),
    makeEntry({
      id: "skill:m/three",
      name: "m-three",
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  setAnswer(worksheets.reviewers.reviewer1, "skill:z/one", "security");
  setAnswer(worksheets.reviewers.reviewer2, "skill:z/one", "security");
  setAnswer(
    worksheets.reviewers.reviewer1,
    "skill:a/two",
    "research-and-search",
  );
  setAnswer(
    worksheets.reviewers.reviewer2,
    "skill:a/two",
    "documents-and-files",
  );

  const baseline = reportCategoryReviewFieldBalance(worksheets, entries);

  const reorderedEntries = [...entries].reverse();
  const reorderedWorksheets = {
    categories: [...worksheets.categories],
    reviewers: {
      reviewer1: {
        ...worksheets.reviewers.reviewer1,
        items: [...worksheets.reviewers.reviewer1.items].reverse(),
      },
      reviewer2: {
        ...worksheets.reviewers.reviewer2,
        items: [
          worksheets.reviewers.reviewer2.items[1],
          worksheets.reviewers.reviewer2.items[2],
          worksheets.reviewers.reviewer2.items[0],
        ],
      },
    },
  };

  const reordered = reportCategoryReviewFieldBalance(
    reorderedWorksheets,
    reorderedEntries,
  );
  assert.deepEqual(reordered, baseline);
});

test("keeps reviewer worksheets blind by rejecting non-blind metadata fields", () => {
  const entries = [
    makeEntry({
      id: "skill:blind/1",
      name: "blind-one",
      category: { value: "security", origin: "stated" },
    }),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  worksheets.reviewers.reviewer1.items[0].origin = "stated";

  assert.throws(
    () => reportCategoryReviewFieldBalance(worksheets, entries),
    /unknown key origin/,
  );
});

test("flags missing, unknown, and duplicate IDs before comparing", () => {
  const entries = [
    makeEntry({ id: "skill:dup/1", name: "one" }),
    makeEntry({ id: "skill:dup/2", name: "two" }),
  ];

  // Duplicate entry ID
  assert.throws(() => {
    const ws = createCategoryReviewWorksheet([entries[0]]);
    reportCategoryReviewFieldBalance(ws, [entries[0], entries[0]]);
  }, /duplicate entry IDs: skill:dup\/1/);

  // Duplicate worksheet ID
  assert.throws(() => {
    const ws = createCategoryReviewWorksheet(entries);
    ws.reviewers.reviewer1.items.push({
      ...ws.reviewers.reviewer1.items[0],
    });
    reportCategoryReviewFieldBalance(ws, entries);
  }, /reviewer1\.items has duplicate IDs: skill:dup\/1/);

  // Unknown worksheet ID
  assert.throws(() => {
    const ws = createCategoryReviewWorksheet(entries);
    ws.reviewers.reviewer2.items.push({
      id: "skill:extra/9",
      name: "extra",
      category: "other",
      reason: "",
    });
    reportCategoryReviewFieldBalance(ws, entries);
  }, /reviewer2 has unknown IDs: skill:extra\/9/);

  // Missing worksheet ID
  assert.throws(() => {
    const ws = createCategoryReviewWorksheet(entries);
    ws.reviewers.reviewer1.items.pop();
    reportCategoryReviewFieldBalance(ws, entries);
  }, /reviewer1 is missing IDs: skill:dup\/2/);
});

test("handles an empty sample without mutating inputs", () => {
  const entries = [];
  const worksheets = createCategoryReviewWorksheet(entries);
  const snapshot = structuredClone({ worksheets, entries });

  const report = reportCategoryReviewFieldBalance(worksheets, entries);

  assert.deepEqual(report.overall.eligibleCount, 0);
  assert.equal(report.overall.doubleRatedRate, null);
  assert.equal(report.overall.agreementRate, null);
  assert.deepEqual(report.unreviewedPresenceGroups, []);
  assert.deepEqual(report.listings, []);
  assert.deepEqual({ worksheets, entries }, snapshot);
});
