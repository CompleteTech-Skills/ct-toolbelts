import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategorySampleCoverage } from "../packages/core/src/category-sample-coverage.ts";
import {
  ENTRY_KINDS,
  analyzeCategoryConfusionByKind,
} from "../packages/core/src/category-confusion-by-kind.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skill:synthetic/repo#skills/alpha",
    name: "alpha",
    description: "Synthetic fixture listing.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["skillsmp"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function setAnswer(worksheet, id, category, reason = "") {
  const item = worksheet.items.find((entry) => entry.id === id);
  assert.ok(item, `missing worksheet item for ${id}`);
  item.category = category;
  item.reason = reason;
}

test("counts disagreements separately by kind and separates recurring from single-kind pairs", () => {
  const entries = [
    makeEntry({
      id: "skill:synthetic/repo#skills/doc-reader",
      name: "doc-reader",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/linter",
      name: "linter",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "tool:synthetic/mcp#pdf-parse",
      name: "pdf-parse",
      kind: { value: "tool", origin: "stated" },
    }),
    makeEntry({
      id: "tool:synthetic/mcp#audit-net",
      name: "audit-net",
      kind: { value: "tool", origin: "stated" },
    }),
    makeEntry({
      id: "belt:synthetic/release-pack",
      name: "release-pack",
      kind: { value: "belt", origin: "stated" },
    }),
    makeEntry({
      id: "belt:synthetic/ops-pack",
      name: "ops-pack",
      kind: { value: "belt", origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  // Shared pair across skill and tool: data-and-analysis <-> documents-and-files
  setAnswer(
    reviewer1,
    "skill:synthetic/repo#skills/doc-reader",
    "documents-and-files",
    "Reads PDF files.",
  );
  setAnswer(
    reviewer2,
    "skill:synthetic/repo#skills/doc-reader",
    "data-and-analysis",
    "Extracts structured tables.",
  );
  setAnswer(
    reviewer1,
    "tool:synthetic/mcp#pdf-parse",
    "data-and-analysis",
    "Parses rows for analysis.",
  );
  setAnswer(
    reviewer2,
    "tool:synthetic/mcp#pdf-parse",
    "documents-and-files",
    "Handles PDF documents.",
  );

  // Agreement on skill
  setAnswer(
    reviewer1,
    "skill:synthetic/repo#skills/linter",
    "testing-and-quality",
  );
  setAnswer(
    reviewer2,
    "skill:synthetic/repo#skills/linter",
    "testing-and-quality",
  );

  // Single-kind pair on tool: infrastructure <-> security
  setAnswer(
    reviewer1,
    "tool:synthetic/mcp#audit-net",
    "security",
    "Checks open ports.",
  );
  setAnswer(
    reviewer2,
    "tool:synthetic/mcp#audit-net",
    "infrastructure",
    "Inspects network config.",
  );

  // Single-kind pair on belt: software-development <-> testing-and-quality
  setAnswer(
    reviewer1,
    "belt:synthetic/release-pack",
    "software-development",
    "Bundles build helpers.",
  );
  setAnswer(
    reviewer2,
    "belt:synthetic/release-pack",
    "testing-and-quality",
    "Focuses on pre-release checks.",
  );

  // Agreement on belt
  setAnswer(reviewer1, "belt:synthetic/ops-pack", "infrastructure");
  setAnswer(reviewer2, "belt:synthetic/ops-pack", "infrastructure");

  const report = analyzeCategoryConfusionByKind(entries, worksheets);

  assert.deepEqual(ENTRY_KINDS, ["skill", "tool", "belt"]);
  assert.equal(report.totals.entryCount, 6);
  assert.equal(report.totals.pairedCount, 6);
  assert.equal(report.totals.agreedCount, 2);
  assert.equal(report.totals.disagreedCount, 4);
  assert.equal(report.totals.partialCount, 0);
  assert.equal(report.totals.unreviewedCount, 0);
  assert.equal(report.totals.agreementRate, 2 / 6);

  assert.equal(report.byKind.skill.disagreedCount, 1);
  assert.equal(report.byKind.tool.disagreedCount, 2);
  assert.equal(report.byKind.belt.disagreedCount, 1);

  assert.equal(report.recurringPairs.length, 1);
  const recurring = report.recurringPairs[0];
  assert.deepEqual(recurring.categories, [
    "data-and-analysis",
    "documents-and-files",
  ]);
  assert.equal(recurring.totalCount, 2);
  assert.deepEqual(recurring.byKind, { skill: 1, tool: 1, belt: 0 });
  assert.deepEqual(recurring.kinds, ["skill", "tool"]);
  assert.equal(recurring.recurringAcrossKinds, true);
  assert.deepEqual(
    recurring.samples.map((sample) => sample.id),
    ["skill:synthetic/repo#skills/doc-reader", "tool:synthetic/mcp#pdf-parse"],
  );
  assert.equal(recurring.samples[0].reviewer1Category, "documents-and-files");
  assert.equal(recurring.samples[0].reviewer2Category, "data-and-analysis");
  assert.equal(recurring.samples[0].reviewer1Reason, "Reads PDF files.");
  assert.equal(
    recurring.samples[0].reviewer2Reason,
    "Extracts structured tables.",
  );

  assert.equal(report.singleKindPairs.length, 2);
  assert.deepEqual(
    report.singleKindPairs.map((pair) => ({
      categories: pair.categories,
      kinds: pair.kinds,
      totalCount: pair.totalCount,
      recurringAcrossKinds: pair.recurringAcrossKinds,
    })),
    [
      {
        categories: ["infrastructure", "security"],
        kinds: ["tool"],
        totalCount: 1,
        recurringAcrossKinds: false,
      },
      {
        categories: ["software-development", "testing-and-quality"],
        kinds: ["belt"],
        totalCount: 1,
        recurringAcrossKinds: false,
      },
    ],
  );
});

test("treats swapped reviewer order as the same disagreement pair and preserves original choices", () => {
  const entries = [
    makeEntry({
      id: "skill:synthetic/repo#skills/one",
      name: "one",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/two",
      name: "two",
      kind: { value: "skill", origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(
    reviewer1,
    "skill:synthetic/repo#skills/one",
    "communication",
    "R1 note one.",
  );
  setAnswer(
    reviewer2,
    "skill:synthetic/repo#skills/one",
    "writing-and-content",
    "R2 note one.",
  );

  setAnswer(
    reviewer1,
    "skill:synthetic/repo#skills/two",
    "writing-and-content",
    "R1 note two.",
  );
  setAnswer(
    reviewer2,
    "skill:synthetic/repo#skills/two",
    "communication",
    "R2 note two.",
  );

  const forward = analyzeCategoryConfusionByKind(entries, worksheets);
  assert.equal(forward.pairs.length, 1);
  assert.equal(forward.pairs[0].totalCount, 2);
  assert.deepEqual(forward.pairs[0].categories, [
    "communication",
    "writing-and-content",
  ]);
  assert.equal(forward.pairs[0].samples[0].reviewer1Category, "communication");
  assert.equal(
    forward.pairs[0].samples[0].reviewer2Category,
    "writing-and-content",
  );
  assert.equal(
    forward.pairs[0].samples[1].reviewer1Category,
    "writing-and-content",
  );
  assert.equal(forward.pairs[0].samples[1].reviewer2Category, "communication");

  // Swap the two reviewers' full answer sets.
  const swapped = structuredClone(worksheets);
  const temp = swapped.reviewers.reviewer1.items;
  swapped.reviewers.reviewer1.items = swapped.reviewers.reviewer2.items;
  swapped.reviewers.reviewer2.items = temp;

  const backward = analyzeCategoryConfusionByKind(entries, swapped);
  assert.deepEqual(backward.totals, forward.totals);
  assert.equal(backward.pairs.length, 1);
  assert.deepEqual(backward.pairs[0].categories, forward.pairs[0].categories);
  assert.equal(backward.pairs[0].totalCount, forward.pairs[0].totalCount);
  assert.deepEqual(backward.pairs[0].byKind, forward.pairs[0].byKind);
});

test("joins duplicate display names strictly by exact entry ID across kinds", () => {
  const entries = [
    makeEntry({
      id: "skill:org-a/repo#skills/helper",
      name: "helper",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "tool:org-b/mcp#helper",
      name: "helper",
      kind: { value: "tool", origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  // Duplicate name "helper": skill disagrees, tool agrees.
  setAnswer(
    reviewer1,
    "skill:org-a/repo#skills/helper",
    "software-development",
  );
  setAnswer(reviewer2, "skill:org-a/repo#skills/helper", "testing-and-quality");

  setAnswer(reviewer1, "tool:org-b/mcp#helper", "security");
  setAnswer(reviewer2, "tool:org-b/mcp#helper", "security");

  const report = analyzeCategoryConfusionByKind(entries, worksheets);

  assert.equal(report.byKind.skill.disagreedCount, 1);
  assert.equal(report.byKind.skill.agreedCount, 0);
  assert.equal(report.byKind.tool.disagreedCount, 0);
  assert.equal(report.byKind.tool.agreedCount, 1);
  assert.deepEqual(
    report.pairs[0].samples.map((sample) => ({
      id: sample.id,
      name: sample.name,
      kind: sample.kind,
    })),
    [
      {
        id: "skill:org-a/repo#skills/helper",
        name: "helper",
        kind: "skill",
      },
    ],
  );
});

test("distinguishes other from blank answers and keeps missing reviews outside denominators", () => {
  const entries = [
    makeEntry({
      id: "skill:synthetic/repo#skills/both-other",
      name: "both-other",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/other-vs-cat",
      name: "other-vs-cat",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/other-vs-blank",
      name: "other-vs-blank",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/both-blank",
      name: "both-blank",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/omitted-from-r2",
      name: "omitted-from-r2",
      kind: { value: "skill", origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  setAnswer(reviewer1, "skill:synthetic/repo#skills/both-other", "other");
  setAnswer(reviewer2, "skill:synthetic/repo#skills/both-other", "other");

  setAnswer(reviewer1, "skill:synthetic/repo#skills/other-vs-cat", "other");
  setAnswer(
    reviewer2,
    "skill:synthetic/repo#skills/other-vs-cat",
    "documents-and-files",
  );

  setAnswer(reviewer1, "skill:synthetic/repo#skills/other-vs-blank", "other");
  // reviewer2 stays ""

  // both-blank stays "" on both reviewers

  setAnswer(
    reviewer1,
    "skill:synthetic/repo#skills/omitted-from-r2",
    "security",
  );
  reviewer2.items = reviewer2.items.filter(
    (item) => item.id !== "skill:synthetic/repo#skills/omitted-from-r2",
  );

  const report = analyzeCategoryConfusionByKind(entries, worksheets);

  assert.equal(report.totals.entryCount, 5);
  assert.equal(report.totals.pairedCount, 2);
  assert.equal(report.totals.agreedCount, 1);
  assert.equal(report.totals.disagreedCount, 1);
  assert.equal(report.totals.partialCount, 2);
  assert.equal(report.totals.unreviewedCount, 1);
  assert.equal(report.totals.agreementRate, 0.5);

  assert.equal(report.pairs.length, 1);
  assert.deepEqual(report.pairs[0].categories, [
    "documents-and-files",
    "other",
  ]);
  assert.equal(report.pairs[0].totalCount, 1);
});

test("handles a kind with no paired reviews and uneven sample sizes", () => {
  const entries = [
    makeEntry({
      id: "skill:synthetic/repo#skills/s1",
      name: "s1",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/s2",
      name: "s2",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/s3",
      name: "s3",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/s4",
      name: "s4",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "tool:synthetic/mcp#t1",
      name: "t1",
      kind: { value: "tool", origin: "stated" },
    }),
    // belt has entries, one partial and one unreviewed -> 0 paired reviews
    makeEntry({
      id: "belt:synthetic/b1",
      name: "b1",
      kind: { value: "belt", origin: "stated" },
    }),
    makeEntry({
      id: "belt:synthetic/b2",
      name: "b2",
      kind: { value: "belt", origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  for (const id of [
    "skill:synthetic/repo#skills/s1",
    "skill:synthetic/repo#skills/s2",
    "skill:synthetic/repo#skills/s3",
  ]) {
    setAnswer(reviewer1, id, "software-development");
    setAnswer(reviewer2, id, "software-development");
  }
  setAnswer(
    reviewer1,
    "skill:synthetic/repo#skills/s4",
    "software-development",
  );
  setAnswer(reviewer2, "skill:synthetic/repo#skills/s4", "testing-and-quality");

  setAnswer(reviewer1, "tool:synthetic/mcp#t1", "security");
  setAnswer(reviewer2, "tool:synthetic/mcp#t1", "infrastructure");

  setAnswer(reviewer1, "belt:synthetic/b1", "business-and-finance");
  // reviewer2 blank on belt:synthetic/b1, both blank on belt:synthetic/b2

  const report = analyzeCategoryConfusionByKind(entries, worksheets);

  assert.equal(report.byKind.skill.entryCount, 4);
  assert.equal(report.byKind.skill.pairedCount, 4);
  assert.equal(report.byKind.skill.agreementRate, 0.75);

  assert.equal(report.byKind.tool.entryCount, 1);
  assert.equal(report.byKind.tool.pairedCount, 1);
  assert.equal(report.byKind.tool.agreementRate, 0);

  assert.equal(report.byKind.belt.entryCount, 2);
  assert.equal(report.byKind.belt.pairedCount, 0);
  assert.equal(report.byKind.belt.agreedCount, 0);
  assert.equal(report.byKind.belt.disagreedCount, 0);
  assert.equal(report.byKind.belt.partialCount, 1);
  assert.equal(report.byKind.belt.unreviewedCount, 1);
  assert.equal(report.byKind.belt.agreementRate, null);
  assert.deepEqual(report.byKind.belt.disagreementPairs, []);
});

test("reconciles totals exactly with reportCategorySampleCoverage", () => {
  const entries = [
    makeEntry({
      id: "skill:synthetic/repo#skills/a",
      name: "a",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "skill:synthetic/repo#skills/b",
      name: "b",
      kind: { value: "skill", origin: "stated" },
    }),
    makeEntry({
      id: "tool:synthetic/mcp#c",
      name: "c",
      kind: { value: "tool", origin: "stated" },
    }),
    makeEntry({
      id: "tool:synthetic/mcp#d",
      name: "d",
      kind: { value: "tool", origin: "stated" },
    }),
    makeEntry({
      id: "belt:synthetic/e",
      name: "e",
      kind: { value: "belt", origin: "stated" },
    }),
    makeEntry({
      id: "belt:synthetic/f",
      name: "f",
      kind: { value: "belt", origin: "stated" },
    }),
  ];

  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  const choices = new Map([
    [
      "skill:synthetic/repo#skills/a",
      ["documents-and-files", "data-and-analysis"],
    ],
    ["skill:synthetic/repo#skills/b", ["other", "other"]],
    ["tool:synthetic/mcp#c", ["security", "infrastructure"]],
    ["tool:synthetic/mcp#d", ["other", ""]],
    ["belt:synthetic/e", ["", "research-and-search"]],
    ["belt:synthetic/f", ["", ""]],
  ]);

  for (const [id, [c1, c2]] of choices) {
    setAnswer(reviewer1, id, c1);
    setAnswer(reviewer2, id, c2);
  }

  const report = analyzeCategoryConfusionByKind(entries, worksheets);

  const coverageRows = entries.map((entry) => {
    const [r1, r2] = choices.get(entry.id);
    const row = {
      name: entry.name,
      sources: entry.sources.value,
    };
    if (r1 !== "") row.reviewer1Category = r1;
    if (r2 !== "") row.reviewer2Category = r2;
    return row;
  });

  const coverage = reportCategorySampleCoverage(coverageRows);

  assert.equal(
    report.totals.pairedCount,
    coverage.reviewerReview.pairedRowCount,
  );
  assert.equal(
    report.totals.agreedCount,
    coverage.reviewerReview.agreedRowCount,
  );
  assert.equal(
    report.totals.disagreedCount,
    coverage.reviewerReview.disagreedRowCount,
  );
  assert.equal(
    report.totals.partialCount,
    coverage.reviewerReview.partialRowCount,
  );
  assert.equal(
    report.totals.unreviewedCount,
    coverage.reviewerReview.unreviewedRowCount,
  );

  // Sum of per-kind counts equals totals.
  for (const field of [
    "entryCount",
    "pairedCount",
    "agreedCount",
    "disagreedCount",
    "partialCount",
    "unreviewedCount",
  ]) {
    const sum = ENTRY_KINDS.reduce(
      (total, kind) => total + report.byKind[kind][field],
      0,
    );
    assert.equal(sum, report.totals[field], `mismatch for ${field}`);
  }

  // Sum of disagreement pair counts equals disagreedCount.
  const allPairSum = report.pairs.reduce(
    (total, pair) => total + pair.totalCount,
    0,
  );
  assert.equal(allPairSum, report.totals.disagreedCount);

  for (const kind of ENTRY_KINDS) {
    const kindPairSum = report.byKind[kind].disagreementPairs.reduce(
      (total, pair) => total + pair.count,
      0,
    );
    assert.equal(kindPairSum, report.byKind[kind].disagreedCount);
  }
});

test("rejects unknown IDs, duplicate IDs, name mismatches, invalid categories, and bad shapes", () => {
  const entries = [
    makeEntry({
      id: "skill:synthetic/repo#skills/one",
      name: "one",
    }),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);

  assert.throws(
    () => analyzeCategoryConfusionByKind(null, worksheets),
    /entries must be an array/i,
  );
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, null),
    /worksheets must be a plain object/i,
  );

  // Duplicate entry IDs
  assert.throws(
    () => analyzeCategoryConfusionByKind([entries[0], entries[0]], worksheets),
    /duplicate.*skill:synthetic\/repo#skills\/one/i,
  );

  // Unknown worksheet item ID
  const unknownId = structuredClone(worksheets);
  unknownId.reviewers.reviewer1.items.push({
    id: "skill:synthetic/repo#skills/missing",
    name: "missing",
    category: "other",
    reason: "",
  });
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, unknownId),
    /unknown listing ID/i,
  );

  // Duplicate worksheet item ID
  const dupItem = structuredClone(worksheets);
  dupItem.reviewers.reviewer2.items.push({
    ...dupItem.reviewers.reviewer2.items[0],
  });
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, dupItem),
    /duplicate.*skill:synthetic\/repo#skills\/one/i,
  );

  // Name mismatch for matching ID
  const wrongName = structuredClone(worksheets);
  wrongName.reviewers.reviewer1.items[0].name = "renamed";
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, wrongName),
    /name mismatch/i,
  );

  // Invalid category value (not "" and not in CATEGORIES)
  const badCategory = structuredClone(worksheets);
  badCategory.reviewers.reviewer1.items[0].category = "not-a-category";
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, badCategory),
    /category/i,
  );

  // Whitespace-only category is rejected instead of silently treated as blank
  const spaceCategory = structuredClone(worksheets);
  spaceCategory.reviewers.reviewer1.items[0].category = " ";
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, spaceCategory),
    /category/i,
  );

  // Wrong reviewer label
  const badReviewer = structuredClone(worksheets);
  badReviewer.reviewers.reviewer1.reviewer = "reviewer-2";
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, badReviewer),
    /reviewer-1/,
  );

  // Tampered categories list
  const badCategories = structuredClone(worksheets);
  badCategories.categories = [...CATEGORIES, "custom"];
  assert.throws(
    () => analyzeCategoryConfusionByKind(entries, badCategories),
    /categories/i,
  );
});

test("handles empty entries and does not mutate inputs", () => {
  const entries = [
    makeEntry({
      id: "skill:synthetic/repo#skills/one",
      name: "one",
    }),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  setAnswer(worksheets.reviewers.reviewer1, entries[0].id, "security");
  setAnswer(worksheets.reviewers.reviewer2, entries[0].id, "infrastructure");

  const entriesSnapshot = structuredClone(entries);
  const worksheetsSnapshot = structuredClone(worksheets);

  const report = analyzeCategoryConfusionByKind(entries, worksheets);
  report.pairs[0].samples.push({
    id: "fake",
    name: "fake",
    kind: "skill",
    reviewer1Category: "other",
    reviewer2Category: "security",
    reviewer1Reason: "",
    reviewer2Reason: "",
  });

  assert.deepEqual(entries, entriesSnapshot);
  assert.deepEqual(worksheets, worksheetsSnapshot);

  const empty = analyzeCategoryConfusionByKind(
    [],
    createCategoryReviewWorksheet([]),
  );
  assert.equal(empty.totals.entryCount, 0);
  assert.equal(empty.totals.pairedCount, 0);
  assert.equal(empty.totals.agreementRate, null);
  assert.deepEqual(empty.pairs, []);
  assert.deepEqual(empty.recurringPairs, []);
  assert.deepEqual(empty.singleKindPairs, []);
});
