import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import {
  buildCategoryReviewAdjudication,
  computeCategoryWorksheetId,
  parseCategoryReviewAdjudication,
} from "../packages/core/src/category-review-adjudication.ts";

function entry(id, name, description = "Synthetic listing.") {
  const value = {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (description !== null) {
    value.description = description;
  }
  return value;
}

function answer(sheet, id, category, reason = "") {
  const item = sheet.items.find((row) => row.id === id);
  assert.ok(item, `missing worksheet row ${id}`);
  item.category = category;
  item.reason = reason;
}

function shuffleDeterministic(items, order) {
  return order.map((index) => items[index]);
}

test("joins shuffled responses by worksheet item ID and handles identical titles", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:item-alpha", "Duplicate Title", "Same visible description."),
    entry("skill:item-beta", "Duplicate Title", "Same visible description."),
    entry("skill:item-gamma", "Unique Title", null),
  ]);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "skill:item-alpha", "security", "Checks dependencies.");
  answer(reviewer2, "skill:item-alpha", "testing-and-quality", "Runs audit.");
  answer(reviewer1, "skill:item-beta", "documents-and-files", "Parses PDF.");
  answer(reviewer2, "skill:item-beta", "documents-and-files", "Handles files.");
  answer(reviewer1, "skill:item-gamma", "other", "Outside listed categories.");
  answer(
    reviewer2,
    "skill:item-gamma",
    "research-and-search",
    "Looks up docs.",
  );

  reviewer1.items = shuffleDeterministic(reviewer1.items, [2, 0, 1]);
  reviewer2.items = shuffleDeterministic(reviewer2.items, [1, 2, 0]);
  const snapshot = structuredClone(worksheets);
  const worksheetId = computeCategoryWorksheetId(worksheets);

  const resolutions = [
    {
      id: "skill:item-alpha",
      category: "security",
      reason: "Primary job is finding dependency vulnerabilities.",
      worksheetId,
    },
  ];
  const resolutionsSnapshot = structuredClone(resolutions);

  const result = buildCategoryReviewAdjudication(worksheets, resolutions, {
    worksheetId,
  });

  assert.equal(result.worksheetId, worksheetId);
  assert.deepEqual(
    result.items.map((item) => item.id),
    ["skill:item-alpha", "skill:item-beta", "skill:item-gamma"],
  );
  assert.deepEqual(result.counts, {
    total: 3,
    agreed: 1,
    unresolved: 1,
    resolved: 1,
    missing: 0,
  });

  assert.deepEqual(result.items[0], {
    id: "skill:item-alpha",
    listing: {
      name: "Duplicate Title",
      description: "Same visible description.",
    },
    status: "resolved",
    reviewer1: { category: "security", reason: "Checks dependencies." },
    reviewer2: { category: "testing-and-quality", reason: "Runs audit." },
    resolution: {
      category: "security",
      reason: "Primary job is finding dependency vulnerabilities.",
    },
  });
  assert.deepEqual(result.items[1], {
    id: "skill:item-beta",
    listing: {
      name: "Duplicate Title",
      description: "Same visible description.",
    },
    status: "agreed",
    reviewer1: { category: "documents-and-files", reason: "Parses PDF." },
    reviewer2: { category: "documents-and-files", reason: "Handles files." },
  });
  assert.deepEqual(result.items[2], {
    id: "skill:item-gamma",
    listing: { name: "Unique Title" },
    status: "unresolved",
    reviewer1: { category: "other", reason: "Outside listed categories." },
    reviewer2: { category: "research-and-search", reason: "Looks up docs." },
  });

  assert.deepEqual(worksheets, snapshot);
  assert.deepEqual(resolutions, resolutionsSnapshot);
});

test("keeps missing answers distinct and never converts missing to other", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:r1-missing", "First missing"),
    entry("skill:r2-missing", "Second missing"),
    entry("skill:both-missing", "Both missing"),
    entry("skill:both-other", "Both other"),
  ]);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "skill:r1-missing", "", "");
  answer(reviewer2, "skill:r1-missing", "other", "No clear category.");
  answer(reviewer1, "skill:r2-missing", "security", "Finds leaks.");
  answer(reviewer2, "skill:r2-missing", "", "Skipped for now.");
  answer(reviewer1, "skill:both-missing", "", "");
  answer(reviewer2, "skill:both-missing", "", "");
  answer(reviewer1, "skill:both-other", "other", "Thermostat control.");
  answer(reviewer2, "skill:both-other", "other", "Hardware control.");

  const result = buildCategoryReviewAdjudication(worksheets);

  assert.deepEqual(result.counts, {
    total: 4,
    agreed: 1,
    unresolved: 0,
    resolved: 0,
    missing: 3,
  });

  const byId = new Map(result.items.map((item) => [item.id, item]));
  assert.equal(byId.get("skill:r1-missing").status, "missing");
  assert.equal(byId.get("skill:r1-missing").reviewer1.category, "");
  assert.equal(byId.get("skill:r1-missing").reviewer2.category, "other");
  assert.equal(byId.get("skill:r2-missing").status, "missing");
  assert.equal(byId.get("skill:r2-missing").reviewer1.category, "security");
  assert.equal(byId.get("skill:r2-missing").reviewer2.category, "");
  assert.equal(
    byId.get("skill:r2-missing").reviewer2.reason,
    "Skipped for now.",
  );
  assert.equal(byId.get("skill:both-missing").status, "missing");
  assert.equal(byId.get("skill:both-missing").reviewer1.category, "");
  assert.equal(byId.get("skill:both-missing").reviewer2.category, "");
  assert.equal(byId.get("skill:both-other").status, "agreed");
  assert.equal(byId.get("skill:both-other").reviewer1.category, "other");
  assert.equal(byId.get("skill:both-other").reviewer2.category, "other");
});

test("supports a lossless JSON round trip and validates parsed output", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:a", "Alpha"),
    entry("skill:b", "Beta"),
    entry("skill:c", "Gamma"),
    entry("skill:d", "Delta"),
  ]);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "skill:a", "security", "Scan.");
  answer(reviewer2, "skill:a", "security", "Risk.");
  answer(reviewer1, "skill:b", "data-and-analysis", "Charts.");
  answer(reviewer2, "skill:b", "documents-and-files", "CSV.");
  answer(reviewer1, "skill:c", "design-and-media", "Resize.");
  answer(reviewer2, "skill:c", "writing-and-content", "Caption.");
  answer(reviewer1, "skill:d", "infrastructure", "Deploy.");
  answer(reviewer2, "skill:d", "", "");

  const worksheetId = computeCategoryWorksheetId(worksheets);
  const original = buildCategoryReviewAdjudication(worksheets, [
    {
      id: "skill:b",
      category: "data-and-analysis",
      reason: "Main job is summarizing numeric tables.",
      worksheetId,
    },
  ]);

  const roundTripped = parseCategoryReviewAdjudication(
    JSON.parse(JSON.stringify(original)),
  );
  assert.deepEqual(roundTripped, original);

  const tampered = JSON.parse(JSON.stringify(original));
  tampered.items[0].status = "unresolved";
  assert.throws(
    () => parseCategoryReviewAdjudication(tampered),
    /agreed|status|mismatch/i,
  );
});

test("validates category names in both worksheets and resolutions", () => {
  const worksheets = createCategoryReviewWorksheet([entry("skill:a", "Alpha")]);
  worksheets.reviewers.reviewer1.items[0].category = "not-a-category";
  assert.throws(
    () => buildCategoryReviewAdjudication(worksheets),
    /reviewer1.*category/i,
  );

  const clean = createCategoryReviewWorksheet([entry("skill:a", "Alpha")]);
  answer(clean.reviewers.reviewer1, "skill:a", "security", "One.");
  answer(clean.reviewers.reviewer2, "skill:a", "other", "Two.");
  assert.throws(
    () =>
      buildCategoryReviewAdjudication(clean, [
        { id: "skill:a", category: "made-up", reason: "Invalid." },
      ]),
    /resolutions\[0\]\.category/i,
  );
  assert.throws(
    () =>
      buildCategoryReviewAdjudication(clean, [
        { id: "skill:a", category: "", reason: "Blank is not a resolution." },
      ]),
    /resolutions\[0\]\.category/i,
  );
  assert.throws(
    () =>
      buildCategoryReviewAdjudication(clean, [
        { id: "skill:a", category: "security", reason: "   " },
      ]),
    /resolutions\[0\]\.reason/i,
  );
});

test("rejects duplicate resolutions and resolutions for a different worksheet", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:a", "Alpha"),
    entry("skill:b", "Beta"),
  ]);
  const otherWorksheets = createCategoryReviewWorksheet([
    entry("skill:a", "Different Name"),
    entry("skill:b", "Beta"),
  ]);
  answer(worksheets.reviewers.reviewer1, "skill:a", "security", "One.");
  answer(worksheets.reviewers.reviewer2, "skill:a", "other", "Two.");
  answer(worksheets.reviewers.reviewer1, "skill:b", "security", "Three.");
  answer(worksheets.reviewers.reviewer2, "skill:b", "communication", "Four.");

  const otherId = computeCategoryWorksheetId(otherWorksheets);
  assert.notEqual(computeCategoryWorksheetId(worksheets), otherId);

  assert.throws(
    () =>
      buildCategoryReviewAdjudication(worksheets, [
        { id: "skill:a", category: "security", reason: "First." },
        { id: "skill:a", category: "other", reason: "Second." },
      ]),
    /duplicate resolution/i,
  );

  assert.throws(
    () =>
      buildCategoryReviewAdjudication(worksheets, [
        {
          id: "skill:a",
          category: "security",
          reason: "Wrong worksheet.",
          worksheetId: otherId,
        },
      ]),
    /different worksheet/i,
  );

  assert.throws(
    () =>
      buildCategoryReviewAdjudication(worksheets, [], {
        worksheetId: otherId,
      }),
    /different worksheet/i,
  );

  assert.throws(
    () =>
      buildCategoryReviewAdjudication(worksheets, [
        { id: "skill:unknown", category: "security", reason: "Unknown item." },
      ]),
    /unknown worksheet item.*skill:unknown/i,
  );
});

test("rejects resolutions attached to agreed or missing items", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:agreed", "Agreed"),
    entry("skill:missing", "Missing"),
  ]);
  answer(worksheets.reviewers.reviewer1, "skill:agreed", "security", "Yes.");
  answer(worksheets.reviewers.reviewer2, "skill:agreed", "security", "Yes.");
  answer(worksheets.reviewers.reviewer1, "skill:missing", "security", "Yes.");
  answer(worksheets.reviewers.reviewer2, "skill:missing", "", "");

  assert.throws(
    () =>
      buildCategoryReviewAdjudication(worksheets, [
        {
          id: "skill:agreed",
          category: "other",
          reason: "Should not override agreement.",
        },
      ]),
    /agreed/i,
  );

  assert.throws(
    () =>
      buildCategoryReviewAdjudication(worksheets, [
        {
          id: "skill:missing",
          category: "other",
          reason: "Should not replace missing answer.",
        },
      ]),
    /missing/i,
  );
});

test("rejects mismatched worksheet item sets and changed visible listings", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:a", "Alpha"),
    entry("skill:b", "Beta"),
  ]);
  worksheets.reviewers.reviewer2.items =
    worksheets.reviewers.reviewer2.items.filter((row) => row.id !== "skill:b");
  assert.throws(
    () => buildCategoryReviewAdjudication(worksheets),
    /same item IDs|skill:b/i,
  );

  const changed = createCategoryReviewWorksheet([entry("skill:a", "Alpha")]);
  changed.reviewers.reviewer2.items[0].name = "Alpha Revised";
  assert.throws(
    () => buildCategoryReviewAdjudication(changed),
    /visible listing.*skill:a/i,
  );
});

test("rejects malformed inputs, duplicate worksheet IDs, and sparse arrays", () => {
  const worksheets = createCategoryReviewWorksheet([entry("skill:a", "Alpha")]);
  worksheets.reviewers.reviewer1.items.push({
    ...worksheets.reviewers.reviewer1.items[0],
  });
  assert.throws(
    () => buildCategoryReviewAdjudication(worksheets),
    /duplicate.*skill:a/i,
  );

  const clean = createCategoryReviewWorksheet([entry("skill:a", "Alpha")]);
  answer(clean.reviewers.reviewer1, "skill:a", "security", "One.");
  answer(clean.reviewers.reviewer2, "skill:a", "other", "Two.");
  const sparse = [];
  sparse[1] = { id: "skill:a", category: "security", reason: "Hole." };
  assert.throws(
    () => buildCategoryReviewAdjudication(clean, sparse),
    /missing/i,
  );

  assert.throws(
    () =>
      buildCategoryReviewAdjudication({
        ...clean,
        extra: true,
      }),
    /unknown key extra/i,
  );
});

test("computeCategoryWorksheetId is invariant to worksheet item ordering", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:a", "Alpha", "First."),
    entry("skill:b", "Beta", "Second."),
  ]);
  const firstId = computeCategoryWorksheetId(worksheets);
  worksheets.reviewers.reviewer1.items.reverse();
  worksheets.reviewers.reviewer2.items.reverse();
  assert.equal(computeCategoryWorksheetId(worksheets), firstId);
});
