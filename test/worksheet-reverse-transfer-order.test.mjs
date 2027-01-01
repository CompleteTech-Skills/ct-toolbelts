import assert from "node:assert/strict";
import test from "node:test";
import {
  createCategoryReviewOrderEffectPlan,
  reconcileCategoryReviewOrderEffects,
} from "../packages/core/src/category-review-order-effects.ts";
import {
  exportCategoryReviewWorksheetText,
  importCategoryReviewWorksheetText,
} from "../packages/core/src/category-worksheet-text-transfer.ts";

function listing(id, name, description) {
  return {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    tasks: {
      value: [{ verb: "review", object: "synthetic listings" }],
      origin: "worked-out",
    },
    category: { value: "security", origin: "worked-out" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function setAnswers(blankSheet, answers) {
  return {
    ...blankSheet,
    categories: [...blankSheet.categories],
    items: blankSheet.items.map((item) => ({
      ...item,
      ...answers[item.id],
    })),
  };
}

test("blind worksheet text round trips preserve opposite-order reconciliation by listing identity", () => {
  const listings = [
    listing("skill:synthetic/a", "Same name", "First distinct listing."),
    listing("skill:synthetic/b", "Same name", "Second distinct listing."),
    listing("skill:synthetic/c", "Boundary disagreement", "Synthetic row."),
    listing("skill:synthetic/d", "Other choice", "Synthetic row."),
    listing("skill:synthetic/e", "Blank answer", "Synthetic row."),
    listing("skill:synthetic/f", "Agreed answer", "Synthetic row."),
  ];
  const answers = {
    reviewer1: {
      "skill:synthetic/a": { category: "security", reason: "" },
      "skill:synthetic/b": { category: "documents-and-files", reason: "" },
      "skill:synthetic/c": { category: "security", reason: "" },
      "skill:synthetic/d": {
        category: "other",
        reason: "No fixed choice fits.",
      },
      "skill:synthetic/e": { category: "", reason: "" },
      "skill:synthetic/f": { category: "communication", reason: "" },
    },
    reviewer2: {
      "skill:synthetic/a": { category: "security", reason: "" },
      "skill:synthetic/b": { category: "documents-and-files", reason: "" },
      "skill:synthetic/c": { category: "testing-and-quality", reason: "" },
      "skill:synthetic/d": {
        category: "other",
        reason: "No fixed choice fits.",
      },
      "skill:synthetic/e": { category: "", reason: "" },
      "skill:synthetic/f": { category: "communication", reason: "" },
    },
  };

  for (const orderedListings of [listings, [...listings].reverse()]) {
    const plan = createCategoryReviewOrderEffectPlan(orderedListings);
    const blankReviewer1 = structuredClone(plan.reviewers.reviewer1);
    const blankReviewer2 = structuredClone(plan.reviewers.reviewer2);
    assert.equal(blankReviewer1.order, "forward");
    assert.equal(blankReviewer2.order, "reverse");
    assert.equal(
      blankReviewer1.items.find((row) => row.id === "skill:synthetic/a").name,
      "Same name",
    );
    assert.equal(
      blankReviewer1.items.find((row) => row.id === "skill:synthetic/b").name,
      "Same name",
    );

    const exportedBlank1 = exportCategoryReviewWorksheetText(blankReviewer1);
    const exportedBlank2 = exportCategoryReviewWorksheetText(blankReviewer2);
    for (const exported of [exportedBlank1, exportedBlank2]) {
      const rows = JSON.parse(exported).items;
      assert.ok(rows.every((row) => row.category === "" && row.reason === ""));
      assert.doesNotMatch(exported, /No fixed choice fits/);
    }

    const submitted1 = setAnswers(blankReviewer1, answers.reviewer1);
    const submitted2 = setAnswers(blankReviewer2, answers.reviewer2);
    const returned1 = importCategoryReviewWorksheetText(
      blankReviewer1,
      exportCategoryReviewWorksheetText(submitted1),
    );
    const returned2 = importCategoryReviewWorksheetText(
      blankReviewer2,
      exportCategoryReviewWorksheetText(submitted2),
    );
    assert.equal(returned1.accepted, true);
    assert.equal(returned1.complete, false);
    assert.equal(returned2.accepted, true);
    assert.equal(returned2.complete, false);
    assert.ok(returned1.worksheet);
    assert.ok(returned2.worksheet);

    const roundTrippedReport = reconcileCategoryReviewOrderEffects(plan, {
      reviewer1: returned1.worksheet,
      reviewer2: returned2.worksheet,
    });
    const directReport = reconcileCategoryReviewOrderEffects(plan, {
      reviewer1: submitted1,
      reviewer2: submitted2,
    });
    assert.deepEqual(roundTrippedReport, directReport);

    const byId = new Map(
      roundTrippedReport.items.map((item) => [item.id, item]),
    );
    assert.equal(byId.get("skill:synthetic/a").status, "agree");
    assert.equal(byId.get("skill:synthetic/b").status, "agree");
    assert.equal(byId.get("skill:synthetic/c").status, "disagree");
    assert.equal(byId.get("skill:synthetic/d").status, "agree");
    assert.equal(byId.get("skill:synthetic/e").status, "unfinished");
    assert.equal(byId.get("skill:synthetic/e").reviewer1State, "blank");
    assert.equal(byId.get("skill:synthetic/e").reviewer2State, "blank");

    const boundary = byId.get("skill:synthetic/c");
    assert.equal(boundary.originalPosition, 3);
    assert.equal(boundary.band, "1-3");
    assert.equal(boundary.status, "disagree");
    assert.equal(roundTrippedReport.totals.disagreed, 1);
    assert.equal(roundTrippedReport.totals.unfinished, 1);
    assert.equal(roundTrippedReport.totals.bothBlank, 1);
  }
});
