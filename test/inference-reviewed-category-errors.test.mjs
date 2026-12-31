import assert from "node:assert/strict";
import test from "node:test";
import { buildCategoryReviewAdjudication } from "../packages/core/src/category-review-adjudication.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { measureInference } from "../packages/core/src/infer-fields.ts";
import { measureReviewedCategoryErrors } from "../packages/core/src/inference-reviewed-category-errors.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, name, description, category) {
  const result = {
    id,
    name,
    description,
    kind: marked("skill"),
    sources: marked(["synthetic-source"]),
    private: false,
    mayBeSaved: true,
  };
  if (category !== undefined) result.category = marked(category);
  return result;
}

function answer(worksheet, id, category) {
  const item = worksheet.items.find((candidate) => candidate.id === id);
  assert.ok(item);
  item.category = category;
  item.reason = "Synthetic label.";
}

function fixture() {
  const snapshot = [
    entry("skill:wrong", "Security checker", "Checks software security risks."),
    entry("skill:other", "Untitled listing", "Supports routine work."),
    entry(
      "skill:resolved-other",
      "Research finder",
      "Searches research papers.",
      "security",
    ),
    entry("skill:unresolved", "Cloud tool", "Deploys cloud services."),
  ];
  const worksheets = createCategoryReviewWorksheet(snapshot);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "skill:wrong", "writing-and-content");
  answer(reviewer2, "skill:wrong", "writing-and-content");
  answer(reviewer1, "skill:other", "other");
  answer(reviewer2, "skill:other", "other");
  answer(reviewer1, "skill:resolved-other", "security");
  answer(reviewer2, "skill:resolved-other", "software-development");
  answer(reviewer1, "skill:unresolved", "infrastructure");
  answer(reviewer2, "skill:unresolved", "security");
  const adjudication = buildCategoryReviewAdjudication(worksheets, [
    {
      id: "skill:resolved-other",
      category: "other",
      reason: "Synthetic adjudication to other.",
    },
  ]);
  return { snapshot, adjudication };
}

test("reports wrong predictions from withheld labels, split by review status", () => {
  const { snapshot, adjudication } = fixture();
  const report = measureReviewedCategoryErrors(adjudication, snapshot);

  assert.deepEqual(report.agreed.evaluation, {
    correct: 1,
    wrong: 1,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(report.agreed.errors, [
    {
      id: "skill:wrong",
      expectedCategory: "writing-and-content",
      actualCategory: "other",
      outcome: "wrong",
    },
  ]);
  assert.deepEqual(report.resolved.evaluation, {
    correct: 0,
    wrong: 1,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(report.resolved.errors, [
    {
      id: "skill:resolved-other",
      expectedCategory: "other",
      actualCategory: "research-and-search",
      outcome: "wrong",
    },
  ]);
  assert.deepEqual(
    report.evaluation,
    measureInference([
      { entry: snapshot[0], category: "writing-and-content" },
      { entry: snapshot[1], category: "other" },
      { entry: snapshot[2], category: "other" },
    ]),
  );
  assert.equal(report.evaluation.category.correct, 1);
  assert.equal(
    report.evaluation.category.wrong,
    report.agreed.errors.filter((row) => row.outcome === "wrong").length +
      report.resolved.errors.filter((row) => row.outcome === "wrong").length,
  );
  assert.equal(
    report.evaluation.category.leftEmpty,
    report.agreed.errors.filter((row) => row.outcome === "abstained").length +
      report.resolved.errors.filter((row) => row.outcome === "abstained")
        .length,
  );
  assert.equal(report.counts.agreed, 2);
  assert.equal(report.counts.resolved, 1);
  assert.equal(report.counts.unresolved, 1);
});

test("a stated source category cannot leak into the prediction and reordered input is stable", () => {
  const { snapshot, adjudication } = fixture();
  const run = measureReviewedCategoryErrors(adjudication, snapshot);
  const reversed = measureReviewedCategoryErrors(
    adjudication,
    [...snapshot].reverse(),
  );
  assert.deepEqual(reversed, run);
  const resolved = run.resolved.errors[0];
  assert.equal(resolved.expectedCategory, "other");
  assert.equal(resolved.actualCategory, "research-and-search");
});
