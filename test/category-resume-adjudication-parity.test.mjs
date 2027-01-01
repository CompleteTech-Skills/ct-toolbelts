import assert from "node:assert/strict";
import test from "node:test";
import { buildCategoryReviewAdjudication } from "../packages/core/src/category-review-adjudication.ts";
import { resumeCategoryReviewWorksheet } from "../packages/core/src/category-review-resume.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { checkCategoryWorksheetRevision } from "../packages/core/src/category-worksheet-revision-check.ts";

function entry(id, name, description) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function answer(worksheet, id, category, reason) {
  const row = worksheet.items.find((item) => item.id === id);
  assert.ok(row, `missing ${id} in ${worksheet.reviewer}`);
  row.category = category;
  row.reason = reason;
}

function row(worksheet, id) {
  const found = worksheet.items.find((item) => item.id === id);
  assert.ok(found, `missing ${id} in ${worksheet.reviewer}`);
  return found;
}

test("resumed synthetic worksheets agree with revision and adjudication identity", () => {
  const originalListings = [
    entry("skill:synthetic/twin-a", "Twin", "Same visible description."),
    entry("skill:synthetic/twin-b", "Twin", "Same visible description."),
    entry(
      "skill:synthetic/edited",
      "Editor",
      "Original synthetic description.",
    ),
    entry("skill:synthetic/blank", "Blank", "A synthetic unanswered row."),
    entry("skill:synthetic/retired", "Retired", "No longer in the sample."),
  ];
  const original = createCategoryReviewWorksheet(originalListings);
  const { reviewer1, reviewer2 } = original.reviewers;

  answer(
    reviewer1,
    "skill:synthetic/twin-a",
    "documents-and-files",
    "Reads the supplied files.",
  );
  answer(
    reviewer2,
    "skill:synthetic/twin-a",
    "documents-and-files",
    "Handles file content.",
  );
  answer(
    reviewer1,
    "skill:synthetic/twin-b",
    "security",
    "Checks for unsafe behavior.",
  );
  answer(
    reviewer2,
    "skill:synthetic/twin-b",
    "testing-and-quality",
    "Runs quality checks.",
  );
  answer(
    reviewer1,
    "skill:synthetic/edited",
    "research-and-search",
    "Looks up information in the old text.",
  );
  answer(
    reviewer2,
    "skill:synthetic/edited",
    "other",
    "The old description did not fit a category.",
  );
  answer(
    reviewer1,
    "skill:synthetic/blank",
    "communication",
    "Explains the input clearly.",
  );
  answer(
    reviewer2,
    "skill:synthetic/retired",
    "infrastructure",
    "Maintains the old synthetic service.",
  );
  answer(
    reviewer1,
    "skill:synthetic/retired",
    "infrastructure",
    "Operates the old synthetic service.",
  );

  const resumed = resumeCategoryReviewWorksheet(
    [
      entry("skill:synthetic/blank", "Blank", "A synthetic unanswered row."),
      entry(
        "skill:synthetic/edited",
        "Editor",
        "Revised synthetic description.",
      ),
      entry("skill:synthetic/twin-b", "Twin", "Same visible description."),
      entry("skill:synthetic/twin-a", "Twin", "Same visible description."),
    ],
    original,
  );

  assert.deepEqual(resumed.retiredIdentifiers, ["skill:synthetic/retired"]);
  for (const key of ["reviewer1", "reviewer2"]) {
    const prior = original.reviewers[key];
    const current = resumed.reviewers[key];
    assert.deepEqual(
      current.items.map(({ id }) => id),
      [
        "skill:synthetic/blank",
        "skill:synthetic/edited",
        "skill:synthetic/twin-a",
        "skill:synthetic/twin-b",
      ],
    );
    assert.deepEqual(
      [
        row(current, "skill:synthetic/twin-a").category,
        row(current, "skill:synthetic/twin-a").reason,
      ],
      [
        row(prior, "skill:synthetic/twin-a").category,
        row(prior, "skill:synthetic/twin-a").reason,
      ],
    );
    assert.deepEqual(
      [
        row(current, "skill:synthetic/twin-b").category,
        row(current, "skill:synthetic/twin-b").reason,
      ],
      [
        row(prior, "skill:synthetic/twin-b").category,
        row(prior, "skill:synthetic/twin-b").reason,
      ],
    );
    assert.deepEqual(
      [
        row(current, "skill:synthetic/edited").category,
        row(current, "skill:synthetic/edited").reason,
      ],
      ["", ""],
    );
    assert.deepEqual(
      [
        row(current, "skill:synthetic/blank").category,
        row(current, "skill:synthetic/blank").reason,
      ],
      [
        row(prior, "skill:synthetic/blank").category,
        row(prior, "skill:synthetic/blank").reason,
      ],
    );
  }

  const resumedRevision = checkCategoryWorksheetRevision(original, resumed);
  assert.deepEqual(
    resumedRevision.needsFreshReview.map(({ id, reasons }) => [id, reasons]),
    [
      ["skill:synthetic/blank", ["incomplete-answer"]],
      ["skill:synthetic/edited", ["edited-description", "incomplete-answer"]],
      ["skill:synthetic/retired", ["missing-listing"]],
    ],
  );
  assert.deepEqual(
    resumedRevision.unchangedPairs.map(({ id }) => id),
    ["skill:synthetic/twin-a", "skill:synthetic/twin-b"],
  );
  assert.deepEqual(
    resumedRevision.disagreements.map(({ id }) => id),
    ["skill:synthetic/twin-b"],
  );
  assert.deepEqual(resumedRevision.agreement, {
    eligible: 2,
    agreed: 1,
    rate: 0.5,
  });

  answer(
    resumed.reviewers.reviewer1,
    "skill:synthetic/edited",
    "security",
    "The revised text describes security checks.",
  );
  answer(
    resumed.reviewers.reviewer2,
    "skill:synthetic/edited",
    "data-and-analysis",
    "The revised text analyzes findings.",
  );
  answer(
    resumed.reviewers.reviewer2,
    "skill:synthetic/blank",
    "communication",
    "The description explains the input.",
  );

  const completedRevision = checkCategoryWorksheetRevision(original, resumed);
  assert.deepEqual(
    completedRevision.needsFreshReview.map(({ id, reasons }) => [id, reasons]),
    [
      ["skill:synthetic/edited", ["edited-description"]],
      ["skill:synthetic/retired", ["missing-listing"]],
    ],
  );
  assert.deepEqual(
    completedRevision.unchangedPairs.map(({ id }) => id),
    [
      "skill:synthetic/blank",
      "skill:synthetic/twin-a",
      "skill:synthetic/twin-b",
    ],
  );
  assert.deepEqual(
    completedRevision.disagreements.map(({ id }) => id),
    ["skill:synthetic/twin-b"],
  );
  assert.deepEqual(completedRevision.agreement, {
    eligible: 3,
    agreed: 2,
    rate: 2 / 3,
  });

  const completedWorksheets = {
    categories: resumed.categories,
    reviewers: resumed.reviewers,
  };
  const adjudication = buildCategoryReviewAdjudication(completedWorksheets);
  assert.deepEqual(
    adjudication.items.map(({ id }) => id),
    [
      "skill:synthetic/blank",
      "skill:synthetic/edited",
      "skill:synthetic/twin-a",
      "skill:synthetic/twin-b",
    ],
  );
  assert.deepEqual(adjudication.counts, {
    total: 4,
    agreed: 2,
    unresolved: 2,
    resolved: 0,
    missing: 0,
  });
  assert.equal(
    adjudication.items.filter(({ id }) => id === "skill:synthetic/edited")
      .length,
    1,
  );
  assert.deepEqual(
    adjudication.items.find(({ id }) => id === "skill:synthetic/edited"),
    {
      id: "skill:synthetic/edited",
      listing: {
        name: "Editor",
        description: "Revised synthetic description.",
      },
      status: "unresolved",
      reviewer1: {
        category: "security",
        reason: "The revised text describes security checks.",
      },
      reviewer2: {
        category: "data-and-analysis",
        reason: "The revised text analyzes findings.",
      },
    },
  );
  assert.equal(
    adjudication.items.some(({ id }) => id === "skill:synthetic/retired"),
    false,
  );
});
