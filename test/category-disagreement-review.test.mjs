import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { buildCategoryDisagreementReview } from "../packages/core/src/category-disagreement-review.ts";

function entry(id, name, description = "Synthetic listing.") {
  return {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function answer(sheet, id, category, reason = "") {
  const item = sheet.items.find((row) => row.id === id);
  assert.ok(item, `missing worksheet row ${id}`);
  item.category = category;
  item.reason = reason;
}

test("pairs reordered sheets by ID and retains each category and reason together", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:a", "same name", "Same description."),
    entry("skill:b", "same name", "Same description."),
    entry("skill:c", "other category"),
  ]);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "skill:a", "security", "Checks exposure.");
  answer(reviewer2, "skill:a", "other", "No listed category fits.");
  answer(reviewer1, "skill:b", "security", "");
  answer(reviewer2, "skill:b", "testing-and-quality", "Tests outputs.");
  answer(reviewer1, "skill:c", "other", "Outside fixed categories.");
  answer(reviewer2, "skill:c", "other", "Also outside fixed categories.");
  reviewer1.items.reverse();
  reviewer2.items.splice(
    0,
    reviewer2.items.length,
    ...reviewer2.items.slice().reverse(),
  );
  const snapshot = structuredClone(worksheets);

  const report = buildCategoryDisagreementReview(worksheets);

  assert.deepEqual(
    report.disagreements.map(({ id }) => id),
    ["skill:a", "skill:b"],
  );
  assert.deepEqual(report.disagreements[0], {
    id: "skill:a",
    name: "same name",
    description: "Same description.",
    reviewer1: { category: "security", reason: "Checks exposure." },
    reviewer2: { category: "other", reason: "No listed category fits." },
  });
  assert.deepEqual(report.disagreements[1].reviewer1, {
    category: "security",
    reason: "",
  });
  assert.deepEqual(report.disagreements[1].reviewer2, {
    category: "testing-and-quality",
    reason: "Tests outputs.",
  });
  assert.equal(
    report.disagreements.some((row) => row.id === "skill:c"),
    false,
  );
  assert.deepEqual(worksheets, snapshot);
});

test("separates changed inputs, incomplete pairs, and listings present on one sheet", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:changed-name", "before"),
    entry("skill:changed-description", "same", "before"),
    entry("skill:partial", "partial"),
    entry("skill:only-one", "one sheet"),
    entry("skill:both-blank", "blank"),
  ]);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "skill:changed-name", "security", "reason one");
  answer(reviewer2, "skill:changed-name", "other", "reason two");
  reviewer2.items.find((row) => row.id === "skill:changed-name").name = "after";
  answer(reviewer1, "skill:changed-description", "security", "reason three");
  answer(reviewer2, "skill:changed-description", "other", "reason four");
  reviewer2.items.find(
    (row) => row.id === "skill:changed-description",
  ).description = "after";
  answer(reviewer1, "skill:partial", "other", "Only one judgment.");
  answer(reviewer1, "skill:both-blank", "", "");
  answer(reviewer2, "skill:both-blank", "", "");
  reviewer2.items = reviewer2.items.filter(
    (row) => row.id !== "skill:only-one",
  );

  const report = buildCategoryDisagreementReview(worksheets);

  assert.deepEqual(report.disagreements, []);
  assert.deepEqual(
    report.changedInputs.map((row) => ({ id: row.id, fields: row.fields })),
    [
      { id: "skill:changed-description", fields: ["description"] },
      { id: "skill:changed-name", fields: ["name"] },
    ],
  );
  assert.deepEqual(
    report.incomplete.map((row) => row.id),
    ["skill:both-blank", "skill:partial"],
  );
  assert.deepEqual(report.incomplete[1].reviewer1, {
    category: "other",
    reason: "Only one judgment.",
  });
  assert.deepEqual(report.incomplete[1].reviewer2, {
    category: "",
    reason: "",
  });
  assert.deepEqual(report.unpaired, [
    {
      id: "skill:only-one",
      reviewer: "reviewer-1",
      name: "one sheet",
      description: "Synthetic listing.",
      category: "",
      reason: "",
    },
  ]);
});

test("rejects duplicate IDs in either worksheet with a stable diagnostic", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("skill:dup", "duplicate"),
  ]);
  worksheets.reviewers.reviewer2.items.push({
    ...worksheets.reviewers.reviewer2.items[0],
  });
  assert.throws(
    () => buildCategoryDisagreementReview(worksheets),
    /reviewer2.*duplicate.*skill:dup/i,
  );
});
