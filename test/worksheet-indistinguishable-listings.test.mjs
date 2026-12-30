import assert from "node:assert/strict";
import test from "node:test";
import { auditWorksheetIndistinguishableListings } from "../packages/core/src/worksheet-indistinguishable-listings.ts";

function item(id, name, description, category = "") {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    category,
    reason: "",
  };
}

function worksheet(reviewer1Items, reviewer2Items = reviewer1Items) {
  return {
    categories: ["documents-and-files", "other", "security"],
    reviewers: {
      reviewer1: {
        reviewer: "reviewer-1",
        categories: ["documents-and-files", "other", "security"],
        items: reviewer1Items,
      },
      reviewer2: {
        reviewer: "reviewer-2",
        categories: ["documents-and-files", "other", "security"],
        items: reviewer2Items,
      },
    },
  };
}

test("groups exact visible name and description pairs, preserving absent descriptions", () => {
  const rows = [
    item("no-desc-a", "Twin", undefined),
    item("no-desc-b", "Twin", undefined),
    item("empty-desc", "Twin", ""),
    item("same-desc", "Twin", "Reads sample files."),
    item("same-desc-2", "Twin", "Reads sample files."),
    item("other-desc", "Twin", "Writes sample files."),
  ];

  const report = auditWorksheetIndistinguishableListings(worksheet(rows));

  assert.deepEqual(report.indistinguishableRows, [
    { name: "Twin", ids: ["no-desc-a", "no-desc-b"] },
    {
      name: "Twin",
      description: "Reads sample files.",
      ids: ["same-desc", "same-desc-2"],
    },
  ]);
  assert.deepEqual(report.withinReviewerDisagreements, []);
  assert.deepEqual(report.betweenReviewerDisagreements, []);
});

test("reports blank versus answered choices within a reviewer and differences between reviewers separately", () => {
  const first = [
    item("a", "Duplicate", "Same visible text", ""),
    item("b", "Duplicate", "Same visible text", "security"),
    item("c", "Duplicate", "Same visible text", "other"),
  ];
  const second = [
    item("c", "Duplicate", "Same visible text", "security"),
    item("b", "Duplicate", "Same visible text", "documents-and-files"),
    item("a", "Duplicate", "Same visible text", ""),
  ];

  const report = auditWorksheetIndistinguishableListings(
    worksheet(first, second),
  );

  assert.deepEqual(report.withinReviewerDisagreements, [
    {
      name: "Duplicate",
      description: "Same visible text",
      ids: ["a", "b", "c"],
      reviewer: "reviewer-1",
      choices: [
        { category: "", ids: ["a"] },
        { category: "other", ids: ["c"] },
        { category: "security", ids: ["b"] },
      ],
    },
    {
      name: "Duplicate",
      description: "Same visible text",
      ids: ["a", "b", "c"],
      reviewer: "reviewer-2",
      choices: [
        { category: "", ids: ["a"] },
        { category: "documents-and-files", ids: ["b"] },
        { category: "security", ids: ["c"] },
      ],
    },
  ]);
  assert.deepEqual(report.betweenReviewerDisagreements, [
    {
      name: "Duplicate",
      description: "Same visible text",
      ids: ["a", "b", "c"],
      entryId: "b",
      reviewer1Category: "security",
      reviewer2Category: "documents-and-files",
    },
    {
      name: "Duplicate",
      description: "Same visible text",
      ids: ["a", "b", "c"],
      entryId: "c",
      reviewer1Category: "other",
      reviewer2Category: "security",
    },
  ]);
});

test("does not report consistent choices and is invariant to worksheet order", () => {
  const rows = [
    item("z", "Twin", "Informative text", "security"),
    item("a", "Twin", "Informative text", "security"),
  ];
  const expected = auditWorksheetIndistinguishableListings(worksheet(rows));
  const reordered = auditWorksheetIndistinguishableListings(
    worksheet([...rows].reverse(), [...rows].reverse()),
  );

  assert.deepEqual(reordered, expected);
  assert.deepEqual(expected.withinReviewerDisagreements, []);
  assert.deepEqual(expected.betweenReviewerDisagreements, []);
});
