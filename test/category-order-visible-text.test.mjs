import assert from "node:assert/strict";
import test from "node:test";
import {
  createCategoryReviewOrderEffectPlan,
  reconcileCategoryReviewOrderEffects,
} from "../packages/core/src/category-review-order-effects.ts";

function worksheets() {
  const listings = [
    { id: "a", name: "Sort", description: "Sort files." },
    { id: "b", name: "Preview" },
    { id: "c", name: "Compare", description: "Compare reports." },
    { id: "d", name: "Export" },
    { id: "e", name: "Sort", description: "Sort records." },
  ];
  const plan = createCategoryReviewOrderEffectPlan(
    listings.map((listing) => ({
      ...listing,
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic-source"], origin: "stated" },
      sourceCategories: ["hidden-label"],
      private: false,
      mayBeSaved: true,
    })),
  );
  const submissions = structuredClone(plan.reviewers);
  return { plan, submissions };
}

function expectMismatch(plan, submissions, ...fields) {
  const before = structuredClone({ plan, submissions });
  assert.throws(
    () => reconcileCategoryReviewOrderEffects(plan, submissions),
    (error) => {
      assert.ok(error instanceof TypeError);
      for (const field of fields) {
        assert.ok(error.message.includes(field), error.message);
      }
      assert.doesNotMatch(
        error.message,
        /synthetic-source|hidden-label|Sort|Compare|Preview|edited/i,
      );
      return true;
    },
  );
  assert.deepEqual({ plan, submissions }, before);
}

test("the two assignments must agree by ID even when neither reviewer returns a row", () => {
  const { plan, submissions } = worksheets();
  submissions.reviewer1.items = [];
  submissions.reviewer2.items = [];
  const reverse = plan.reviewers.reviewer2.items;
  [reverse[0].description, reverse[4].description] = [
    reverse[4].description,
    reverse[0].description,
  ];

  expectMismatch(
    plan,
    submissions,
    "plan.reviewers.reviewer2.items[0].description",
    "plan.reviewers.reviewer1.items[4].description",
  );
});

test("a description removed from the forward plan differs from its reverse assignment", () => {
  const { plan, submissions } = worksheets();
  delete plan.reviewers.reviewer1.items[0].description;
  expectMismatch(
    plan,
    submissions,
    "plan.reviewers.reviewer1.items[0].description",
    "plan.reviewers.reviewer2.items[4].description",
  );
});

test("the shared middle position still requires identical names in the plan", () => {
  const { plan, submissions } = worksheets();
  plan.reviewers.reviewer2.items[2].name = "compare";
  expectMismatch(
    plan,
    submissions,
    "plan.reviewers.reviewer2.items[2].name",
    "plan.reviewers.reviewer1.items[2].name",
  );
});

test("a shuffled return cannot swap descriptions between namesakes", () => {
  const { plan, submissions } = worksheets();
  const [a, , , , e] = submissions.reviewer1.items;
  submissions.reviewer1.items = [
    { ...e, category: "other", description: a.description },
    { ...a, category: "other", description: e.description },
  ];
  expectMismatch(
    plan,
    submissions,
    "submissions.reviewer1.items[0].description",
  );
});

test("a blank return cannot drop the middle description even when its peer is missing", () => {
  const { plan, submissions } = worksheets();
  submissions.reviewer1.items = [];
  const middle = submissions.reviewer2.items[2];
  delete middle.description;
  submissions.reviewer2.items = [middle];
  expectMismatch(
    plan,
    submissions,
    "submissions.reviewer2.items[0].description",
  );
});

test("a row assigned without a description cannot gain one", () => {
  const { plan, submissions } = worksheets();
  submissions.reviewer1.items[1].description = "Edited description.";
  expectMismatch(
    plan,
    submissions,
    "submissions.reviewer1.items[1].description",
  );
});

test("a reverse return must preserve the exact name, including whitespace", () => {
  const { plan, submissions } = worksheets();
  submissions.reviewer2.items[3].name += " ";
  expectMismatch(plan, submissions, "submissions.reviewer2.items[3].name");
});

for (const field of ["name", "description"]) {
  test(`matching edits to the same ${field} in both returns still differ from the plan`, () => {
    const { plan, submissions } = worksheets();
    for (const row of [
      submissions.reviewer1.items[0],
      submissions.reviewer2.items[4],
    ]) {
      row[field] = "Edited text";
      row.category = "documents-and-files";
    }
    expectMismatch(
      plan,
      submissions,
      `submissions.reviewer1.items[0].${field}`,
    );
  });
}

test("legitimate shuffled partial returns preserve counts, reasons and assigned positions", () => {
  const { plan, submissions } = worksheets();
  const { reviewer1, reviewer2 } = submissions;
  const [a, b, c, , e] = reviewer1.items;
  reviewer1.items = [
    { ...c, category: "data-and-analysis", reason: "Checks results" },
    { ...e, category: "data-and-analysis" },
    b,
    { ...a, category: "documents-and-files" },
  ];
  const [, , middle, preview, files] = reviewer2.items;
  delete reviewer2.order;
  reviewer2.items = [
    { ...preview, reason: "Unsure" },
    { ...files, category: "documents-and-files" },
    { ...middle, category: "documents-and-files", reason: "Reads files" },
  ];

  const report = reconcileCategoryReviewOrderEffects(plan, submissions);
  assert.equal(report.humanReviewValidated, false);
  assert.deepEqual(report.totals, {
    pairs: 5,
    agreed: 1,
    disagreed: 1,
    unfinished: 3,
    reviewer1Answered: 3,
    reviewer2Answered: 2,
    reviewer1Blank: 1,
    reviewer2Blank: 1,
    reviewer1Missing: 1,
    reviewer2Missing: 2,
    bothBlank: 1,
    bothMissing: 1,
    reviewer1Reordered: 4,
    reviewer2Reordered: 2,
  });
  assert.deepEqual(
    report.items.map((row) => [
      row.id,
      row.status,
      row.reviewer1AssignedPosition,
      row.reviewer2AssignedPosition,
      row.reviewer1SubmittedPosition,
      row.reviewer2SubmittedPosition,
    ]),
    [
      ["a", "agree", 1, 5, 4, 2],
      ["b", "unfinished", 2, 4, 3, 1],
      ["c", "disagree", 3, 3, 1, 3],
      ["d", "unfinished", 4, 2, null, null],
      ["e", "unfinished", 5, 1, 2, null],
    ],
  );
  assert.equal(report.items[1].reviewer2Reason, "Unsure");
  assert.equal(report.items[2].reviewer1Reason, "Checks results");
  assert.equal(report.items[2].reviewer2Reason, "Reads files");
  assert.doesNotMatch(
    JSON.stringify(report),
    /synthetic-source|hidden-label|Sort files/,
  );
});
