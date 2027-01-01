import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { measureCategoryReviewVersionCarryover } from "../packages/core/src/category-review-version-carryover.ts";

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

function fillReview(listings, answers) {
  const pair = createCategoryReviewWorksheet(listings);
  for (const reviewerKey of ["reviewer1", "reviewer2"]) {
    for (const item of pair.reviewers[reviewerKey].items) {
      const choice = answers[item.id]?.[reviewerKey];
      if (choice) {
        item.category = choice.category;
        item.reason = choice.reason;
      }
    }
  }
  return pair;
}

test("separates version-only replacements from changed text, additions, and removals with separate denominators", () => {
  const previousListings = [
    makeEntry("skill:same", "same-tool", "Unchanged synthetic text.", {
      version: "1.0.0",
    }),
    makeEntry(
      "skill:bump-agree",
      "bump-agree",
      "Same review text after bump.",
      {
        version: "1.0.0",
      },
    ),
    makeEntry(
      "skill:bump-disagree",
      "bump-disagree",
      "Ambiguous synthetic text.",
      { version: "1.0.0" },
    ),
    makeEntry("skill:edited-bump", "edited-bump", "Original description.", {
      version: "1.0.0",
    }),
    makeEntry("skill:incomplete", "incomplete", "Missing one answer.", {
      version: "1.0.0",
    }),
    makeEntry("skill:removed", "removed", "Retired from sample.", {
      version: "1.0.0",
    }),
  ];

  const previousReview = fillReview(previousListings, {
    "skill:same": {
      reviewer1: { category: "documents-and-files", reason: "Reads files." },
      reviewer2: { category: "documents-and-files", reason: "Handles files." },
    },
    "skill:bump-agree": {
      reviewer1: { category: "testing-and-quality", reason: "Runs checks." },
      reviewer2: { category: "testing-and-quality", reason: "Checks quality." },
    },
    "skill:bump-disagree": {
      reviewer1: {
        category: "data-and-analysis",
        reason: "Summarizes CSV metrics.",
      },
      reviewer2: {
        category: "documents-and-files",
        reason: "Reads CSV file directly.",
      },
    },
    "skill:edited-bump": {
      reviewer1: {
        category: "security",
        reason: "Old text looked like scanning.",
      },
      reviewer2: {
        category: "infrastructure",
        reason: "Old text looked like deploy.",
      },
    },
    "skill:incomplete": {
      reviewer1: { category: "other", reason: "Unclear." },
      reviewer2: { category: "", reason: "" },
    },
    "skill:removed": {
      reviewer1: { category: "communication", reason: "Drafts messages." },
      reviewer2: { category: "communication", reason: "Sends replies." },
    },
  });

  const refreshedListings = [
    makeEntry("skill:same", "same-tool", "Unchanged synthetic text.", {
      version: "1.0.0",
    }),
    makeEntry(
      "skill:bump-agree",
      "bump-agree",
      "Same review text after bump.",
      {
        version: "2.0.0",
      },
    ),
    makeEntry(
      "skill:bump-disagree",
      "bump-disagree",
      "Ambiguous synthetic text.",
      { version: "1.4.2" },
    ),
    makeEntry(
      "skill:edited-bump",
      "edited-bump",
      "Updated synthetic description.",
      { version: "2.0.0" },
    ),
    makeEntry("skill:incomplete", "incomplete", "Missing one answer.", {
      version: "1.1.0",
    }),
    makeEntry("skill:added", "added", "Brand new synthetic entry.", {
      version: "0.1.0",
    }),
  ];

  const report = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    refreshedListings,
  );

  assert.deepEqual(report.categories, [...CATEGORIES]);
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

  assert.deepEqual(
    report.unchanged.map((row) => row.id),
    ["skill:same"],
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
        id: "skill:bump-agree",
        previousVersion: "1.0.0",
        refreshedVersion: "2.0.0",
        status: "agreed",
      },
      {
        id: "skill:bump-disagree",
        previousVersion: "1.0.0",
        refreshedVersion: "1.4.2",
        status: "disagreed",
      },
      {
        id: "skill:incomplete",
        previousVersion: "1.0.0",
        refreshedVersion: "1.1.0",
        status: "incomplete",
      },
    ],
  );
  assert.deepEqual(
    report.changedText.map((row) => ({
      id: row.id,
      versionChanged: row.versionChanged,
      changedFields: row.changedFields,
    })),
    [
      {
        id: "skill:edited-bump",
        versionChanged: true,
        changedFields: ["description"],
      },
    ],
  );
  assert.deepEqual(
    report.added.map((row) => row.id),
    ["skill:added"],
  );
  assert.deepEqual(
    report.removed.map((row) => row.id),
    ["skill:removed"],
  );

  // Unchanged review text agreement: 2 agreed, 1 disagreed out of 3 complete pairs (incomplete excluded)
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
      id: "skill:bump-disagree",
      classification: "version-only-replacement",
      name: "bump-disagree",
      description: "Ambiguous synthetic text.",
      previousVersion: "1.0.0",
      refreshedVersion: "1.4.2",
      reviewer1: {
        category: "data-and-analysis",
        reason: "Summarizes CSV metrics.",
      },
      reviewer2: {
        category: "documents-and-files",
        reason: "Reads CSV file directly.",
      },
    },
  ]);

  // Rows needing fresh review: separate denominator (refreshedTotal = 6) and prior disagreement reasons
  assert.equal(report.needsFreshReview.count, 3);
  assert.equal(report.needsFreshReview.refreshedDenominator, 6);
  assert.equal(report.needsFreshReview.share, 3 / 6);
  assert.deepEqual(report.needsFreshReview.rows, [
    { id: "skill:added", reason: "added" },
    {
      id: "skill:edited-bump",
      reason: "changed-text",
      changedFields: ["description"],
      versionChanged: true,
    },
    {
      id: "skill:incomplete",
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
      id: "skill:edited-bump",
      classification: "changed-text",
      name: "edited-bump",
      description: "Original description.",
      previousVersion: "1.0.0",
      refreshedVersion: "2.0.0",
      reviewer1: {
        category: "security",
        reason: "Old text looked like scanning.",
      },
      reviewer2: {
        category: "infrastructure",
        reason: "Old text looked like deploy.",
      },
    },
  ]);

  // Fresh blind worksheet MUST be completely blank with no previous answers or metadata
  for (const reviewerKey of ["reviewer1", "reviewer2"]) {
    const items = report.freshReviewWorksheet.reviewers[reviewerKey].items;
    assert.deepEqual(
      items.map((item) => item.id),
      ["skill:added", "skill:edited-bump", "skill:incomplete"],
    );
    for (const item of items) {
      assert.equal(item.category, "");
      assert.equal(item.reason, "");
      assert.equal(Object.hasOwn(item, "version"), false);
      assert.equal(Object.hasOwn(item, "sources"), false);
    }
  }
});

test("flags unchanged versions with edited descriptions as changed review text", () => {
  const previousListings = [
    makeEntry("skill:silent-edit", "silent-edit", "Original wording.", {
      version: "1.0.0",
    }),
  ];
  const previousReview = fillReview(previousListings, {
    "skill:silent-edit": {
      reviewer1: { category: "writing-and-content", reason: "Drafts prose." },
      reviewer2: { category: "writing-and-content", reason: "Edits prose." },
    },
  });
  const refreshedListings = [
    makeEntry("skill:silent-edit", "silent-edit", "Edited wording.", {
      version: "1.0.0",
    }),
  ];

  const report = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    refreshedListings,
  );

  assert.equal(report.counts.unchanged, 0);
  assert.equal(report.counts.versionOnlyReplacements, 0);
  assert.equal(report.counts.changedText, 1);
  assert.deepEqual(report.changedText[0], {
    id: "skill:silent-edit",
    classification: "changed-text",
    versionChanged: false,
    changedFields: ["description"],
    previousVersion: "1.0.0",
    refreshedVersion: "1.0.0",
    previousName: "silent-edit",
    refreshedName: "silent-edit",
    previousDescription: "Original wording.",
    refreshedDescription: "Edited wording.",
    reviewer1: { category: "writing-and-content", reason: "Drafts prose." },
    reviewer2: { category: "writing-and-content", reason: "Edits prose." },
  });
  assert.deepEqual(report.unchangedReviewText.agreement, {
    denominator: 0,
    agreed: 0,
    disagreed: 0,
    rate: null,
  });
  assert.equal(
    report.freshReviewWorksheet.reviewers.reviewer1.items[0].category,
    "",
  );
  assert.equal(
    report.freshReviewWorksheet.reviewers.reviewer2.items[0].reason,
    "",
  );
});

test("handles missing descriptions consistently", () => {
  const previousListings = [
    makeEntry("skill:both-missing", "both-missing", undefined, {
      version: "1.0.0",
    }),
    makeEntry("skill:desc-added", "desc-added", undefined, {
      version: "1.0.0",
    }),
    makeEntry("skill:desc-removed", "desc-removed", "Had description.", {
      version: "1.0.0",
    }),
  ];
  const previousReview = fillReview(previousListings, {
    "skill:both-missing": {
      reviewer1: { category: "other", reason: "No description." },
      reviewer2: { category: "other", reason: "Insufficient detail." },
    },
    "skill:desc-added": {
      reviewer1: { category: "other", reason: "No description." },
      reviewer2: { category: "other", reason: "No description." },
    },
    "skill:desc-removed": {
      reviewer1: { category: "research-and-search", reason: "Searches." },
      reviewer2: { category: "research-and-search", reason: "Finds info." },
    },
  });
  const refreshedListings = [
    makeEntry("skill:both-missing", "both-missing", undefined, {
      version: "2.0.0",
    }),
    makeEntry("skill:desc-added", "desc-added", "Now described.", {
      version: "2.0.0",
    }),
    makeEntry("skill:desc-removed", "desc-removed", undefined, {
      version: "2.0.0",
    }),
  ];

  const report = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    refreshedListings,
  );

  assert.equal(report.counts.versionOnlyReplacements, 1);
  assert.equal(report.versionOnlyReplacements[0].id, "skill:both-missing");
  assert.equal(
    Object.hasOwn(report.versionOnlyReplacements[0], "description"),
    false,
  );

  assert.deepEqual(
    report.changedText.map((row) => ({
      id: row.id,
      changedFields: row.changedFields,
      hasPrevDesc: Object.hasOwn(row, "previousDescription"),
      hasNextDesc: Object.hasOwn(row, "refreshedDescription"),
    })),
    [
      {
        id: "skill:desc-added",
        changedFields: ["description"],
        hasPrevDesc: false,
        hasNextDesc: true,
      },
      {
        id: "skill:desc-removed",
        changedFields: ["description"],
        hasPrevDesc: true,
        hasNextDesc: false,
      },
    ],
  );
  assert.deepEqual(report.unchangedReviewText.agreement, {
    denominator: 1,
    agreed: 1,
    disagreed: 0,
    rate: 1,
  });
  assert.deepEqual(
    report.freshReviewWorksheet.reviewers.reviewer1.items.map((i) => i.id),
    ["skill:desc-added", "skill:desc-removed"],
  );
});

test("keeps identical labels on different stable IDs separate", () => {
  const previousListings = [
    makeEntry("skill:org-a/helper", "helper", "Shared label text.", {
      version: "1.0.0",
    }),
    makeEntry("skill:org-b/helper", "helper", "Shared label text.", {
      version: "1.0.0",
    }),
  ];
  const previousReview = fillReview(previousListings, {
    "skill:org-a/helper": {
      reviewer1: { category: "security", reason: "Org A audits." },
      reviewer2: { category: "security", reason: "Org A checks risk." },
    },
    "skill:org-b/helper": {
      reviewer1: { category: "infrastructure", reason: "Org B deploys." },
      reviewer2: { category: "software-development", reason: "Org B builds." },
    },
  });
  const refreshedListings = [
    makeEntry("skill:org-a/helper", "helper", "Shared label text.", {
      version: "2.0.0",
    }),
    makeEntry("skill:org-b/helper", "helper", "Updated label for B.", {
      version: "1.0.0",
    }),
  ];

  const report = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    refreshedListings,
  );

  assert.deepEqual(
    report.versionOnlyReplacements.map((row) => row.id),
    ["skill:org-a/helper"],
  );
  assert.deepEqual(
    report.changedText.map((row) => row.id),
    ["skill:org-b/helper"],
  );
  assert.deepEqual(report.unchangedReviewText.agreement, {
    denominator: 1,
    agreed: 1,
    disagreed: 0,
    rate: 1,
  });
  assert.deepEqual(report.needsFreshReview.priorAgreement, {
    denominator: 1,
    agreed: 0,
    disagreed: 1,
    rate: 0,
  });
  assert.equal(
    report.needsFreshReview.priorDisagreements[0].id,
    "skill:org-b/helper",
  );
});

test("produces identical reports for shuffled inputs and worksheet item order", () => {
  const a = makeEntry("skill:a", "alpha", "Alpha desc.", { version: "1.0.0" });
  const b = makeEntry("skill:b", "beta", "Beta desc.", { version: "1.0.0" });
  const c = makeEntry("skill:c", "gamma", "Gamma desc.", { version: "1.0.0" });

  const previousListings = [a, b, c];
  const answers = {
    "skill:a": {
      reviewer1: { category: "security", reason: "A1" },
      reviewer2: { category: "security", reason: "A2" },
    },
    "skill:b": {
      reviewer1: { category: "data-and-analysis", reason: "B1" },
      reviewer2: { category: "documents-and-files", reason: "B2" },
    },
    "skill:c": {
      reviewer1: { category: "other", reason: "C1" },
      reviewer2: { category: "other", reason: "C2" },
    },
  };
  const previousReview = fillReview(previousListings, answers);
  const shuffledReview = structuredClone(previousReview);
  shuffledReview.reviewers.reviewer1.items.reverse();
  shuffledReview.reviewers.reviewer2.items = [
    shuffledReview.reviewers.reviewer2.items[1],
    shuffledReview.reviewers.reviewer2.items[2],
    shuffledReview.reviewers.reviewer2.items[0],
  ];

  const nextA = makeEntry("skill:a", "alpha", "Alpha desc.", {
    version: "2.0.0",
  });
  const nextB = makeEntry("skill:b", "beta", "Beta desc.", {
    version: "1.0.0",
  });
  const nextD = makeEntry("skill:d", "delta", "Delta desc.", {
    version: "1.0.0",
  });

  const forward = measureCategoryReviewVersionCarryover(
    [a, b, c],
    previousReview,
    [nextA, nextB, nextD],
  );
  const shuffled = measureCategoryReviewVersionCarryover(
    [c, a, b],
    shuffledReview,
    [nextD, nextB, nextA],
  );

  assert.deepEqual(shuffled, forward);
});

test("handles an empty retained cohort and empty refreshed sample without NaN", () => {
  const previousListings = [
    makeEntry("skill:old", "old", "Old entry.", { version: "1.0.0" }),
  ];
  const previousReview = fillReview(previousListings, {
    "skill:old": {
      reviewer1: { category: "other", reason: "Old." },
      reviewer2: { category: "other", reason: "Old." },
    },
  });

  const replaced = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    [makeEntry("skill:new", "new", "New entry.", { version: "1.0.0" })],
  );
  assert.deepEqual(replaced.unchangedReviewText.agreement, {
    denominator: 0,
    agreed: 0,
    disagreed: 0,
    rate: null,
  });
  assert.equal(replaced.needsFreshReview.share, 1);

  const emptyRefreshed = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    [],
  );
  assert.equal(emptyRefreshed.counts.refreshedTotal, 0);
  assert.equal(emptyRefreshed.counts.removed, 1);
  assert.equal(emptyRefreshed.unchangedReviewText.agreement.rate, null);
  assert.equal(emptyRefreshed.needsFreshReview.share, null);
  assert.deepEqual(
    emptyRefreshed.freshReviewWorksheet.reviewers.reviewer1.items,
    [],
  );
});

test("rejects invalid inputs, mismatched worksheets, and leaves inputs unmutated", () => {
  const previousListings = [
    makeEntry("skill:one", "one", "First.", { version: "1.0.0" }),
  ];
  const previousReview = fillReview(previousListings, {
    "skill:one": {
      reviewer1: { category: "security", reason: "R1" },
      reviewer2: { category: "security", reason: "R2" },
    },
  });
  const refreshedListings = [
    makeEntry("skill:one", "one", "First.", { version: "2.0.0" }),
  ];

  // Duplicate IDs
  assert.throws(
    () =>
      measureCategoryReviewVersionCarryover(
        [previousListings[0], previousListings[0]],
        previousReview,
        refreshedListings,
      ),
    /duplicate/i,
  );

  // Sparse array
  const sparse = [previousListings[0], ,];
  assert.throws(
    () =>
      measureCategoryReviewVersionCarryover(
        sparse,
        previousReview,
        refreshedListings,
      ),
    /missing/i,
  );

  // Mismatched description between previousReview and previousListings
  const mismatched = structuredClone(previousReview);
  mismatched.reviewers.reviewer1.items[0].description = "Different text.";
  assert.throws(
    () =>
      measureCategoryReviewVersionCarryover(
        previousListings,
        mismatched,
        refreshedListings,
      ),
    /description does not match/i,
  );

  // Extra ID in previousReview
  const extraId = structuredClone(previousReview);
  extraId.reviewers.reviewer2.items.push({
    id: "skill:ghost",
    name: "ghost",
    category: "other",
    reason: "Extra.",
  });
  assert.throws(
    () =>
      measureCategoryReviewVersionCarryover(
        previousListings,
        extraId,
        refreshedListings,
      ),
    /unknown listing IDs: skill:ghost/i,
  );

  // Invalid category in previousReview
  const badCategory = structuredClone(previousReview);
  badCategory.reviewers.reviewer1.items[0].category = "custom-category";
  assert.throws(
    () =>
      measureCategoryReviewVersionCarryover(
        previousListings,
        badCategory,
        refreshedListings,
      ),
    /fixed category/i,
  );

  // Does not mutate inputs or CATEGORIES
  const prevSnap = structuredClone(previousListings);
  const reviewSnap = structuredClone(previousReview);
  const nextSnap = structuredClone(refreshedListings);
  const catSnap = [...CATEGORIES];

  const report = measureCategoryReviewVersionCarryover(
    previousListings,
    previousReview,
    refreshedListings,
  );
  report.categories.push("mutated");
  report.freshReviewWorksheet.reviewers.reviewer1.categories.pop();

  assert.deepEqual(previousListings, prevSnap);
  assert.deepEqual(previousReview, reviewSnap);
  assert.deepEqual(refreshedListings, nextSnap);
  assert.deepEqual(CATEGORIES, catSnap);
});
