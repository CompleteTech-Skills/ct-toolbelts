import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import {
  exportCategoryReviewWorksheetText,
  importCategoryReviewWorksheetText,
} from "../packages/core/src/category-worksheet-text-transfer.ts";
import { measureCategoryReviewVersionCarryover } from "../packages/core/src/category-review-version-carryover.ts";

function makeEntry(id, name, description, version) {
  return {
    id,
    name,
    description,
    version,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function buildScenario() {
  const previousListings = [
    makeEntry(
      "skill:synthetic/alpha",
      "alpha",
      "Unchanged multiline\ndescription for alpha.",
      "1.0.0",
    ),
    makeEntry(
      "skill:synthetic/beta",
      "beta",
      "Original description for beta.",
      "1.0.0",
    ),
    makeEntry(
      "skill:synthetic/gamma",
      "gamma",
      "Retired synthetic listing.",
      "1.0.0",
    ),
  ];

  const refreshedListings = [
    makeEntry(
      "skill:synthetic/alpha",
      "alpha",
      "Unchanged multiline\ndescription for alpha.",
      "2.0.0",
    ),
    makeEntry(
      "skill:synthetic/beta",
      "beta",
      "Updated description for beta.",
      "1.1.0",
    ),
    makeEntry(
      "skill:synthetic/alpha-copy",
      "alpha",
      "Unchanged multiline\ndescription for alpha.",
      "1.0.0",
    ),
  ];

  const answers = {
    "skill:synthetic/alpha": {
      reviewer1: {
        category: "documents-and-files",
        reason: "Reads and transforms local files.",
      },
      reviewer2: {
        category: "other",
        reason: "No fixed category fits; spans\nmultiple unrelated jobs.",
      },
    },
    "skill:synthetic/beta": {
      reviewer1: {
        category: "other",
        reason: "Description is too broad for a single fixed label.",
      },
      reviewer2: {
        category: "security",
        reason: "Mentions checking risky inputs.",
      },
    },
    "skill:synthetic/gamma": {
      reviewer1: {
        category: "testing-and-quality",
        reason: "Runs synthetic checks.",
      },
      reviewer2: {
        category: "testing-and-quality",
        reason: "Checks correctness.",
      },
    },
  };

  return { previousListings, refreshedListings, answers };
}

function roundTripReview(originalPair, answers, orderFor) {
  const exported = {
    reviewer1: exportCategoryReviewWorksheetText(
      originalPair.reviewers.reviewer1,
    ),
    reviewer2: exportCategoryReviewWorksheetText(
      originalPair.reviewers.reviewer2,
    ),
  };

  const editedText = {};
  for (const reviewerKey of ["reviewer1", "reviewer2"]) {
    const parsed = JSON.parse(exported[reviewerKey]);
    for (const item of parsed.items) {
      item.category = answers[item.id][reviewerKey].category;
      item.reason = answers[item.id][reviewerKey].reason;
    }
    parsed.items = orderFor(reviewerKey, parsed.items);
    editedText[reviewerKey] = `${JSON.stringify(parsed, null, 2)}\n`;
  }

  const imported1 = importCategoryReviewWorksheetText(
    originalPair.reviewers.reviewer1,
    editedText.reviewer1,
  );
  const imported2 = importCategoryReviewWorksheetText(
    originalPair.reviewers.reviewer2,
    editedText.reviewer2,
  );

  assert.equal(imported1.accepted, true);
  assert.equal(imported1.complete, true);
  assert.deepEqual(imported1.issues, []);
  assert.equal(imported1.worksheet.reviewer, "reviewer-1");

  assert.equal(imported2.accepted, true);
  assert.equal(imported2.complete, true);
  assert.deepEqual(imported2.issues, []);
  assert.equal(imported2.worksheet.reviewer, "reviewer-2");

  return {
    categories: [...CATEGORIES],
    reviewers: {
      reviewer1: imported1.worksheet,
      reviewer2: imported2.worksheet,
    },
  };
}

test("transfers exported reviewer sheets into version carryover before advancing the snapshot", () => {
  const { previousListings, refreshedListings, answers } = buildScenario();
  const originalPair = createCategoryReviewWorksheet(previousListings);
  const originalPairSnapshot = structuredClone(originalPair);

  const importedPair = roundTripReview(
    originalPair,
    answers,
    (_reviewerKey, items) => items,
  );

  const report = measureCategoryReviewVersionCarryover(
    previousListings,
    importedPair,
    refreshedListings,
  );

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.deepEqual(report.counts, {
    previousTotal: 3,
    refreshedTotal: 3,
    unchanged: 0,
    versionOnlyReplacements: 1,
    unchangedReviewText: 1,
    changedText: 1,
    added: 1,
    removed: 1,
    incompleteUnchanged: 0,
    needsFreshReview: 2,
  });

  // Only the version-only replacement stays attributable to unchanged text.
  assert.deepEqual(report.unchanged, []);
  assert.deepEqual(report.versionOnlyReplacements, [
    {
      id: "skill:synthetic/alpha",
      classification: "version-only-replacement",
      name: "alpha",
      description: "Unchanged multiline\ndescription for alpha.",
      previousVersion: "1.0.0",
      refreshedVersion: "2.0.0",
      reviewer1: answers["skill:synthetic/alpha"].reviewer1,
      reviewer2: answers["skill:synthetic/alpha"].reviewer2,
      status: "disagreed",
    },
  ]);

  assert.deepEqual(report.unchangedReviewText, {
    totalRows: 1,
    incompleteCount: 0,
    agreement: {
      denominator: 1,
      agreed: 0,
      disagreed: 1,
      rate: 0,
    },
    disagreements: [
      {
        id: "skill:synthetic/alpha",
        classification: "version-only-replacement",
        name: "alpha",
        description: "Unchanged multiline\ndescription for alpha.",
        previousVersion: "1.0.0",
        refreshedVersion: "2.0.0",
        reviewer1: answers["skill:synthetic/alpha"].reviewer1,
        reviewer2: answers["skill:synthetic/alpha"].reviewer2,
      },
    ],
  });

  // Modified description, namesake addition, and removed row are tracked separately.
  assert.deepEqual(report.changedText, [
    {
      id: "skill:synthetic/beta",
      classification: "changed-text",
      versionChanged: true,
      changedFields: ["description"],
      previousVersion: "1.0.0",
      refreshedVersion: "1.1.0",
      previousName: "beta",
      refreshedName: "beta",
      previousDescription: "Original description for beta.",
      refreshedDescription: "Updated description for beta.",
      reviewer1: answers["skill:synthetic/beta"].reviewer1,
      reviewer2: answers["skill:synthetic/beta"].reviewer2,
    },
  ]);
  assert.deepEqual(report.added, [
    {
      id: "skill:synthetic/alpha-copy",
      classification: "added",
      refreshedVersion: "1.0.0",
      refreshedName: "alpha",
      refreshedDescription: "Unchanged multiline\ndescription for alpha.",
    },
  ]);
  assert.deepEqual(report.removed, [
    {
      id: "skill:synthetic/gamma",
      classification: "removed",
      previousVersion: "1.0.0",
      previousName: "gamma",
      previousDescription: "Retired synthetic listing.",
      reviewer1: answers["skill:synthetic/gamma"].reviewer1,
      reviewer2: answers["skill:synthetic/gamma"].reviewer2,
    },
  ]);

  assert.deepEqual(report.needsFreshReview, {
    count: 2,
    refreshedDenominator: 3,
    share: 2 / 3,
    rows: [
      { id: "skill:synthetic/alpha-copy", reason: "added" },
      {
        id: "skill:synthetic/beta",
        reason: "changed-text",
        changedFields: ["description"],
        versionChanged: true,
      },
    ],
    priorAgreement: {
      denominator: 1,
      agreed: 0,
      disagreed: 1,
      rate: 0,
    },
    priorDisagreements: [
      {
        id: "skill:synthetic/beta",
        classification: "changed-text",
        name: "beta",
        description: "Original description for beta.",
        previousVersion: "1.0.0",
        refreshedVersion: "1.1.0",
        reviewer1: answers["skill:synthetic/beta"].reviewer1,
        reviewer2: answers["skill:synthetic/beta"].reviewer2,
      },
    ],
  });

  // Fresh blind worksheets remain blank, separate by reviewer, and round-trip cleanly.
  assert.equal(
    report.freshReviewWorksheet.reviewers.reviewer1.reviewer,
    "reviewer-1",
  );
  assert.equal(
    report.freshReviewWorksheet.reviewers.reviewer2.reviewer,
    "reviewer-2",
  );
  for (const reviewerKey of ["reviewer1", "reviewer2"]) {
    const sheet = report.freshReviewWorksheet.reviewers[reviewerKey];
    assert.deepEqual(
      sheet.items.map((item) => item.id),
      ["skill:synthetic/alpha-copy", "skill:synthetic/beta"],
    );
    for (const item of sheet.items) {
      assert.equal(item.category, "");
      assert.equal(item.reason, "");
      assert.equal(Object.hasOwn(item, "version"), false);
      assert.equal(Object.hasOwn(item, "sources"), false);
    }
    const freshText = exportCategoryReviewWorksheetText(sheet);
    const reimported = importCategoryReviewWorksheetText(sheet, freshText);
    assert.equal(reimported.accepted, true);
    assert.equal(reimported.complete, false);
    assert.deepEqual(reimported.issues, []);
    assert.deepEqual(reimported.worksheet, sheet);
  }

  assert.deepEqual(originalPair, originalPairSnapshot);
});

test("preserves attribution and disagreement reasons when reviewer rows and snapshots are reordered", () => {
  const { previousListings, refreshedListings, answers } = buildScenario();
  const originalPair = createCategoryReviewWorksheet(previousListings);

  const baselinePair = roundTripReview(
    originalPair,
    answers,
    (_reviewerKey, items) => items,
  );
  const reorderedPair = roundTripReview(
    originalPair,
    answers,
    (reviewerKey, items) =>
      reviewerKey === "reviewer1"
        ? [items[2], items[0], items[1]]
        : [...items].reverse(),
  );

  const baselineReport = measureCategoryReviewVersionCarryover(
    previousListings,
    baselinePair,
    refreshedListings,
  );
  const reorderedReport = measureCategoryReviewVersionCarryover(
    [previousListings[2], previousListings[0], previousListings[1]],
    reorderedPair,
    [refreshedListings[1], refreshedListings[2], refreshedListings[0]],
  );

  assert.deepEqual(reorderedReport, baselineReport);
});

test("rejects swapped reviewers, edited descriptions, and empty Other reasons before carryover", () => {
  const { previousListings, answers } = buildScenario();
  const originalPair = createCategoryReviewWorksheet(previousListings);

  const reviewer2Doc = JSON.parse(
    exportCategoryReviewWorksheetText(originalPair.reviewers.reviewer2),
  );
  for (const item of reviewer2Doc.items) {
    item.category = answers[item.id].reviewer2.category;
    item.reason = answers[item.id].reviewer2.reason;
  }

  const swapped = importCategoryReviewWorksheetText(
    originalPair.reviewers.reviewer1,
    JSON.stringify(reviewer2Doc),
  );
  assert.equal(swapped.accepted, false);
  assert.equal(swapped.worksheet, undefined);
  assert.ok(swapped.issues.some(({ code }) => code === "wrong-reviewer"));

  const editedDescription = JSON.parse(
    exportCategoryReviewWorksheetText(originalPair.reviewers.reviewer1),
  );
  const beta = editedDescription.items.find(
    (item) => item.id === "skill:synthetic/beta",
  );
  beta.description = "Updated description for beta.";
  const descResult = importCategoryReviewWorksheetText(
    originalPair.reviewers.reviewer1,
    JSON.stringify(editedDescription),
  );
  assert.equal(descResult.accepted, false);
  assert.equal(descResult.worksheet, undefined);
  assert.ok(
    descResult.issues.some(
      ({ id, code }) =>
        id === "skill:synthetic/beta" && code === "changed-description",
    ),
  );

  const blankOther = JSON.parse(
    exportCategoryReviewWorksheetText(originalPair.reviewers.reviewer1),
  );
  const alpha = blankOther.items.find(
    (item) => item.id === "skill:synthetic/alpha",
  );
  alpha.category = "other";
  alpha.reason = "   ";
  const otherResult = importCategoryReviewWorksheetText(
    originalPair.reviewers.reviewer1,
    JSON.stringify(blankOther),
  );
  assert.equal(otherResult.accepted, false);
  assert.equal(otherResult.worksheet, undefined);
  assert.ok(
    otherResult.issues.some(
      ({ id, code }) =>
        id === "skill:synthetic/alpha" && code === "other-reason-required",
    ),
  );
});
