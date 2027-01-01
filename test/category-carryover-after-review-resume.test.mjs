import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { resumeCategoryReviewWorksheet } from "../packages/core/src/category-review-resume.ts";
import { measureCategoryReviewVersionCarryover } from "../packages/core/src/category-review-version-carryover.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";

// All listings and reviewer worksheets in this file are synthetic test fixtures.
// They verify resume/carryover mechanics only and are not genuine human
// agreement data or evidence about fifty real listings.

function makeEntry(id, name, description, extra = {}) {
  const entry = {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...extra,
  };
  if (description !== undefined) {
    entry.description = description;
  } else {
    delete entry.description;
  }
  return entry;
}

function answer(worksheet, id, category, reason) {
  const row = worksheet.items.find((item) => item.id === id);
  assert.ok(row, `missing ${id} in ${worksheet.reviewer}`);
  row.category = category;
  row.reason = reason;
}

function rowById(worksheet, id) {
  const row = worksheet.items.find((item) => item.id === id);
  assert.ok(row, `missing ${id} in ${worksheet.reviewer}`);
  return row;
}

function buildSyntheticSession() {
  const previousListings = [
    makeEntry("skill:synthetic/unchanged", "Helper", "Unchanged text.", {
      version: "1.0.0",
      sourceCategories: ["documents"],
    }),
    makeEntry(
      "skill:synthetic/version-only-agreed",
      "Helper",
      "Same visible text across version bump.",
      { version: "1.0.0" },
    ),
    makeEntry(
      "skill:synthetic/version-only-disagreed",
      "Checker",
      "Ambiguous synthetic listing text.",
      { version: "1.0.0" },
    ),
    makeEntry(
      "skill:synthetic/incomplete",
      "Draft",
      "Only one reviewer answered.",
      { version: "1.0.0" },
    ),
    makeEntry(
      "skill:synthetic/edited-description",
      "Scanner",
      "Original synthetic description.",
      { version: "1.0.0" },
    ),
    makeEntry(
      "skill:synthetic/retired",
      "Retired",
      "Removed before the next review session.",
      { version: "1.0.0" },
    ),
  ];

  const previousReview = createCategoryReviewWorksheet(previousListings);
  const { reviewer1, reviewer2 } = previousReview.reviewers;

  answer(
    reviewer1,
    "skill:synthetic/unchanged",
    "documents-and-files",
    "R1: works with files.",
  );
  answer(
    reviewer2,
    "skill:synthetic/unchanged",
    "documents-and-files",
    "R2: handles document input.",
  );

  answer(
    reviewer1,
    "skill:synthetic/version-only-agreed",
    "testing-and-quality",
    "R1: runs checks.",
  );
  answer(
    reviewer2,
    "skill:synthetic/version-only-agreed",
    "testing-and-quality",
    "R2: verifies quality.",
  );

  answer(
    reviewer1,
    "skill:synthetic/version-only-disagreed",
    "security",
    "R1: description emphasizes policy checks.",
  );
  answer(
    reviewer2,
    "skill:synthetic/version-only-disagreed",
    "testing-and-quality",
    "R2: description reads like general QA.",
  );

  answer(
    reviewer1,
    "skill:synthetic/incomplete",
    "communication",
    "R1: drafts replies.",
  );

  answer(
    reviewer1,
    "skill:synthetic/edited-description",
    "security",
    "R1: old text described scanning.",
  );
  answer(
    reviewer2,
    "skill:synthetic/edited-description",
    "infrastructure",
    "R2: old text described deployment.",
  );

  answer(
    reviewer1,
    "skill:synthetic/retired",
    "other",
    "R1: unclear old listing.",
  );
  answer(
    reviewer2,
    "skill:synthetic/retired",
    "other",
    "R2: no clear fit in old text.",
  );

  // Deliberately reordered relative to ID order and previousListings.
  const refreshedListings = [
    makeEntry(
      "skill:synthetic/edited-description",
      "Scanner",
      "Revised synthetic description for fresh review.",
      { version: "2.0.0", sourceCategories: ["security"] },
    ),
    makeEntry("skill:synthetic/added", "Added", "Brand new synthetic entry.", {
      version: "0.1.0",
    }),
    makeEntry(
      "skill:synthetic/version-only-disagreed",
      "Checker",
      "Ambiguous synthetic listing text.",
      { version: "1.5.0" },
    ),
    makeEntry(
      "skill:synthetic/incomplete",
      "Draft",
      "Only one reviewer answered.",
      { version: "1.1.0" },
    ),
    makeEntry("skill:synthetic/unchanged", "Helper", "Unchanged text.", {
      version: "1.0.0",
      sourceCategories: ["security"],
    }),
    makeEntry(
      "skill:synthetic/version-only-agreed",
      "Helper",
      "Same visible text across version bump.",
      { version: "2.0.0" },
    ),
  ];

  return { previousListings, previousReview, refreshedListings };
}

test("resume and version carryover agree on unchanged text, version-only bumps, edits, incomplete rows, disagreements, and retired IDs", () => {
  const { previousListings, previousReview, refreshedListings } =
    buildSyntheticSession();

  const resumed = resumeCategoryReviewWorksheet(
    refreshedListings,
    previousReview,
  );
  const report = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    refreshedListings,
  );

  // Established fixed category set is preserved everywhere.
  assert.deepEqual(resumed.categories, [...CATEGORIES]);
  assert.deepEqual(resumed.reviewers.reviewer1.categories, [...CATEGORIES]);
  assert.deepEqual(resumed.reviewers.reviewer2.categories, [...CATEGORIES]);
  assert.deepEqual(report.categories, [...CATEGORIES]);

  // Retired identifier agrees between resume and carryover.
  assert.deepEqual(resumed.retiredIdentifiers, ["skill:synthetic/retired"]);
  assert.deepEqual(
    report.removed.map((row) => row.id),
    ["skill:synthetic/retired"],
  );

  // Carryover counts and denominators distinguish unchanged text from fresh review.
  assert.deepEqual(report.counts, {
    previousTotal: 6,
    refreshedTotal: 6,
    unchanged: 1,
    versionOnlyReplacements: 3,
    unchangedReviewText: 4,
    changedText: 1,
    added: 1,
    removed: 1,
    incompleteUnchanged: 1,
    needsFreshReview: 3,
  });

  // Unchanged review text keeps complete prior decisions and disagreement reasons.
  assert.deepEqual(
    report.unchanged.map((row) => row.id),
    ["skill:synthetic/unchanged"],
  );
  assert.deepEqual(
    report.versionOnlyReplacements.map((row) => ({
      id: row.id,
      previousVersion: row.previousVersion,
      refreshedVersion: row.refreshedVersion,
      status: row.status,
    })),
    [
      {
        id: "skill:synthetic/incomplete",
        previousVersion: "1.0.0",
        refreshedVersion: "1.1.0",
        status: "incomplete",
      },
      {
        id: "skill:synthetic/version-only-agreed",
        previousVersion: "1.0.0",
        refreshedVersion: "2.0.0",
        status: "agreed",
      },
      {
        id: "skill:synthetic/version-only-disagreed",
        previousVersion: "1.0.0",
        refreshedVersion: "1.5.0",
        status: "disagreed",
      },
    ],
  );
  assert.equal(report.unchangedReviewText.totalRows, 4);
  assert.equal(report.unchangedReviewText.incompleteCount, 1);
  assert.deepEqual(report.unchangedReviewText.agreement, {
    denominator: 3,
    agreed: 2,
    disagreed: 1,
    rate: 2 / 3,
  });
  assert.deepEqual(report.unchangedReviewText.disagreements, [
    {
      id: "skill:synthetic/version-only-disagreed",
      classification: "version-only-replacement",
      name: "Checker",
      description: "Ambiguous synthetic listing text.",
      previousVersion: "1.0.0",
      refreshedVersion: "1.5.0",
      reviewer1: {
        category: "security",
        reason: "R1: description emphasizes policy checks.",
      },
      reviewer2: {
        category: "testing-and-quality",
        reason: "R2: description reads like general QA.",
      },
    },
  ]);

  // Edited description, added row, and incomplete row need fresh review.
  assert.equal(report.needsFreshReview.count, 3);
  assert.equal(report.needsFreshReview.refreshedDenominator, 6);
  assert.equal(report.needsFreshReview.share, 0.5);
  assert.deepEqual(report.needsFreshReview.rows, [
    { id: "skill:synthetic/added", reason: "added" },
    {
      id: "skill:synthetic/edited-description",
      reason: "changed-text",
      changedFields: ["description"],
      versionChanged: true,
    },
    {
      id: "skill:synthetic/incomplete",
      reason: "incomplete-answer",
      versionChanged: true,
    },
  ]);
  assert.deepEqual(report.needsFreshReview.priorAgreement, {
    denominator: 1,
    agreed: 0,
    disagreed: 1,
    rate: 0,
  });
  assert.deepEqual(report.needsFreshReview.priorDisagreements, [
    {
      id: "skill:synthetic/edited-description",
      classification: "changed-text",
      name: "Scanner",
      description: "Original synthetic description.",
      previousVersion: "1.0.0",
      refreshedVersion: "2.0.0",
      reviewer1: {
        category: "security",
        reason: "R1: old text described scanning.",
      },
      reviewer2: {
        category: "infrastructure",
        reason: "R2: old text described deployment.",
      },
    },
  ]);

  // Verify resumed worksheet answers match carryover's classification exactly.
  const preservedIds = [
    ...report.unchanged.map((row) => row.id),
    ...report.versionOnlyReplacements.map((row) => row.id),
  ].sort();
  const blankedIds = [
    ...report.changedText.map((row) => row.id),
    ...report.added.map((row) => row.id),
  ].sort();

  for (const key of ["reviewer1", "reviewer2"]) {
    const prior = previousReview.reviewers[key];
    const current = resumed.reviewers[key];

    for (const id of preservedIds) {
      assert.deepEqual(
        [rowById(current, id).category, rowById(current, id).reason],
        [rowById(prior, id).category, rowById(prior, id).reason],
        `expected ${key} answer preserved for ${id}`,
      );
    }

    for (const id of blankedIds) {
      assert.deepEqual(
        [rowById(current, id).category, rowById(current, id).reason],
        ["", ""],
        `expected ${key} answer blanked for ${id}`,
      );
    }

    for (const item of current.items) {
      assert.equal(Object.hasOwn(item, "version"), false);
      assert.equal(Object.hasOwn(item, "sourceCategories"), false);
      assert.equal(Object.hasOwn(item, "sources"), false);
    }
  }

  // Union of blanked-in-resumed and still-incomplete-in-resumed equals needsFreshReview.
  const unfinishedInResumed = [
    ...new Set(
      ["reviewer1", "reviewer2"].flatMap((key) =>
        resumed.reviewers[key].items
          .filter((item) => item.category === "")
          .map((item) => item.id),
      ),
    ),
  ].sort();
  assert.deepEqual(
    unfinishedInResumed,
    report.needsFreshReview.rows.map((row) => row.id).sort(),
  );

  // Fresh blind worksheet from carryover is completely blank and omits metadata.
  for (const key of ["reviewer1", "reviewer2"]) {
    const items = report.freshReviewWorksheet.reviewers[key].items;
    assert.deepEqual(
      items.map((item) => item.id),
      unfinishedInResumed,
    );
    for (const item of items) {
      assert.equal(item.category, "");
      assert.equal(item.reason, "");
      assert.equal(Object.hasOwn(item, "version"), false);
      assert.equal(Object.hasOwn(item, "sourceCategories"), false);
    }
  }
});

test("reordering refreshed rows and shuffling prior worksheets keeps answers bound to the intended reviewer and listing", () => {
  const { previousListings, previousReview, refreshedListings } =
    buildSyntheticSession();

  const reversedPreviousListings = [...previousListings].reverse();
  const shuffledReview = structuredClone(previousReview);
  shuffledReview.reviewers.reviewer1.items.reverse();
  shuffledReview.reviewers.reviewer2.items = [
    shuffledReview.reviewers.reviewer2.items[3],
    shuffledReview.reviewers.reviewer2.items[0],
    shuffledReview.reviewers.reviewer2.items[5],
    shuffledReview.reviewers.reviewer2.items[1],
    shuffledReview.reviewers.reviewer2.items[4],
    shuffledReview.reviewers.reviewer2.items[2],
  ];
  const reversedRefreshedListings = [...refreshedListings].reverse();

  const prevSnap = structuredClone(previousListings);
  const reviewSnap = structuredClone(previousReview);
  const refreshedSnap = structuredClone(refreshedListings);
  const categoriesSnap = [...CATEGORIES];

  const resumedForward = resumeCategoryReviewWorksheet(
    refreshedListings,
    previousReview,
  );
  const resumedShuffled = resumeCategoryReviewWorksheet(
    reversedRefreshedListings,
    shuffledReview,
  );
  assert.deepEqual(resumedShuffled, resumedForward);

  const reportForward = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    refreshedListings,
  );
  const reportShuffled = measureCategoryReviewVersionCarryover(
    reversedPreviousListings,
    shuffledReview,
    reversedRefreshedListings,
  );
  assert.deepEqual(reportShuffled, reportForward);

  // Two rows share the name "Helper" but have distinct stable IDs and answers.
  const unchangedR1 = rowById(
    resumedShuffled.reviewers.reviewer1,
    "skill:synthetic/unchanged",
  );
  const versionOnlyR1 = rowById(
    resumedShuffled.reviewers.reviewer1,
    "skill:synthetic/version-only-agreed",
  );
  assert.equal(unchangedR1.category, "documents-and-files");
  assert.equal(unchangedR1.reason, "R1: works with files.");
  assert.equal(versionOnlyR1.category, "testing-and-quality");
  assert.equal(versionOnlyR1.reason, "R1: runs checks.");

  // Reviewer 1 and Reviewer 2 disagreement reasons stay on their own reviewer.
  const disagreedR1 = rowById(
    resumedShuffled.reviewers.reviewer1,
    "skill:synthetic/version-only-disagreed",
  );
  const disagreedR2 = rowById(
    resumedShuffled.reviewers.reviewer2,
    "skill:synthetic/version-only-disagreed",
  );
  assert.equal(disagreedR1.category, "security");
  assert.equal(disagreedR1.reason, "R1: description emphasizes policy checks.");
  assert.equal(disagreedR2.category, "testing-and-quality");
  assert.equal(disagreedR2.reason, "R2: description reads like general QA.");

  // Inputs and CATEGORIES are not mutated.
  assert.deepEqual(previousListings, prevSnap);
  assert.deepEqual(previousReview, reviewSnap);
  assert.deepEqual(refreshedListings, refreshedSnap);
  assert.deepEqual(CATEGORIES, categoriesSnap);
});

test("passing a resumed worksheet back into carryover keeps unfinished rows open and rejects retiredIdentifiers extra key", () => {
  const { previousReview, refreshedListings } = buildSyntheticSession();
  const resumed = resumeCategoryReviewWorksheet(
    refreshedListings,
    previousReview,
  );

  // Passing the full resume result with retiredIdentifiers is rejected.
  assert.throws(
    () =>
      measureCategoryReviewVersionCarryover(
        refreshedListings,
        resumed,
        refreshedListings,
      ),
    /unknown key retiredIdentifiers/i,
  );

  // Passing only { categories, reviewers } keeps all unfinished rows open.
  const resumedPair = {
    categories: resumed.categories,
    reviewers: resumed.reviewers,
  };
  const followup = measureCategoryReviewVersionCarryover(
    refreshedListings,
    resumedPair,
    refreshedListings,
  );

  assert.deepEqual(followup.counts, {
    previousTotal: 6,
    refreshedTotal: 6,
    unchanged: 6,
    versionOnlyReplacements: 0,
    unchangedReviewText: 6,
    changedText: 0,
    added: 0,
    removed: 0,
    incompleteUnchanged: 3,
    needsFreshReview: 3,
  });
  assert.deepEqual(followup.unchangedReviewText.agreement, {
    denominator: 3,
    agreed: 2,
    disagreed: 1,
    rate: 2 / 3,
  });
  assert.deepEqual(
    followup.needsFreshReview.rows.map((row) => [row.id, row.reason]),
    [
      ["skill:synthetic/added", "incomplete-answer"],
      ["skill:synthetic/edited-description", "incomplete-answer"],
      ["skill:synthetic/incomplete", "incomplete-answer"],
    ],
  );
  assert.deepEqual(
    followup.unchangedReviewText.disagreements.map((row) => row.id),
    ["skill:synthetic/version-only-disagreed"],
  );
});

test("both modules reject unknown categories without changing the fixed category list", () => {
  const { previousListings, previousReview, refreshedListings } =
    buildSyntheticSession();
  const invalidReview = structuredClone(previousReview);
  invalidReview.reviewers.reviewer2.items[0].category = "invented-category";
  const categoriesSnap = [...CATEGORIES];

  assert.throws(
    () => resumeCategoryReviewWorksheet(refreshedListings, invalidReview),
    /category/i,
  );
  assert.throws(
    () =>
      measureCategoryReviewVersionCarryover(
        previousListings,
        invalidReview,
        refreshedListings,
      ),
    /fixed category/i,
  );
  assert.deepEqual(CATEGORIES, categoriesSnap);
});
