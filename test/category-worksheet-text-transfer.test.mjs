import assert from "node:assert/strict";
import test from "node:test";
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
      value: [{ verb: "scan", object: "packages" }],
      origin: "worked-out",
    },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function fixture() {
  return createCategoryReviewWorksheet([
    makeEntry(
      "skill:synthetic/a",
      "alpha",
      "First line.\nSecond: line, with punctuation!",
    ),
    makeEntry("skill:synthetic/b", "beta", "Second synthetic listing."),
  ]);
}

test("exports and reads one reviewer document with multiline text intact", () => {
  const original = fixture();
  const worksheet = structuredClone(original.reviewers.reviewer1);
  worksheet.items[0].category = "other";
  worksheet.items[0].reason =
    "No fixed category fits; it spans\nmultiple lines.";
  const text = exportCategoryReviewWorksheetText(worksheet);

  assert.match(text, /First line\.\\nSecond: line, with punctuation!/);
  assert.doesNotMatch(text, /worked-out|tasks|sources/);
  const result = importCategoryReviewWorksheetText(
    original.reviewers.reviewer1,
    text,
  );

  assert.equal(result.accepted, true);
  assert.equal(result.complete, false);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.worksheet, worksheet);
});

test("accepts reordered completed rows and retains other reasons", () => {
  const original = fixture();
  const worksheet = structuredClone(original.reviewers.reviewer2);
  worksheet.items.reverse();
  worksheet.items[0].category = "other";
  worksheet.items[0].reason = "Outside the fixed choices.";
  worksheet.items[1].category = "security";
  const result = importCategoryReviewWorksheetText(
    original.reviewers.reviewer2,
    exportCategoryReviewWorksheetText(worksheet),
  );

  assert.equal(result.accepted, true);
  assert.equal(result.complete, true);
  assert.deepEqual(
    result.worksheet.items.map(({ id }) => id),
    ["skill:synthetic/b", "skill:synthetic/a"],
  );
});

test("names missing, duplicate, added, and changed rows and rejects invalid categories", () => {
  const original = fixture().reviewers.reviewer1;
  const edited = structuredClone(original);
  edited.items = [
    { ...edited.items[0], name: "renamed" },
    { ...edited.items[0], name: "alpha" },
    { ...edited.items[1], id: "skill:synthetic/extra" },
  ];
  edited.items[1].category = "not-a-category";
  const result = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(edited),
  );

  assert.equal(result.accepted, false);
  assert.equal(result.worksheet, undefined);
  assert.deepEqual(
    result.issues.map(({ id, code }) => `${id}:${code}`),
    [
      "skill:synthetic/a:duplicate",
      "skill:synthetic/a:changed-name",
      "skill:synthetic/a:invalid-category",
      "skill:synthetic/b:missing",
      "skill:synthetic/extra:added",
    ],
  );
});

test("the two reviewers can return different decisions for the same listing", () => {
  const original = fixture();
  const first = structuredClone(original.reviewers.reviewer1);
  const second = structuredClone(original.reviewers.reviewer2);
  for (const item of first.items) item.category = "security";
  for (const item of second.items) {
    item.category = "other";
    item.reason = "No single fixed category fits.";
  }

  const one = importCategoryReviewWorksheetText(
    original.reviewers.reviewer1,
    exportCategoryReviewWorksheetText(first),
  );
  const two = importCategoryReviewWorksheetText(
    original.reviewers.reviewer2,
    exportCategoryReviewWorksheetText(second),
  );

  assert.equal(one.accepted, true);
  assert.equal(two.accepted, true);
  assert.notEqual(
    one.worksheet.items[0].category,
    two.worksheet.items[0].category,
  );
});

test("rejects malformed documents and wrong reviewer documents", () => {
  const original = fixture().reviewers.reviewer1;
  assert.equal(
    importCategoryReviewWorksheetText(original, "{").accepted,
    false,
  );
  const otherReviewer = structuredClone(original);
  otherReviewer.reviewer = "reviewer-2";
  const result = importCategoryReviewWorksheetText(
    original,
    JSON.stringify(otherReviewer),
  );
  assert.equal(result.accepted, false);
  assert.ok(result.issues.some(({ code }) => code === "wrong-reviewer"));
});
