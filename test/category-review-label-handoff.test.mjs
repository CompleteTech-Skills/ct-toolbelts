import assert from "node:assert/strict";
import test from "node:test";
import { buildCategoryReviewAdjudication } from "../packages/core/src/category-review-adjudication.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { handoffCategoryReviewLabels } from "../packages/core/src/category-review-label-handoff.ts";

function entry(id, name, description = "Synthetic description.", category) {
  const value = {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (description !== undefined) value.description = description;
  if (category !== undefined) value.category = category;
  return value;
}

function answer(worksheet, id, category, reason = "Synthetic review.") {
  const row = worksheet.items.find((item) => item.id === id);
  assert.ok(row);
  row.category = category;
  row.reason = reason;
}

test("hands off accepted labels by stable ID and excludes rows with reasons", () => {
  const snapshot = [
    entry("skill:agreed", "Twin", "Same text.", {
      value: "other",
      origin: "stated",
    }),
    entry("skill:resolved", "Twin", "Resolved text."),
    entry("skill:missing", "Missing"),
    entry("skill:unresolved", "Unresolved"),
    entry("skill:changed", "Changed", "Current description."),
    entry("skill:snapshot-only", "Snapshot only"),
  ];
  const worksheets = createCategoryReviewWorksheet([
    ...snapshot.slice(0, 5),
    entry("skill:adjudication-only", "Adjudication only"),
  ]);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "skill:agreed", "other", "Outside the fixed list.");
  answer(reviewer2, "skill:agreed", "other", "Outside the fixed list.");
  answer(reviewer1, "skill:resolved", "security");
  answer(reviewer2, "skill:resolved", "testing-and-quality");
  answer(reviewer1, "skill:missing", "", "Skipped.");
  answer(reviewer2, "skill:missing", "other");
  answer(reviewer1, "skill:unresolved", "security");
  answer(reviewer2, "skill:unresolved", "other");
  answer(reviewer1, "skill:changed", "documents-and-files");
  answer(reviewer2, "skill:changed", "documents-and-files");
  answer(reviewer1, "skill:adjudication-only", "other");
  answer(reviewer2, "skill:adjudication-only", "other");
  reviewer1.items.reverse();
  reviewer2.items = reviewer2.items
    .slice(2)
    .concat(reviewer2.items.slice(0, 2));

  const resolutions = [
    {
      id: "skill:resolved",
      category: "infrastructure",
      reason: "Resolution differs from both initial choices.",
    },
  ];
  const adjudication = buildCategoryReviewAdjudication(worksheets, resolutions);
  const staleSnapshot = structuredClone(snapshot);
  staleSnapshot.find((item) => item.id === "skill:changed").description =
    "Later description.";
  const inputs = structuredClone({ adjudication, snapshot: staleSnapshot });
  const result = handoffCategoryReviewLabels(adjudication, staleSnapshot);

  assert.deepEqual(
    result.accepted.map(({ id, expectedCategory }) => [id, expectedCategory]),
    [
      ["skill:agreed", "other"],
      ["skill:resolved", "infrastructure"],
    ],
  );
  assert.deepEqual(result.accepted[0].entry.category, {
    value: "other",
    origin: "stated",
  });
  assert.deepEqual(
    result.excluded.map(({ id, reason }) => [id, reason]),
    [
      ["skill:adjudication-only", "unmatched-adjudication"],
      ["skill:changed", "outdated-listing"],
      ["skill:missing", "missing-review"],
      ["skill:snapshot-only", "unmatched-snapshot"],
      ["skill:unresolved", "unresolved-review"],
    ],
  );
  assert.deepEqual(result.counts, {
    accepted: 2,
    excluded: 5,
    total: 7,
    acceptedByStatus: { agreed: 1, resolved: 1 },
    excludedByReason: {
      "missing-review": 1,
      "unresolved-review": 1,
      "outdated-listing": 1,
      "unmatched-adjudication": 1,
      "unmatched-snapshot": 1,
    },
  });
  assert.deepEqual({ adjudication, snapshot: staleSnapshot }, inputs);
});

test("rejects duplicate snapshot IDs and tampered adjudication counts", () => {
  const worksheets = createCategoryReviewWorksheet([entry("skill:a", "Alpha")]);
  answer(worksheets.reviewers.reviewer1, "skill:a", "security");
  answer(worksheets.reviewers.reviewer2, "skill:a", "security");
  const adjudication = buildCategoryReviewAdjudication(worksheets);
  assert.throws(
    () =>
      handoffCategoryReviewLabels(adjudication, [
        entry("skill:a", "Alpha"),
        entry("skill:a", "Alpha"),
      ]),
    /duplicate.*ID/i,
  );
  const tampered = structuredClone(adjudication);
  tampered.counts.agreed = 0;
  assert.throws(
    () => handoffCategoryReviewLabels(tampered, [entry("skill:a", "Alpha")]),
    /count|mismatch/i,
  );
});
