import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import {
  exportCategoryReviewWorksheetText,
  importCategoryReviewWorksheetText,
} from "../packages/core/src/category-worksheet-text-transfer.ts";

function makeEntry(id, name, description, extra = {}) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    category: { value: "security", origin: "worked-out" },
    tasks: {
      value: [{ verb: "classify", object: "synthetic entries" }],
      origin: "worked-out",
    },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function makeFixture() {
  return createCategoryReviewWorksheet([
    makeEntry(
      "skill:synthetic/unicode",
      "café-tool",
      "Résumé für 日本語 🔍\r\nSecond line with café\u0301.",
    ),
    makeEntry("skill:synthetic/plain", "plain-tool", "Simple synthetic entry."),
    makeEntry("skill:synthetic/no-desc", "bare-tool", undefined),
  ]);
}

function makeSparseCategories(holeIndex = 2) {
  const categories = [...CATEGORIES];
  delete categories[holeIndex];
  return categories;
}

test("rejects holes in the fixed category list on export and import baseline", () => {
  const original = makeFixture().reviewers.reviewer1;
  const sparse = structuredClone(original);
  sparse.categories = makeSparseCategories(0);

  assert.throws(
    () => exportCategoryReviewWorksheetText(sparse),
    TypeError,
    "export must reject a sparse category array",
  );
  assert.throws(
    () =>
      importCategoryReviewWorksheetText(
        sparse,
        exportCategoryReviewWorksheetText(original),
      ),
    TypeError,
    "import must reject a sparse original category array",
  );

  const sparseMid = structuredClone(original);
  sparseMid.categories = makeSparseCategories(
    Math.floor(CATEGORIES.length / 2),
  );
  assert.throws(() => exportCategoryReviewWorksheetText(sparseMid), TypeError);

  const sparseEnd = structuredClone(original);
  sparseEnd.categories = makeSparseCategories(CATEGORIES.length - 1);
  assert.throws(() => exportCategoryReviewWorksheetText(sparseEnd), TypeError);
});

test("rejects sparse, reordered, truncated, and altered category lists on import", () => {
  const original = makeFixture().reviewers.reviewer1;

  const sparseJsonCategories = [...CATEGORIES];
  sparseJsonCategories[1] = null;
  const withNullHole = structuredClone(original);
  withNullHole.categories = sparseJsonCategories;
  const nullHoleResult = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(withNullHole),
  );
  assert.equal(nullHoleResult.accepted, false);
  assert.equal(nullHoleResult.complete, false);
  assert.deepEqual(
    nullHoleResult.issues.map((issue) => issue.code),
    ["invalid-categories"],
  );

  const reordered = structuredClone(original);
  reordered.categories = [...CATEGORIES].reverse();
  assert.throws(() => exportCategoryReviewWorksheetText(reordered), TypeError);
  const reorderedResult = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(reordered),
  );
  assert.equal(reorderedResult.accepted, false);
  assert.deepEqual(
    reorderedResult.issues.map((issue) => issue.code),
    ["invalid-categories"],
  );

  const truncated = structuredClone(original);
  truncated.categories = CATEGORIES.slice(0, -1);
  assert.throws(() => exportCategoryReviewWorksheetText(truncated), TypeError);
  const truncatedResult = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(truncated),
  );
  assert.equal(truncatedResult.accepted, false);
  assert.deepEqual(
    truncatedResult.issues.map((issue) => issue.code),
    ["invalid-categories"],
  );
});

test("rejects unknown categories on both export and import", () => {
  const original = makeFixture().reviewers.reviewer1;
  for (const badCategory of [
    "not-a-category",
    "SECURITY",
    "security ",
    "__proto__",
  ]) {
    const edited = structuredClone(original);
    edited.items[0].category = badCategory;

    assert.throws(
      () => exportCategoryReviewWorksheetText(edited),
      TypeError,
      `export must reject unknown category ${JSON.stringify(badCategory)}`,
    );

    const result = importCategoryReviewWorksheetText(
      original,
      JSON.stringify(edited),
    );
    assert.equal(result.accepted, false);
    assert.equal(result.complete, false);
    assert.equal(result.worksheet, undefined);
    assert.deepEqual(
      result.issues.map((issue) => `${issue.id}:${issue.code}`),
      [`${edited.items[0].id}:invalid-category`],
    );
  }
});

test("rejects category other with blank or whitespace explanation on both export and import", () => {
  const original = makeFixture().reviewers.reviewer1;
  for (const blankReason of ["", "   ", "\t\r\n  "]) {
    const edited = structuredClone(original);
    edited.items[1].category = "other";
    edited.items[1].reason = blankReason;

    assert.throws(
      () => exportCategoryReviewWorksheetText(edited),
      TypeError,
      `export must reject blank other reason ${JSON.stringify(blankReason)}`,
    );

    const result = importCategoryReviewWorksheetText(
      original,
      JSON.stringify(edited),
    );
    assert.equal(result.accepted, false);
    assert.equal(result.complete, false);
    assert.equal(result.worksheet, undefined);
    assert.deepEqual(
      result.issues.map((issue) => `${issue.id}:${issue.code}`),
      [`${edited.items[1].id}:other-reason-required`],
    );
  }
});

test("keeps unfinished blank choices transferable and round-trips incomplete reviews", () => {
  const original = makeFixture().reviewers.reviewer1;
  const blankText = exportCategoryReviewWorksheetText(original);
  const blankResult = importCategoryReviewWorksheetText(original, blankText);

  assert.equal(blankResult.accepted, true);
  assert.equal(blankResult.complete, false);
  assert.deepEqual(blankResult.issues, []);
  assert.deepEqual(blankResult.worksheet, original);

  const partial = structuredClone(original);
  partial.items[0].category = "documents-and-files";
  partial.items[1].category = "other";
  partial.items[1].reason = "Synthetic item spans two categories.";
  // partial.items[2] intentionally stays blank

  const partialText = exportCategoryReviewWorksheetText(partial);
  const partialResult = importCategoryReviewWorksheetText(
    original,
    partialText,
  );
  assert.equal(partialResult.accepted, true);
  assert.equal(partialResult.complete, false);
  assert.deepEqual(partialResult.issues, []);
  assert.deepEqual(partialResult.worksheet, partial);
});

test("round-trips Unicode descriptions, reordered items, and two reviewers with different labels", () => {
  const pair = makeFixture();
  const sheet1 = structuredClone(pair.reviewers.reviewer1);
  const sheet2 = structuredClone(pair.reviewers.reviewer2);

  sheet1.items = [sheet1.items[2], sheet1.items[0], sheet1.items[1]];
  sheet1.items[0].category = "infrastructure";
  sheet1.items[1].category = "writing-and-content";
  sheet1.items[2].category = "other";
  sheet1.items[2].reason = "Überprüfung 日本語 note";

  sheet2.items = [sheet2.items[1], sheet2.items[2], sheet2.items[0]];
  sheet2.items[0].category = "data-and-analysis";
  sheet2.items[1].category = "other";
  sheet2.items[1].reason = "Does not fit one synthetic group.";
  sheet2.items[2].category = "research-and-search";

  const exported1 = exportCategoryReviewWorksheetText(sheet1);
  const exported2 = exportCategoryReviewWorksheetText(sheet2);

  const imported1 = importCategoryReviewWorksheetText(
    pair.reviewers.reviewer1,
    exported1,
  );
  const imported2 = importCategoryReviewWorksheetText(
    pair.reviewers.reviewer2,
    exported2,
  );

  assert.equal(imported1.accepted, true);
  assert.equal(imported1.complete, true);
  assert.deepEqual(imported1.worksheet, sheet1);

  assert.equal(imported2.accepted, true);
  assert.equal(imported2.complete, true);
  assert.deepEqual(imported2.worksheet, sheet2);

  // Reviewer isolation: cross-reviewer imports must be rejected
  const cross1 = importCategoryReviewWorksheetText(
    pair.reviewers.reviewer1,
    exported2,
  );
  const cross2 = importCategoryReviewWorksheetText(
    pair.reviewers.reviewer2,
    exported1,
  );
  assert.equal(cross1.accepted, false);
  assert.deepEqual(
    cross1.issues.map((issue) => issue.code),
    ["wrong-reviewer"],
  );
  assert.equal(cross2.accepted, false);
  assert.deepEqual(
    cross2.issues.map((issue) => issue.code),
    ["wrong-reviewer"],
  );

  // Verify the original blank sheets were not mutated
  assert.ok(pair.reviewers.reviewer1.items.every((row) => row.category === ""));
  assert.ok(pair.reviewers.reviewer2.items.every((row) => row.category === ""));
});

test("preserves existing import issue codes for malformed edits", () => {
  const original = makeFixture().reviewers.reviewer1;
  const edited = structuredClone(original);
  edited.reviewer = "reviewer-2";
  edited.categories = [...CATEGORIES].slice(0, -1);
  edited.items = [
    {
      ...edited.items[0],
      name: "changed",
      description: "altered",
      category: "invalid-cat",
    },
    {
      ...edited.items[0],
      category: "other",
      reason: "   ",
    },
    {
      id: "skill:synthetic/extra",
      name: "extra",
      category: "security",
      reason: "",
    },
  ];
  // edited.items[1] and edited.items[2] from original are missing

  const result = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(edited),
  );
  assert.equal(result.accepted, false);
  assert.equal(result.complete, false);
  assert.equal(result.worksheet, undefined);

  const codes = result.issues.map((issue) => issue.code);
  assert.ok(codes.includes("wrong-reviewer"));
  assert.ok(codes.includes("invalid-categories"));
  assert.ok(codes.includes("added"));
  assert.ok(codes.includes("missing"));
  assert.ok(codes.includes("duplicate"));
  assert.ok(codes.includes("changed-name"));
  assert.ok(codes.includes("changed-description"));
  assert.ok(codes.includes("invalid-category"));
  assert.ok(codes.includes("other-reason-required"));
});
