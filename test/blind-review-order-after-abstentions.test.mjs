import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCategoryOtherAgreement } from "../packages/core/src/category-other-agreement.ts";
import { measureCategoryAgreementRetestStability } from "../packages/core/src/category-agreement-retest-stability.ts";
import {
  createCategoryReviewOrderEffectPlan,
  reconcileCategoryReviewOrderEffects,
} from "../packages/core/src/category-review-order-effects.ts";
import { reportCategoryReviewReasonCoverage } from "../packages/core/src/category-review-reason-coverage.ts";
import { resumeCategoryReviewWorksheet } from "../packages/core/src/category-review-resume.ts";
import { measureCategoryReviewRetest } from "../packages/core/src/category-review-retest.ts";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";

const SHARED_NAME = "Synthetic helper";
const SHARED_DESCRIPTION =
  "Synthetic listing used only for offline worksheet verification.";

const LISTINGS = [
  {
    id: "skill:synthetic/row-a",
    name: SHARED_NAME,
    description: SHARED_DESCRIPTION,
    version: "1.0.0",
    kind: { value: "skill", origin: "stated" },
    category: { value: "security", origin: "worked-out" },
    tasks: {
      value: [{ verb: "scan", object: "packages" }],
      origin: "worked-out",
    },
    useCases: { value: ["check dependencies"], origin: "worked-out" },
    provider: { value: "Synthetic Provider A", origin: "stated" },
    sources: { value: ["synthetic-source-a"], origin: "stated" },
    sourceTags: ["secret-tag-a"],
    sourceCategories: ["secret-cat-a"],
    private: false,
    mayBeSaved: true,
  },
  {
    id: "tool:synthetic/row-b",
    name: SHARED_NAME,
    description: SHARED_DESCRIPTION,
    version: "2.0.0",
    kind: { value: "tool", origin: "stated" },
    category: { value: "documents-and-files", origin: "worked-out" },
    tasks: {
      value: [{ verb: "convert", object: "files" }],
      origin: "worked-out",
    },
    useCases: { value: ["format documents"], origin: "worked-out" },
    provider: { value: "Synthetic Provider B", origin: "stated" },
    sources: { value: ["synthetic-source-b"], origin: "stated" },
    sourceTags: ["secret-tag-b"],
    sourceCategories: ["secret-cat-b"],
    private: false,
    mayBeSaved: true,
  },
  {
    id: "belt:synthetic/row-c",
    name: SHARED_NAME,
    description: SHARED_DESCRIPTION,
    version: "3.0.0",
    kind: { value: "belt", origin: "stated" },
    category: { value: "other", origin: "worked-out" },
    tasks: {
      value: [{ verb: "control", object: "fixture" }],
      origin: "worked-out",
    },
    useCases: { value: ["synthetic uncategorized case"], origin: "worked-out" },
    provider: { value: "Synthetic Provider C", origin: "stated" },
    sources: { value: ["synthetic-source-c"], origin: "stated" },
    sourceTags: ["secret-tag-c"],
    sourceCategories: ["secret-cat-c"],
    private: false,
    mayBeSaved: true,
  },
];

const ID_A = "skill:synthetic/row-a";
const ID_B = "tool:synthetic/row-b";
const ID_C = "belt:synthetic/row-c";

const OMITTED_SOURCE_FIELDS = [
  "kind",
  "tasks",
  "useCases",
  "provider",
  "sources",
  "sourceTags",
  "sourceCategories",
  "version",
  "private",
  "mayBeSaved",
];

function stripOrder(worksheet) {
  return {
    reviewer: worksheet.reviewer,
    categories: [...worksheet.categories],
    items: worksheet.items.map((item) => ({ ...item })),
  };
}

function asPair(reviewer1, reviewer2) {
  return {
    categories: [...CATEGORIES],
    reviewers: {
      reviewer1: stripOrder(reviewer1),
      reviewer2: stripOrder(reviewer2),
    },
  };
}

function applyAnswers(worksheet, answersById, itemOrder) {
  const byId = new Map(worksheet.items.map((item) => [item.id, item]));
  const ids = itemOrder ?? worksheet.items.map((item) => item.id);
  return {
    ...stripOrder(worksheet),
    ...(worksheet.order === undefined ? {} : { order: worksheet.order }),
    items: ids.map((id) => {
      const base = byId.get(id);
      assert.ok(base, `missing row ${id}`);
      const answer = answersById[id] ?? { category: "", reason: "" };
      return {
        ...base,
        category: answer.category,
        reason: answer.reason ?? "",
      };
    }),
  };
}

function independentTally(ids, sheet1, sheet2) {
  const map1 = new Map(sheet1.items.map((row) => [row.id, row.category]));
  const map2 = new Map(sheet2.items.map((row) => [row.id, row.category]));
  const result = {
    pairs: ids.length,
    agreed: 0,
    disagreed: 0,
    unfinished: 0,
    bothOther: 0,
    specificComparable: 0,
    specificAgreed: 0,
    reviewer1Answered: 0,
    reviewer2Answered: 0,
    reviewer1Blank: 0,
    reviewer2Blank: 0,
    reviewer1Missing: 0,
    reviewer2Missing: 0,
  };
  for (const id of ids) {
    const has1 = map1.has(id);
    const has2 = map2.has(id);
    const c1 = has1 ? map1.get(id) : "";
    const c2 = has2 ? map2.get(id) : "";
    if (!has1) result.reviewer1Missing += 1;
    else if (c1 === "") result.reviewer1Blank += 1;
    else result.reviewer1Answered += 1;
    if (!has2) result.reviewer2Missing += 1;
    else if (c2 === "") result.reviewer2Blank += 1;
    else result.reviewer2Answered += 1;
    if (c1 !== "" && c2 !== "") {
      if (c1 === c2) result.agreed += 1;
      else result.disagreed += 1;
      if (c1 === "other" && c2 === "other") {
        result.bothOther += 1;
      } else if (c1 !== "other" && c2 !== "other") {
        result.specificComparable += 1;
        if (c1 === c2) result.specificAgreed += 1;
      }
    } else {
      result.unfinished += 1;
    }
  }
  return result;
}

test("blind opposite-order plan omits source hints for indistinguishable listings across kinds", () => {
  const plan = createCategoryReviewOrderEffectPlan(LISTINGS);
  assert.equal(plan.scope, "order-effects-diagnostic");
  assert.equal(plan.totalItems, 3);
  assert.deepEqual(plan.categories, [...CATEGORIES]);
  assert.ok(plan.categories.includes("other"));

  // baselineOrder is sorted by code units of stable listing ID.
  assert.deepEqual(plan.baselineOrder, [ID_C, ID_A, ID_B]);
  assert.equal(plan.reviewers.reviewer1.order, "forward");
  assert.equal(plan.reviewers.reviewer2.order, "reverse");
  assert.deepEqual(
    plan.reviewers.reviewer1.items.map((row) => row.id),
    [ID_C, ID_A, ID_B],
  );
  assert.deepEqual(
    plan.reviewers.reviewer2.items.map((row) => row.id),
    [ID_B, ID_A, ID_C],
  );

  for (const key of ["reviewer1", "reviewer2"]) {
    const sheet = plan.reviewers[key];
    for (const item of sheet.items) {
      assert.equal(item.name, SHARED_NAME);
      assert.equal(item.description, SHARED_DESCRIPTION);
      assert.equal(item.category, "");
      assert.equal(item.reason, "");
      assert.deepEqual(Object.keys(item).sort(), [
        "category",
        "description",
        "id",
        "name",
        "reason",
      ]);
      for (const field of OMITTED_SOURCE_FIELDS) {
        assert.equal(Object.hasOwn(item, field), false);
      }
    }
  }

  const serialized = JSON.stringify(plan.reviewers);
  for (const secret of [
    "secret-tag-a",
    "secret-tag-b",
    "secret-tag-c",
    "secret-cat-a",
    "secret-cat-b",
    "secret-cat-c",
    "Synthetic Provider",
    "synthetic-source-",
    "scan",
    "convert",
    "control",
  ]) {
    assert.equal(serialized.includes(secret), false, `leaked ${secret}`);
  }

  // Copies for reviewer1 and reviewer2 are independent.
  plan.reviewers.reviewer1.items[0].category = "other";
  assert.equal(plan.reviewers.reviewer2.items[2].category, "");
});

test("abstentions in opposite orders keep denominators accurate and preserve out-of-order resume", () => {
  const plan = createCategoryReviewOrderEffectPlan(LISTINGS);
  const baselineIds = plan.baselineOrder; // [ID_C, ID_A, ID_B]

  // Round 1 (partial):
  // - reviewer1 (forward: [ID_C, ID_A, ID_B]) omits forward position 2 (ID_A dropped),
  //   answers ID_B as "testing-and-quality", and explicitly picks "other" for ID_C.
  // - reviewer2 (reverse: [ID_B, ID_A, ID_C]) omits reverse position 1 (ID_B left blank),
  //   answers ID_A as "security", and explicitly picks "other" for ID_C.
  const partial1 = applyAnswers(
    plan.reviewers.reviewer1,
    {
      [ID_C]: { category: "other", reason: "No listed category fits." },
      [ID_B]: { category: "testing-and-quality", reason: "Checks outputs." },
    },
    [ID_B, ID_C], // out of forward order; ID_A is omitted completely
  );
  const partial2 = applyAnswers(
    plan.reviewers.reviewer2,
    {
      [ID_A]: { category: "security", reason: "Scans dependencies." },
      [ID_C]: { category: "other", reason: "Outside fixed list." },
    },
    [ID_C, ID_B, ID_A], // out of reverse order; ID_B is blank
  );

  const expectedPartial = independentTally(baselineIds, partial1, partial2);
  assert.deepEqual(expectedPartial, {
    pairs: 3,
    agreed: 1,
    disagreed: 0,
    unfinished: 2,
    bothOther: 1,
    specificComparable: 0,
    specificAgreed: 0,
    reviewer1Answered: 2,
    reviewer2Answered: 2,
    reviewer1Blank: 0,
    reviewer2Blank: 1,
    reviewer1Missing: 1,
    reviewer2Missing: 0,
  });

  const orderPartial = reconcileCategoryReviewOrderEffects(
    plan,
    { reviewer1: partial1, reviewer2: partial2 },
    { bandCount: 3 },
  );
  assert.equal(orderPartial.reportType, "descriptive-counts-only");
  assert.equal(orderPartial.humanReviewValidated, false);
  assert.equal(orderPartial.totals.pairs, expectedPartial.pairs);
  assert.equal(orderPartial.totals.agreed, expectedPartial.agreed);
  assert.equal(orderPartial.totals.disagreed, expectedPartial.disagreed);
  assert.equal(orderPartial.totals.unfinished, expectedPartial.unfinished);
  assert.equal(
    orderPartial.totals.reviewer1Answered,
    expectedPartial.reviewer1Answered,
  );
  assert.equal(
    orderPartial.totals.reviewer2Answered,
    expectedPartial.reviewer2Answered,
  );
  assert.equal(
    orderPartial.totals.reviewer1Blank,
    expectedPartial.reviewer1Blank,
  );
  assert.equal(
    orderPartial.totals.reviewer2Blank,
    expectedPartial.reviewer2Blank,
  );
  assert.equal(
    orderPartial.totals.reviewer1Missing,
    expectedPartial.reviewer1Missing,
  );
  assert.equal(
    orderPartial.totals.reviewer2Missing,
    expectedPartial.reviewer2Missing,
  );
  assert.equal(orderPartial.totals.reviewer1Reordered, 2);
  assert.equal(orderPartial.totals.reviewer2Reordered, 3);

  const itemById = new Map(orderPartial.items.map((row) => [row.id, row]));
  assert.equal(itemById.get(ID_C).status, "agree");
  assert.equal(itemById.get(ID_C).reviewer1Category, "other");
  assert.equal(itemById.get(ID_C).reviewer2Category, "other");
  assert.equal(itemById.get(ID_C).reviewer1AssignedPosition, 1);
  assert.equal(itemById.get(ID_C).reviewer2AssignedPosition, 3);
  assert.equal(itemById.get(ID_C).reviewer1SubmittedPosition, 2);
  assert.equal(itemById.get(ID_C).reviewer2SubmittedPosition, 1);
  assert.equal(itemById.get(ID_A).reviewer1State, "missing");
  assert.equal(itemById.get(ID_A).reviewer1SubmittedPosition, null);
  assert.equal(itemById.get(ID_A).reviewer2State, "answered");
  assert.equal(itemById.get(ID_A).status, "unfinished");
  assert.equal(itemById.get(ID_B).reviewer1State, "answered");
  assert.equal(itemById.get(ID_B).reviewer2State, "blank");
  assert.equal(itemById.get(ID_B).status, "unfinished");

  const otherPartial = analyzeCategoryOtherAgreement(
    asPair(partial1, partial2),
  );
  assert.deepEqual(otherPartial.overallAgreement, {
    agreedCount: 1,
    denominator: 1,
    rate: 1,
  });
  assert.deepEqual(otherPartial.specificAgreement, {
    agreedCount: 0,
    denominator: 0,
    rate: null,
  });
  assert.equal(otherPartial.bothOtherCount, 1);
  assert.deepEqual(otherPartial.incomplete, {
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 1,
    neitherCount: 0,
    totalCount: 2,
  });

  // When the only common answered row (ID_C) disappears, every comparison
  // denominator drops to 0 and rates become null rather than 0 or 1.
  const withoutCommon1 = applyAnswers(
    plan.reviewers.reviewer1,
    {
      [ID_B]: { category: "testing-and-quality", reason: "Checks outputs." },
    },
    [ID_B],
  );
  const withoutCommon2 = applyAnswers(
    plan.reviewers.reviewer2,
    {
      [ID_A]: { category: "security", reason: "Scans dependencies." },
    },
    [ID_A, ID_B],
  );
  const expectedZero = independentTally(
    baselineIds,
    withoutCommon1,
    withoutCommon2,
  );
  assert.equal(expectedZero.agreed, 0);
  assert.equal(expectedZero.disagreed, 0);
  assert.equal(expectedZero.unfinished, 3);

  const orderZero = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1: withoutCommon1,
    reviewer2: withoutCommon2,
  });
  assert.equal(orderZero.totals.agreed, 0);
  assert.equal(orderZero.totals.disagreed, 0);
  assert.equal(orderZero.totals.unfinished, 3);
  assert.equal(orderZero.totals.bothMissing, 1);
  assert.equal(
    orderZero.items.find((row) => row.id === ID_C).reviewer1State,
    "missing",
  );
  assert.equal(
    orderZero.items.find((row) => row.id === ID_C).reviewer2State,
    "missing",
  );

  const otherZero = analyzeCategoryOtherAgreement(
    asPair(withoutCommon1, withoutCommon2),
  );
  assert.deepEqual(otherZero.overallAgreement, {
    agreedCount: 0,
    denominator: 0,
    rate: null,
  });
  assert.deepEqual(otherZero.specificAgreement, {
    agreedCount: 0,
    denominator: 0,
    rate: null,
  });
  assert.equal(otherZero.bothOtherCount, 0);
  assert.equal(otherZero.listingCount, 2);
  assert.deepEqual(otherZero.incomplete, {
    reviewer1OnlyCount: 1,
    reviewer2OnlyCount: 1,
    neitherCount: 0,
    totalCount: 2,
  });

  const retestZero1 = measureCategoryReviewRetest(
    stripOrder(partial1),
    stripOrder(withoutCommon1),
  );
  assert.equal(retestZero1.counts.comparableAnsweredPairs, 1);
  assert.equal(retestZero1.counts.missingListings, 1);
  assert.equal(retestZero1.counts.firstOnlyListings, 1);
  assert.equal(retestZero1.counts.firstExplicitOther, 1);
  assert.equal(retestZero1.counts.secondExplicitOther, 0);

  const stabilityZero = measureCategoryAgreementRetestStability(
    stripOrder(withoutCommon1),
    stripOrder(withoutCommon1),
    stripOrder(withoutCommon2),
    stripOrder(withoutCommon2),
  );
  assert.equal(stabilityZero.counts.totalUniqueListings, 2);
  assert.equal(stabilityZero.counts.comparableAnsweredPairs, 0);
  assert.equal(stabilityZero.counts.missingListings, 1);
  assert.equal(stabilityZero.counts.unansweredRows, 1);
  assert.deepEqual(stabilityZero.agreement, {
    initiallyAgreedListings: 0,
    stillAgreedListings: 0,
    rate: null,
  });

  const reasonZero = reportCategoryReviewReasonCoverage(
    asPair(
      applyAnswers(plan.reviewers.reviewer1, {
        [ID_B]: { category: "testing-and-quality", reason: "Checks outputs." },
      }),
      applyAnswers(plan.reviewers.reviewer2, {
        [ID_A]: { category: "security", reason: "Scans dependencies." },
      }),
    ),
  );
  assert.equal(reasonZero.agreement.pairedCount, 0);
  assert.equal(reasonZero.agreement.agreementRate, null);
  assert.equal(reasonZero.agreement.incompleteCount, 3);
  assert.equal(reasonZero.agreement.partiallyAssignedCount, 2);
  assert.equal(reasonZero.agreement.unassignedCount, 1);

  // Resume the original partial pair (with answers out of order) and finish
  // the missing answers out of order.
  const resumed = resumeCategoryReviewWorksheet(
    LISTINGS,
    asPair(partial1, partial2),
  );
  assert.deepEqual(resumed.retiredIdentifiers, []);
  assert.equal(
    resumed.reviewers.reviewer1.items.find((row) => row.id === ID_C).category,
    "other",
  );
  assert.equal(
    resumed.reviewers.reviewer1.items.find((row) => row.id === ID_C).reason,
    "No listed category fits.",
  );
  assert.equal(
    resumed.reviewers.reviewer1.items.find((row) => row.id === ID_A).category,
    "",
  );
  assert.equal(
    resumed.reviewers.reviewer2.items.find((row) => row.id === ID_B).category,
    "",
  );

  // Complete round 2 out of order.
  const completed1 = applyAnswers(
    { ...resumed.reviewers.reviewer1, order: "forward" },
    {
      [ID_C]: { category: "other", reason: "No listed category fits." },
      [ID_A]: { category: "security", reason: "Scans packages." },
      [ID_B]: { category: "testing-and-quality", reason: "Checks outputs." },
    },
    [ID_B, ID_A, ID_C],
  );
  const completed2 = applyAnswers(
    { ...resumed.reviewers.reviewer2, order: "reverse" },
    {
      [ID_C]: { category: "other", reason: "Outside fixed list." },
      [ID_A]: { category: "security", reason: "Scans dependencies." },
      [ID_B]: { category: "documents-and-files", reason: "Converts files." },
    },
    [ID_A, ID_C, ID_B],
  );

  const expectedComplete = independentTally(
    baselineIds,
    completed1,
    completed2,
  );
  assert.deepEqual(expectedComplete, {
    pairs: 3,
    agreed: 2,
    disagreed: 1,
    unfinished: 0,
    bothOther: 1,
    specificComparable: 2,
    specificAgreed: 1,
    reviewer1Answered: 3,
    reviewer2Answered: 3,
    reviewer1Blank: 0,
    reviewer2Blank: 0,
    reviewer1Missing: 0,
    reviewer2Missing: 0,
  });

  const orderComplete = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1: completed1,
    reviewer2: completed2,
  });
  assert.equal(orderComplete.totals.agreed, 2);
  assert.equal(orderComplete.totals.disagreed, 1);
  assert.equal(orderComplete.totals.unfinished, 0);
  assert.equal(orderComplete.totals.reviewer1Reordered, 2);
  assert.equal(orderComplete.totals.reviewer2Reordered, 3);

  const otherComplete = analyzeCategoryOtherAgreement(
    asPair(completed1, completed2),
  );
  assert.deepEqual(otherComplete.overallAgreement, {
    agreedCount: 2,
    denominator: 3,
    rate: 2 / 3,
  });
  assert.deepEqual(otherComplete.specificAgreement, {
    agreedCount: 1,
    denominator: 2,
    rate: 1 / 2,
  });
  assert.equal(otherComplete.bothOtherCount, 1);
  assert.equal(otherComplete.incomplete.totalCount, 0);

  const reasonComplete = reportCategoryReviewReasonCoverage(
    asPair(completed1, completed2),
  );
  assert.equal(reasonComplete.agreement.pairedCount, 3);
  assert.equal(reasonComplete.agreement.agreedCount, 2);
  assert.equal(reasonComplete.agreement.disputedCount, 1);
  assert.equal(reasonComplete.agreement.incompleteCount, 0);
  assert.equal(reasonComplete.agreement.agreementRate, 2 / 3);
  assert.deepEqual(reasonComplete.reasonCoverage, {
    withTwoReasons: 1,
    withOneReason: 0,
    withNoReasons: 0,
  });
  assert.equal(reasonComplete.disagreements[0].id, ID_B);

  // Intra-reviewer retest: partial1 -> completed1 and partial2 -> completed2.
  const retest1 = measureCategoryReviewRetest(
    stripOrder(partial1),
    stripOrder(completed1),
  );
  assert.equal(retest1.counts.comparableAnsweredPairs, 2);
  assert.equal(retest1.counts.unchangedAnswers, 2);
  assert.equal(retest1.counts.changedAnswers, 0);
  assert.equal(retest1.counts.missingListings, 1);
  assert.equal(retest1.counts.secondOnlyListings, 1);
  assert.equal(retest1.counts.explicitOtherPairs, 1);
  assert.equal(retest1.agreement.rate, 1);

  const retest2 = measureCategoryReviewRetest(
    stripOrder(partial2),
    stripOrder(completed2),
  );
  assert.equal(retest2.counts.comparableAnsweredPairs, 2);
  assert.equal(retest2.counts.unchangedAnswers, 2);
  assert.equal(retest2.counts.changedAnswers, 0);
  assert.equal(retest2.counts.unansweredRows, 1);
  assert.equal(retest2.counts.firstUnanswered, 1);
  assert.equal(retest2.counts.explicitOtherPairs, 1);
  assert.equal(retest2.agreement.rate, 1);

  // Inter-reviewer agreement stability: only ID_C was present and answered in
  // all four worksheets.
  const stability = measureCategoryAgreementRetestStability(
    stripOrder(partial1),
    stripOrder(completed1),
    stripOrder(partial2),
    stripOrder(completed2),
  );
  assert.deepEqual(stability.counts, {
    totalUniqueListings: 3,
    comparableAnsweredPairs: 1,
    stableAgreement: 1,
    agreementOnDifferentCategory: 0,
    newDisagreement: 0,
    resolvedDisagreement: 0,
    persistentDisagreement: 0,
    unansweredRows: 1,
    changedListings: 0,
    missingListings: 1,
  });
  assert.deepEqual(stability.agreement, {
    initiallyAgreedListings: 1,
    stillAgreedListings: 1,
    rate: 1,
  });
  assert.deepEqual(
    stability.transitions.map((row) => [row.id, row.status]),
    [
      [ID_C, "stable-agreement"],
      [ID_A, "missing-listing"],
      [ID_B, "unanswered"],
    ],
  );
});
