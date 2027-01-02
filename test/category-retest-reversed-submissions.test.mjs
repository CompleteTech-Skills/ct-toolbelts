import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { measureCategoryAgreementRetestStability } from "../packages/core/src/category-agreement-retest-stability.ts";
import {
  createCategoryReviewOrderEffectPlan,
  reconcileCategoryReviewOrderEffects,
} from "../packages/core/src/category-review-order-effects.ts";

const SHARED_NAME = "synthetic-shared-helper";
const INITIAL_CATEGORIES = [...CATEGORIES];

function makeListing(id, description = `Synthetic description for ${id}.`) {
  return {
    id,
    name: SHARED_NAME,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function submitInOrder(sheet, orderedIds, answers, descriptionOverrides = {}) {
  const byId = new Map(sheet.items.map((item) => [item.id, item]));
  return {
    reviewer: sheet.reviewer,
    order: sheet.order,
    categories: [...sheet.categories],
    items: orderedIds.map((id) => {
      const base = byId.get(id);
      assert.ok(base, `missing planned listing ${id}`);
      const answer = answers[id];
      assert.ok(answer, `missing synthetic answer for ${id}`);
      const description = Object.hasOwn(descriptionOverrides, id)
        ? descriptionOverrides[id]
        : base.description;
      return {
        id: base.id,
        name: base.name,
        description,
        category: answer.category,
        reason: answer.reason ?? "",
      };
    }),
  };
}

function toRetestWorksheet(sheet) {
  return {
    reviewer: sheet.reviewer,
    categories: [...sheet.categories],
    items: sheet.items.map((item) => ({ ...item })),
  };
}

function independentComparableAgreement(
  pass1OrderReport,
  pass2OrderReport,
  changedIds,
) {
  const pass1ById = new Map(pass1OrderReport.items.map((row) => [row.id, row]));
  const pass2ById = new Map(pass2OrderReport.items.map((row) => [row.id, row]));
  let initiallyAgreedListings = 0;
  let stillAgreedListings = 0;
  let comparableAnsweredPairs = 0;

  for (const [id, first] of pass1ById) {
    const second = pass2ById.get(id);
    if (!second) continue;
    if (changedIds.has(id)) continue;
    if (first.status === "unfinished" || second.status === "unfinished") {
      continue;
    }
    comparableAnsweredPairs += 1;
    if (first.status === "agree") {
      initiallyAgreedListings += 1;
      if (second.status === "agree") {
        stillAgreedListings += 1;
      }
    }
  }

  return {
    comparableAnsweredPairs,
    initiallyAgreedListings,
    stillAgreedListings,
    rate:
      initiallyAgreedListings === 0
        ? null
        : stillAgreedListings / initiallyAgreedListings,
  };
}

test("cross-checks retest stability against opposite-order plans returned in a third order", () => {
  const ids = [
    "skill:synthetic/01",
    "skill:synthetic/02",
    "skill:synthetic/03",
    "skill:synthetic/04",
    "skill:synthetic/05",
    "skill:synthetic/06",
  ];
  const listings = ids.map((id) => makeListing(id));
  const plan = createCategoryReviewOrderEffectPlan(listings);

  assert.equal(plan.scope, "order-effects-diagnostic");
  assert.deepEqual(plan.categories, INITIAL_CATEGORIES);
  assert.deepEqual(plan.baselineOrder, ids);
  assert.deepEqual(
    plan.reviewers.reviewer1.items.map((item) => item.id),
    ids,
  );
  assert.deepEqual(
    plan.reviewers.reviewer2.items.map((item) => item.id),
    [...ids].reverse(),
  );

  // Every listing shares the same display name while keeping a distinct ID.
  assert.ok(
    plan.reviewers.reviewer1.items.every((item) => item.name === SHARED_NAME),
  );
  assert.equal(
    new Set(plan.reviewers.reviewer1.items.map((item) => item.id)).size,
    ids.length,
  );

  // Third submission order differs from both forward and reverse assignments
  // at every single position on both passes.
  const pass1ThirdOrder = [
    "skill:synthetic/04",
    "skill:synthetic/01",
    "skill:synthetic/05",
    "skill:synthetic/02",
    "skill:synthetic/06",
    "skill:synthetic/03",
  ];
  const pass2ThirdOrder = [
    "skill:synthetic/04",
    "skill:synthetic/01",
    "skill:synthetic/02",
    "skill:synthetic/06",
    "skill:synthetic/03",
  ];

  const r1Pass1Answers = {
    "skill:synthetic/01": { category: "security" },
    "skill:synthetic/02": { category: "security", reason: "initial split" },
    "skill:synthetic/03": { category: "data-and-analysis" },
    "skill:synthetic/04": { category: "software-development" },
    "skill:synthetic/05": { category: "research-and-search" },
    "skill:synthetic/06": { category: "other", reason: "unclear job" },
  };
  const r2Pass1Answers = {
    "skill:synthetic/01": { category: "security" },
    "skill:synthetic/02": {
      category: "testing-and-quality",
      reason: "initial split",
    },
    "skill:synthetic/03": { category: "data-and-analysis" },
    "skill:synthetic/04": { category: "software-development" },
    "skill:synthetic/05": { category: "research-and-search" },
    "skill:synthetic/06": { category: "other", reason: "unclear job" },
  };

  // Pass 2:
  // - 01: both reviewers switch an agreed category together
  // - 02: disagreement is resolved
  // - 03: left unanswered by reviewer 1
  // - 04: description changed
  // - 05: dropped from both returned worksheets
  // - 06: stable agreement on "other"
  const r1Pass2Answers = {
    "skill:synthetic/01": { category: "documents-and-files" },
    "skill:synthetic/02": { category: "testing-and-quality" },
    "skill:synthetic/03": { category: "", reason: "skipped on retest" },
    "skill:synthetic/04": { category: "software-development" },
    "skill:synthetic/06": { category: "other", reason: "unclear job" },
  };
  const r2Pass2Answers = {
    "skill:synthetic/01": { category: "documents-and-files" },
    "skill:synthetic/02": { category: "testing-and-quality" },
    "skill:synthetic/03": { category: "data-and-analysis" },
    "skill:synthetic/04": { category: "software-development" },
    "skill:synthetic/06": { category: "other", reason: "unclear job" },
  };
  const changedDescriptions = {
    "skill:synthetic/04": "Updated synthetic description for 04.",
  };

  const r1Pass1 = submitInOrder(
    plan.reviewers.reviewer1,
    pass1ThirdOrder,
    r1Pass1Answers,
  );
  const r2Pass1 = submitInOrder(
    plan.reviewers.reviewer2,
    pass1ThirdOrder,
    r2Pass1Answers,
  );
  const r1Pass2 = submitInOrder(
    plan.reviewers.reviewer1,
    pass2ThirdOrder,
    r1Pass2Answers,
    changedDescriptions,
  );
  const r2Pass2 = submitInOrder(
    plan.reviewers.reviewer2,
    pass2ThirdOrder,
    r2Pass2Answers,
    changedDescriptions,
  );

  const pass1OrderReport = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1: r1Pass1,
    reviewer2: r2Pass1,
  });
  const pass2OrderReport = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1: r1Pass2,
    reviewer2: r2Pass2,
  });

  // Synthetic diagnostic evidence stays separate from real human review.
  for (const report of [pass1OrderReport, pass2OrderReport]) {
    assert.equal(report.scope, "order-effects-diagnostic");
    assert.equal(report.reportType, "descriptive-counts-only");
    assert.equal(report.humanReviewValidated, false);
    assert.deepEqual(report.categories, INITIAL_CATEGORIES);
  }

  // Assignment positions stay distinct from submission positions for every row.
  assert.equal(pass1OrderReport.totals.reviewer1Reordered, 6);
  assert.equal(pass1OrderReport.totals.reviewer2Reordered, 6);
  assert.equal(pass2OrderReport.totals.reviewer1Reordered, 5);
  assert.equal(pass2OrderReport.totals.reviewer2Reordered, 5);

  for (const item of pass1OrderReport.items) {
    assert.notEqual(
      item.reviewer1AssignedPosition,
      item.reviewer1SubmittedPosition,
    );
    assert.notEqual(
      item.reviewer2AssignedPosition,
      item.reviewer2SubmittedPosition,
    );
    assert.notEqual(
      item.reviewer1AssignedPosition,
      item.reviewer2AssignedPosition,
    );
  }

  const droppedPass2 = pass2OrderReport.items.find(
    (item) => item.id === "skill:synthetic/05",
  );
  assert.ok(droppedPass2);
  assert.equal(droppedPass2.reviewer1AssignedPosition, 5);
  assert.equal(droppedPass2.reviewer2AssignedPosition, 2);
  assert.equal(droppedPass2.reviewer1SubmittedPosition, null);
  assert.equal(droppedPass2.reviewer2SubmittedPosition, null);
  assert.equal(droppedPass2.reviewer1State, "missing");
  assert.equal(droppedPass2.reviewer2State, "missing");
  assert.equal(droppedPass2.status, "unfinished");

  const retestReport = measureCategoryAgreementRetestStability(
    toRetestWorksheet(r1Pass1),
    toRetestWorksheet(r1Pass2),
    toRetestWorksheet(r2Pass1),
    toRetestWorksheet(r2Pass2),
  );

  assert.equal(retestReport.scope, "inter-reviewer-retest-stability");
  assert.deepEqual(retestReport.reviewers, ["reviewer-1", "reviewer-2"]);
  assert.deepEqual(retestReport.counts, {
    totalUniqueListings: 6,
    comparableAnsweredPairs: 3,
    stableAgreement: 1,
    agreementOnDifferentCategory: 1,
    newDisagreement: 0,
    resolvedDisagreement: 1,
    persistentDisagreement: 0,
    unansweredRows: 1,
    changedListings: 1,
    missingListings: 1,
  });

  assert.deepEqual(retestReport.transitions, [
    {
      id: "skill:synthetic/01",
      status: "agreement-on-different-category",
      firstReviewerFirstCategory: "security",
      firstReviewerSecondCategory: "documents-and-files",
      secondReviewerFirstCategory: "security",
      secondReviewerSecondCategory: "documents-and-files",
      changedFields: [],
    },
    {
      id: "skill:synthetic/02",
      status: "resolved-disagreement",
      firstReviewerFirstCategory: "security",
      firstReviewerSecondCategory: "testing-and-quality",
      secondReviewerFirstCategory: "testing-and-quality",
      secondReviewerSecondCategory: "testing-and-quality",
      changedFields: [],
    },
    {
      id: "skill:synthetic/03",
      status: "unanswered",
      firstReviewerFirstCategory: "data-and-analysis",
      firstReviewerSecondCategory: "",
      secondReviewerFirstCategory: "data-and-analysis",
      secondReviewerSecondCategory: "data-and-analysis",
      changedFields: [],
    },
    {
      id: "skill:synthetic/04",
      status: "changed-evidence",
      firstReviewerFirstCategory: "software-development",
      firstReviewerSecondCategory: "software-development",
      secondReviewerFirstCategory: "software-development",
      secondReviewerSecondCategory: "software-development",
      changedFields: ["description"],
    },
    {
      id: "skill:synthetic/05",
      status: "missing-listing",
      firstReviewerFirstCategory: "research-and-search",
      firstReviewerSecondCategory: "",
      secondReviewerFirstCategory: "research-and-search",
      secondReviewerSecondCategory: "",
      changedFields: [],
    },
    {
      id: "skill:synthetic/06",
      status: "stable-agreement",
      firstReviewerFirstCategory: "other",
      firstReviewerSecondCategory: "other",
      secondReviewerFirstCategory: "other",
      secondReviewerSecondCategory: "other",
      changedFields: [],
    },
  ]);

  const independent = independentComparableAgreement(
    pass1OrderReport,
    pass2OrderReport,
    new Set(["skill:synthetic/04"]),
  );
  assert.equal(
    retestReport.counts.comparableAnsweredPairs,
    independent.comparableAnsweredPairs,
  );
  assert.deepEqual(retestReport.agreement, {
    initiallyAgreedListings: independent.initiallyAgreedListings,
    stillAgreedListings: independent.stillAgreedListings,
    rate: independent.rate,
  });

  // Reviewer argument order does not change stability output.
  const swappedReport = measureCategoryAgreementRetestStability(
    toRetestWorksheet(r2Pass1),
    toRetestWorksheet(r2Pass2),
    toRetestWorksheet(r1Pass1),
    toRetestWorksheet(r1Pass2),
  );
  assert.deepEqual(swappedReport, retestReport);

  assert.deepEqual([...CATEGORIES], INITIAL_CATEGORIES);
});

test("reports null rate when no comparable agreements exist across reversed third-order returns", () => {
  const ids = [
    "skill:empty/01",
    "skill:empty/02",
    "skill:empty/03",
    "skill:empty/04",
  ];
  const plan = createCategoryReviewOrderEffectPlan(
    ids.map((id) => makeListing(id)),
  );
  const thirdOrderPass1 = [
    "skill:empty/03",
    "skill:empty/01",
    "skill:empty/04",
    "skill:empty/02",
  ];
  const thirdOrderPass2 = [
    "skill:empty/03",
    "skill:empty/01",
    "skill:empty/04",
  ];

  const r1Pass1 = submitInOrder(plan.reviewers.reviewer1, thirdOrderPass1, {
    "skill:empty/01": { category: "security" },
    "skill:empty/02": { category: "documents-and-files" },
    "skill:empty/03": { category: "other" },
    "skill:empty/04": { category: "software-development" },
  });
  const r2Pass1 = submitInOrder(plan.reviewers.reviewer2, thirdOrderPass1, {
    "skill:empty/01": { category: "testing-and-quality" },
    "skill:empty/02": { category: "documents-and-files" },
    "skill:empty/03": { category: "other" },
    "skill:empty/04": { category: "software-development" },
  });
  const r1Pass2 = submitInOrder(
    plan.reviewers.reviewer1,
    thirdOrderPass2,
    {
      "skill:empty/01": { category: "testing-and-quality" },
      "skill:empty/03": { category: "" },
      "skill:empty/04": { category: "software-development" },
    },
    { "skill:empty/04": "Changed synthetic description for 04." },
  );
  const r2Pass2 = submitInOrder(
    plan.reviewers.reviewer2,
    thirdOrderPass2,
    {
      "skill:empty/01": { category: "testing-and-quality" },
      "skill:empty/03": { category: "other" },
      "skill:empty/04": { category: "software-development" },
    },
    { "skill:empty/04": "Changed synthetic description for 04." },
  );

  const pass1Order = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1: r1Pass1,
    reviewer2: r2Pass1,
  });
  const pass2Order = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1: r1Pass2,
    reviewer2: r2Pass2,
  });

  const retest = measureCategoryAgreementRetestStability(
    toRetestWorksheet(r1Pass1),
    toRetestWorksheet(r1Pass2),
    toRetestWorksheet(r2Pass1),
    toRetestWorksheet(r2Pass2),
  );
  const independent = independentComparableAgreement(
    pass1Order,
    pass2Order,
    new Set(["skill:empty/04"]),
  );

  assert.equal(independent.comparableAnsweredPairs, 1);
  assert.equal(independent.initiallyAgreedListings, 0);
  assert.equal(independent.stillAgreedListings, 0);
  assert.equal(independent.rate, null);
  assert.deepEqual(retest.agreement, {
    initiallyAgreedListings: 0,
    stillAgreedListings: 0,
    rate: null,
  });
  assert.deepEqual(retest.counts, {
    totalUniqueListings: 4,
    comparableAnsweredPairs: 1,
    stableAgreement: 0,
    agreementOnDifferentCategory: 0,
    newDisagreement: 0,
    resolvedDisagreement: 1,
    persistentDisagreement: 0,
    unansweredRows: 1,
    changedListings: 1,
    missingListings: 1,
  });
  assert.deepEqual([...CATEGORIES], INITIAL_CATEGORIES);
});

test("rejects order-effects worksheet metadata passed directly to retest stability", () => {
  const plan = createCategoryReviewOrderEffectPlan([
    makeListing("skill:reject/01"),
  ]);
  assert.throws(
    () =>
      measureCategoryAgreementRetestStability(
        plan.reviewers.reviewer1,
        plan.reviewers.reviewer1,
        plan.reviewers.reviewer2,
        plan.reviewers.reviewer2,
      ),
    /unknown key order/i,
  );
  assert.deepEqual([...CATEGORIES], INITIAL_CATEGORIES);
});
