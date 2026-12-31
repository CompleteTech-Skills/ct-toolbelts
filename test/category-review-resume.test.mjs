import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { resumeCategoryReviewWorksheet } from "../packages/core/src/category-review-resume.ts";

function makeEntry(id, name, description, extra = {}) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function previousFor(entries) {
  const previous = createCategoryReviewWorksheet(entries);
  previous.reviewers.reviewer1.items.forEach((item, index) => {
    item.category = index % 2 ? "research-and-search" : "documents-and-files";
    item.reason = `Reviewer one reason ${item.id}`;
  });
  previous.reviewers.reviewer2.items.forEach((item) => {
    item.category = "other";
    item.reason = `Reviewer two reason ${item.id}`;
  });
  return previous;
}

test("reconciles shuffled samples by ID and preserves only unchanged visible rows", () => {
  const oldEntries = [
    makeEntry("skill:a", "helper", "First description"),
    makeEntry("skill:b", "helper", "Second description"),
    makeEntry("skill:c", "unchanged", "Same description"),
    makeEntry("skill:d", "removed", "Retired"),
  ];
  const previous = previousFor(oldEntries);
  const result = resumeCategoryReviewWorksheet(
    [
      makeEntry("skill:c", "unchanged", "Same description", {
        version: "2.0.0",
        sourceCategories: ["security"],
        category: { value: "security", origin: "stated" },
      }),
      makeEntry("skill:b", "helper", "Changed description"),
      makeEntry("skill:new", "new", "New listing"),
      makeEntry("skill:a", "helper", "First description"),
    ],
    previous,
  );

  assert.deepEqual(result.retiredIdentifiers, ["skill:d"]);
  assert.deepEqual(
    result.reviewers.reviewer1.items.map(({ id, category, reason }) => ({
      id,
      category,
      reason,
    })),
    [
      {
        id: "skill:a",
        category: "documents-and-files",
        reason: "Reviewer one reason skill:a",
      },
      { id: "skill:b", category: "", reason: "" },
      {
        id: "skill:c",
        category: "documents-and-files",
        reason: "Reviewer one reason skill:c",
      },
      { id: "skill:new", category: "", reason: "" },
    ],
  );
  assert.deepEqual(
    result.reviewers.reviewer2.items.map(({ id, category, reason }) => ({
      id,
      category,
      reason,
    })),
    [
      {
        id: "skill:a",
        category: "other",
        reason: "Reviewer two reason skill:a",
      },
      { id: "skill:b", category: "", reason: "" },
      {
        id: "skill:c",
        category: "other",
        reason: "Reviewer two reason skill:c",
      },
      { id: "skill:new", category: "", reason: "" },
    ],
  );
  assert.notEqual(
    result.reviewers.reviewer1.items[0],
    result.reviewers.reviewer2.items[0],
  );
  assert.equal(
    Object.hasOwn(result.reviewers.reviewer1.items[2], "sourceCategories"),
    false,
  );
  assert.equal(
    Object.hasOwn(result.reviewers.reviewer1.items[2], "version"),
    false,
  );
});

test("blanks rows when the name or description changed", () => {
  const previous = previousFor([
    makeEntry("skill:name", "old name", "Description"),
    makeEntry("skill:description", "same name", "Old description"),
  ]);
  const result = resumeCategoryReviewWorksheet(
    [
      makeEntry("skill:description", "same name", "New description"),
      makeEntry("skill:name", "new name", "Description"),
    ],
    previous,
  );
  for (const reviewer of ["reviewer1", "reviewer2"]) {
    assert.deepEqual(
      result.reviewers[reviewer].items.map(({ category, reason }) => ({
        category,
        reason,
      })),
      [
        { category: "", reason: "" },
        { category: "", reason: "" },
      ],
    );
  }
});

test("rejects duplicate fresh identifiers and invalid prior categories", () => {
  assert.throws(
    () =>
      resumeCategoryReviewWorksheet(
        [makeEntry("skill:dup", "one"), makeEntry("skill:dup", "two")],
        createCategoryReviewWorksheet([]),
      ),
    /duplicate listing IDs/i,
  );

  const previous = previousFor([makeEntry("skill:a", "alpha", "A")]);
  previous.reviewers.reviewer1.items[0].category = "not-a-category";
  assert.throws(
    () =>
      resumeCategoryReviewWorksheet(
        [makeEntry("skill:a", "alpha", "A")],
        previous,
      ),
    /category/i,
  );
});

test("rejects duplicate prior identifiers instead of choosing an answer", () => {
  const previous = previousFor([makeEntry("skill:a", "alpha", "A")]);
  previous.reviewers.reviewer1.items.push({
    ...previous.reviewers.reviewer1.items[0],
  });
  assert.throws(
    () =>
      resumeCategoryReviewWorksheet(
        [makeEntry("skill:a", "alpha", "A")],
        previous,
      ),
    /duplicate.*skill:a/i,
  );
});
