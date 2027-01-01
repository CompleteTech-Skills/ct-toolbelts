import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import {
  exportCategoryReviewWorksheetText,
  importCategoryReviewWorksheetText,
} from "../packages/core/src/category-worksheet-text-transfer.ts";
import { auditWorksheetIndistinguishableListings } from "../packages/core/src/worksheet-indistinguishable-listings.ts";

const described = {
  name: "Helper",
  description: "Check a document.",
  ids: ["a", "b"],
};
const undescribed = { name: "Helper", ids: ["c", "d"] };

// Every row moves, and the reviewers return each pair in opposite orders.
const firstOrder = ["d", "e", "b", "a", "c"];
const secondOrder = ["c", "a", "e", "b", "d"];

function listing(id, description) {
  return {
    id,
    name: "Helper",
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function fixture() {
  const blank = createCategoryReviewWorksheet([
    listing("a", described.description),
    listing("b", described.description),
    listing("c"),
    listing("d"),
    listing("e", "Draft a message."),
  ]);
  const filled = structuredClone(blank);
  const answers = {
    a: ["documents-and-files", "documents-and-files"],
    b: ["testing-and-quality", "documents-and-files"],
    c: ["research-and-search", "other"],
    d: ["research-and-search", "research-and-search"],
    // Disagreement on a unique row should stay out of the twin audit.
    e: ["communication", "writing-and-content"],
  };
  for (const item of filled.reviewers.reviewer1.items) {
    item.category = answers[item.id][0];
  }
  for (const item of filled.reviewers.reviewer2.items) {
    item.category = answers[item.id][1];
    if (item.category === "other")
      item.reason = "The name gives no clear task.";
  }
  return { blank, filled };
}

function row(sheet, id) {
  return sheet.items.find((item) => item.id === id);
}

function reorderedDocument(sheet, order) {
  const document = JSON.parse(exportCategoryReviewWorksheetText(sheet));
  document.items = order.map((id) => row(document, id));
  return document;
}

function transfer(original, filled, order, complete) {
  const document = reorderedDocument(filled, order);
  const result = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(document),
  );
  assert.deepEqual(result, {
    accepted: true,
    complete,
    issues: [],
    worksheet: { ...filled, items: order.map((id) => row(filled, id)) },
  });
  return result.worksheet;
}

function compareAudits(blank, filled, secondComplete) {
  const before = auditWorksheetIndistinguishableListings(filled);
  const reviewer1 = transfer(
    blank.reviewers.reviewer1,
    filled.reviewers.reviewer1,
    firstOrder,
    true,
  );
  const reviewer2 = transfer(
    blank.reviewers.reviewer2,
    filled.reviewers.reviewer2,
    secondOrder,
    secondComplete,
  );
  const after = auditWorksheetIndistinguishableListings({
    categories: blank.categories,
    reviewers: { reviewer1, reviewer2 },
  });
  assert.deepEqual(after, before);
  return after;
}

test("independent text reordering preserves twin groups and disagreements by ID", () => {
  const { blank, filled } = fixture();
  const report = compareAudits(blank, filled, true);
  assert.deepEqual(report, {
    indistinguishableRows: [undescribed, described],
    withinReviewerDisagreements: [
      {
        ...undescribed,
        reviewer: "reviewer-2",
        choices: [
          { category: "other", ids: ["c"] },
          { category: "research-and-search", ids: ["d"] },
        ],
      },
      {
        ...described,
        reviewer: "reviewer-1",
        choices: [
          { category: "documents-and-files", ids: ["a"] },
          { category: "testing-and-quality", ids: ["b"] },
        ],
      },
    ],
    betweenReviewerDisagreements: [
      {
        ...undescribed,
        entryId: "c",
        reviewer1Category: "research-and-search",
        reviewer2Category: "other",
      },
      {
        ...described,
        entryId: "b",
        reviewer1Category: "testing-and-quality",
        reviewer2Category: "documents-and-files",
      },
    ],
  });
});

test("a blank twin answer survives transfer and leaves the second review incomplete", () => {
  const { blank, filled } = fixture();
  row(filled.reviewers.reviewer2, "a").category = "";
  const report = compareAudits(blank, filled, false);
  assert.deepEqual(
    report.betweenReviewerDisagreements.find((item) => item.entryId === "a"),
    {
      ...described,
      entryId: "a",
      reviewer1Category: "documents-and-files",
      reviewer2Category: "",
    },
  );
});

function assertRejected(edit, expectedIssues) {
  const { blank, filled } = fixture();
  const original = blank.reviewers.reviewer1;
  const snapshot = structuredClone(original);
  const document = reorderedDocument(filled.reviewers.reviewer1, firstOrder);
  edit(document);
  const result = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(document),
  );
  assert.equal(result.accepted, false);
  assert.equal(result.complete, false);
  assert.equal(result.worksheet, undefined);
  assert.deepEqual(
    result.issues.map(({ code, id }) => ({ code, id })),
    expectedIssues,
  );
  assert.deepEqual(original, snapshot);
}

test("changing one twin's description identifies the edited ID", () => {
  assertRejected(
    (document) => {
      row(document, "b").description = "Draft a message.";
    },
    [{ code: "changed-description", id: "b" }],
  );
});

test("replacing an undescribed twin's ID reports both duplicate and missing IDs", () => {
  assertRejected(
    (document) => {
      row(document, "d").id = "c";
    },
    [
      { code: "duplicate", id: "c" },
      { code: "missing", id: "d" },
    ],
  );
});
