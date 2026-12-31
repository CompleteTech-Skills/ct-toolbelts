import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { findCategoryReviewAmbiguousIdentities } from "../packages/core/src/category-review-ambiguity.ts";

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

test("groups repeated blind text by reviewer and returns worksheet row references", () => {
  const worksheet = createCategoryReviewWorksheet([
    makeEntry("skill:z/repo#same", "same", "Shared synthetic description."),
    makeEntry("skill:a/repo#same", "same", "Shared synthetic description."),
    makeEntry("skill:b/repo#different", "same", "A different description."),
    makeEntry("skill:c/repo#missing-one", "undesc", undefined),
    makeEntry("skill:d/repo#missing-two", "undesc", undefined),
    makeEntry("skill:e/repo#unique", "unique", "Only one row."),
  ]);

  const report = findCategoryReviewAmbiguousIdentities(worksheet);

  assert.deepEqual(report, {
    groups: [
      {
        reviewer: "reviewer-1",
        name: "same",
        description: "Shared synthetic description.",
        rows: [
          { index: 0, id: "skill:a/repo#same" },
          { index: 5, id: "skill:z/repo#same" },
        ],
      },
      {
        reviewer: "reviewer-1",
        name: "undesc",
        rows: [
          { index: 2, id: "skill:c/repo#missing-one" },
          { index: 3, id: "skill:d/repo#missing-two" },
        ],
      },
      {
        reviewer: "reviewer-2",
        name: "same",
        description: "Shared synthetic description.",
        rows: [
          { index: 0, id: "skill:a/repo#same" },
          { index: 5, id: "skill:z/repo#same" },
        ],
      },
      {
        reviewer: "reviewer-2",
        name: "undesc",
        rows: [
          { index: 2, id: "skill:c/repo#missing-one" },
          { index: 3, id: "skill:d/repo#missing-two" },
        ],
      },
    ],
  });
});

test("keeps repeated names with different descriptions in separate groups", () => {
  const worksheet = createCategoryReviewWorksheet([
    makeEntry("skill:a", "repeat", "Description A."),
    makeEntry("skill:b", "repeat", "Description B."),
    makeEntry("skill:c", "repeat", "Description A."),
  ]);

  assert.deepEqual(
    findCategoryReviewAmbiguousIdentities(worksheet).groups.map((group) => ({
      reviewer: group.reviewer,
      description: group.description,
      rows: group.rows,
    })),
    [
      {
        reviewer: "reviewer-1",
        description: "Description A.",
        rows: [
          { index: 0, id: "skill:a" },
          { index: 2, id: "skill:c" },
        ],
      },
      {
        reviewer: "reviewer-2",
        description: "Description A.",
        rows: [
          { index: 0, id: "skill:a" },
          { index: 2, id: "skill:c" },
        ],
      },
    ],
  );
});

test("returns no ambiguity for a single worksheet row", () => {
  const worksheet = createCategoryReviewWorksheet([
    makeEntry("skill:only", "only", "One row."),
  ]);
  assert.deepEqual(findCategoryReviewAmbiguousIdentities(worksheet), {
    groups: [],
  });
});
