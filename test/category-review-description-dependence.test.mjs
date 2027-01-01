import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategoryReviewDescriptionDependence } from "../packages/core/src/category-review-description-dependence.ts";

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

function worksheetFor(entries) {
  return createCategoryReviewWorksheet(
    entries.map((entry) =>
      typeof entry.description === "string" && entry.description.trim() === ""
        ? Object.fromEntries(
            Object.entries(entry).filter(([key]) => key !== "description"),
          )
        : entry,
    ),
  );
}

test("groups by checked description and joins shuffled homonyms strictly by ID", () => {
  const entries = [
    makeEntry("skill:short/1", "same-name", undefined),
    makeEntry("skill:blank/1", "same-name", "  \n "),
    makeEntry(
      "skill:text/1",
      "same-name",
      "A substantive synthetic description.",
    ),
    makeEntry("skill:text/2", "described", "Another synthetic description."),
  ];
  const worksheets = worksheetFor(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  answer(reviewer1, "skill:short/1", "other", "No fixed category fits.");
  answer(reviewer2, "skill:short/1", "other", "Outside the list.");
  answer(reviewer1, "skill:blank/1", "security", "Checks dependencies.");
  answer(reviewer2, "skill:blank/1", "testing-and-quality", "Runs tests.");
  answer(reviewer1, "skill:text/1", "software-development", "Builds tools.");
  answer(
    reviewer2,
    "skill:text/1",
    "software-development",
    "Creates software.",
  );
  answer(reviewer1, "skill:text/2", "research-and-search", "Finds sources.");

  reviewer1.items.reverse();
  reviewer2.items = [
    reviewer2.items[2],
    reviewer2.items[0],
    reviewer2.items[3],
    reviewer2.items[1],
  ];

  const report = reportCategoryReviewDescriptionDependence(worksheets, entries);

  assert.deepEqual(report.missingOrBlankDescription, {
    rowCount: 2,
    pairedCount: 2,
    incompleteCount: 0,
    agreedCount: 1,
    disputedCount: 1,
    agreementRate: 0.5,
    agreements: [
      {
        id: "skill:short/1",
        name: "same-name",
        reviewer1: { category: "other", reason: "No fixed category fits." },
        reviewer2: { category: "other", reason: "Outside the list." },
      },
    ],
    disagreements: [
      {
        id: "skill:blank/1",
        name: "same-name",
        reviewer1: { category: "security", reason: "Checks dependencies." },
        reviewer2: { category: "testing-and-quality", reason: "Runs tests." },
      },
    ],
    incompleteReviews: [],
  });
  assert.deepEqual(report.substantiveDescription, {
    rowCount: 2,
    pairedCount: 1,
    incompleteCount: 1,
    agreedCount: 1,
    disputedCount: 0,
    agreementRate: 1,
    agreements: [
      {
        id: "skill:text/1",
        name: "same-name",
        reviewer1: {
          category: "software-development",
          reason: "Builds tools.",
        },
        reviewer2: {
          category: "software-development",
          reason: "Creates software.",
        },
      },
    ],
    disagreements: [],
    incompleteReviews: [
      {
        id: "skill:text/2",
        name: "described",
        reviewer1: {
          category: "research-and-search",
          reason: "Finds sources.",
        },
        reviewer2: { category: "", reason: "" },
      },
    ],
  });
});

test("returns empty groups with null rates and supports unequal group sizes", () => {
  const emptyWorksheets = createCategoryReviewWorksheet([]);
  const empty = reportCategoryReviewDescriptionDependence(emptyWorksheets, []);
  for (const group of [
    empty.missingOrBlankDescription,
    empty.substantiveDescription,
  ]) {
    assert.equal(group.rowCount, 0);
    assert.equal(group.pairedCount, 0);
    assert.equal(group.incompleteCount, 0);
    assert.equal(group.agreementRate, null);
    assert.deepEqual(group.agreements, []);
    assert.deepEqual(group.disagreements, []);
    assert.deepEqual(group.incompleteReviews, []);
  }

  const entries = [
    makeEntry("skill:blank", "blank", " \t "),
    makeEntry("skill:missing", "missing", undefined),
  ];
  const worksheets = worksheetFor(entries);
  const oneSubstantive = makeEntry(
    "skill:described",
    "described",
    "Useful description.",
  );
  const unevenEntries = [...entries, oneSubstantive];
  const unevenSheets = worksheetFor(unevenEntries);
  answer(unevenSheets.reviewers.reviewer1, "skill:blank", "other", "No fit.");
  const uneven = reportCategoryReviewDescriptionDependence(
    unevenSheets,
    unevenEntries,
  );
  assert.equal(uneven.missingOrBlankDescription.rowCount, 2);
  assert.equal(uneven.substantiveDescription.rowCount, 1);
  assert.equal(uneven.missingOrBlankDescription.incompleteCount, 2);
  assert.equal(
    uneven.missingOrBlankDescription.incompleteReviews[0].reviewer1.category,
    "other",
  );
  assert.equal(
    uneven.missingOrBlankDescription.incompleteReviews[0].reviewer2.category,
    "",
  );
});

test("rejects mismatched reviewer inventories and entry inventory", () => {
  const entries = [makeEntry("skill:a", "alpha", "Description.")];
  const worksheets = createCategoryReviewWorksheet(entries);

  const missingReviewerItem = structuredClone(worksheets);
  missingReviewerItem.reviewers.reviewer2.items = [];
  assert.throws(
    () =>
      reportCategoryReviewDescriptionDependence(missingReviewerItem, entries),
    /reviewer-2 is missing IDs: skill:a/,
  );

  const unknownReviewerItem = structuredClone(worksheets);
  unknownReviewerItem.reviewers.reviewer1.items[0].id = "skill:ghost";
  assert.throws(
    () =>
      reportCategoryReviewDescriptionDependence(unknownReviewerItem, entries),
    /reviewer-1 has unknown IDs: skill:ghost/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionDependence(worksheets, [
        makeEntry("skill:other", "other", "Description."),
      ]),
    /reviewer-1 has unknown IDs: skill:a/,
  );
});
