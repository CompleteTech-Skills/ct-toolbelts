import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import {
  createCategoryReviewOrderEffectPlan,
  reconcileCategoryReviewOrderEffects,
} from "../packages/core/src/category-review-order-effects.ts";

function makeEntry(id, overrides = {}) {
  return {
    id,
    name: `name-${id}`,
    description: `Synthetic description for ${id}.`,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function fillWorksheet(worksheet, resolver) {
  return {
    ...worksheet,
    categories: [...worksheet.categories],
    items: worksheet.items.map((item, index) => {
      const answer = resolver(item, index);
      return {
        ...item,
        category: answer.category,
        reason: answer.reason ?? "",
      };
    }),
  };
}

test("creates opposite-order blind worksheets from createCategoryReviewWorksheet and omits source hints", () => {
  const listings = [
    makeEntry("skill:synthetic/c", {
      version: "1.0.0",
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "scan", object: "packages" }],
        origin: "worked-out",
      },
      useCases: { value: ["audit dependencies"], origin: "worked-out" },
      provider: { value: "Synthetic Org", origin: "stated" },
      sourceTags: ["security"],
      sourceCategories: ["security"],
    }),
    makeEntry("skill:synthetic/a"),
    makeEntry("skill:synthetic/b"),
  ];

  const base = createCategoryReviewWorksheet(listings);
  const plan = createCategoryReviewOrderEffectPlan(listings);

  assert.equal(plan.scope, "order-effects-diagnostic");
  assert.deepEqual(plan.categories, [...CATEGORIES]);
  assert.ok(plan.categories.includes("other"));
  assert.equal(plan.totalItems, 3);
  assert.deepEqual(
    plan.baselineOrder,
    base.reviewers.reviewer1.items.map((item) => item.id),
  );
  assert.equal(plan.reviewers.reviewer1.order, "forward");
  assert.equal(plan.reviewers.reviewer2.order, "reverse");
  assert.deepEqual(
    plan.reviewers.reviewer1.items.map((item) => item.id),
    ["skill:synthetic/a", "skill:synthetic/b", "skill:synthetic/c"],
  );
  assert.deepEqual(
    plan.reviewers.reviewer2.items.map((item) => item.id),
    ["skill:synthetic/c", "skill:synthetic/b", "skill:synthetic/a"],
  );

  for (const key of ["reviewer1", "reviewer2"]) {
    assert.deepEqual(plan.reviewers[key].categories, [...CATEGORIES]);
    for (const item of plan.reviewers[key].items) {
      assert.deepEqual(Object.keys(item).sort(), [
        "category",
        "description",
        "id",
        "name",
        "reason",
      ]);
      assert.equal(item.category, "");
      assert.equal(item.reason, "");
      for (const omitted of [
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
      ]) {
        assert.equal(Object.hasOwn(item, omitted), false);
      }
    }
  }

  plan.reviewers.reviewer1.items[0].category = "security";
  assert.equal(plan.reviewers.reviewer2.items[2].category, "");
});

test("reconciles even sample size with opposite assigned positions and no shared position", () => {
  const listings = [
    makeEntry("skill:e/1"),
    makeEntry("skill:e/2"),
    makeEntry("skill:e/3"),
    makeEntry("skill:e/4"),
  ];
  const plan = createCategoryReviewOrderEffectPlan(listings);

  const reviewer1 = fillWorksheet(plan.reviewers.reviewer1, (item) => {
    if (item.id === "skill:e/1") return { category: "security" };
    if (item.id === "skill:e/2") return { category: "documents-and-files" };
    if (item.id === "skill:e/3")
      return { category: "other", reason: "unclear" };
    return { category: "communication" };
  });
  const reviewer2 = fillWorksheet(plan.reviewers.reviewer2, (item) => {
    if (item.id === "skill:e/1") return { category: "security" };
    if (item.id === "skill:e/2")
      return { category: "data-and-analysis", reason: "diff" };
    if (item.id === "skill:e/3")
      return { category: "other", reason: "unclear" };
    return { category: "writing-and-content" };
  });

  const report = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1,
    reviewer2,
  });

  assert.equal(report.scope, "order-effects-diagnostic");
  assert.equal(report.reportType, "descriptive-counts-only");
  assert.equal(report.humanReviewValidated, false);
  assert.match(report.note, /Descriptive counts only/);
  assert.equal(report.bandCount, 2);
  assert.deepEqual(
    report.bands.map((band) => band.band),
    ["1-2", "3-4"],
  );
  assert.equal(report.totals.pairs, 4);
  assert.equal(report.totals.agreed, 2);
  assert.equal(report.totals.disagreed, 2);
  assert.equal(report.totals.unfinished, 0);
  assert.equal(report.totals.reviewer1Reordered, 0);
  assert.equal(report.totals.reviewer2Reordered, 0);

  for (const item of report.items) {
    assert.notEqual(
      item.reviewer1AssignedPosition,
      item.reviewer2AssignedPosition,
    );
    assert.equal(
      item.reviewer1SubmittedPosition,
      item.reviewer1AssignedPosition,
    );
    assert.equal(
      item.reviewer2SubmittedPosition,
      item.reviewer2AssignedPosition,
    );
  }
});

test("reconciles odd sample size and retains shared middle assigned position", () => {
  const listings = [1, 2, 3, 4, 5].map((n) => makeEntry(`skill:o/${n}`));
  const plan = createCategoryReviewOrderEffectPlan(listings);

  const reviewer1 = fillWorksheet(plan.reviewers.reviewer1, (item) => ({
    category: item.id === "skill:o/5" ? "" : "software-development",
  }));
  const reviewer2 = fillWorksheet(plan.reviewers.reviewer2, (item) => ({
    category:
      item.id === "skill:o/2" ? "testing-and-quality" : "software-development",
  }));

  const report = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1,
    reviewer2,
  });

  assert.deepEqual(
    report.bands.map((band) => band.band),
    ["1-3", "4-5"],
  );
  assert.equal(report.bands[0].pairs, 3);
  assert.equal(report.bands[0].agreed, 2);
  assert.equal(report.bands[0].disagreed, 1);
  assert.equal(report.bands[0].unfinished, 0);
  assert.equal(report.bands[1].pairs, 2);
  assert.equal(report.bands[1].agreed, 1);
  assert.equal(report.bands[1].unfinished, 1);
  assert.equal(report.bands[1].reviewer1Blank, 1);

  const middle = report.items[2];
  assert.equal(middle.id, "skill:o/3");
  assert.equal(middle.originalPosition, 3);
  assert.equal(middle.reviewer1AssignedPosition, 3);
  assert.equal(middle.reviewer2AssignedPosition, 3);
});

test("never treats blanks or missing rows in a partial return as agreement", () => {
  const listings = [1, 2, 3, 4].map((n) => makeEntry(`skill:p/${n}`));
  const plan = createCategoryReviewOrderEffectPlan(listings);

  const reviewer1 = {
    ...plan.reviewers.reviewer1,
    items: [
      {
        ...plan.reviewers.reviewer1.items[0],
        category: "security",
        reason: "",
      },
      { ...plan.reviewers.reviewer1.items[1], category: "", reason: "unsure" },
      // skill:p/3 omitted by reviewer1
      { ...plan.reviewers.reviewer1.items[3], category: "", reason: "" },
    ],
  };
  const reviewer2 = {
    ...plan.reviewers.reviewer2,
    items: [
      // skill:p/4 omitted by reviewer2
      {
        ...plan.reviewers.reviewer2.items[1],
        category: "security",
        reason: "",
      },
      { ...plan.reviewers.reviewer2.items[2], category: "", reason: "later" },
      {
        ...plan.reviewers.reviewer2.items[3],
        category: "security",
        reason: "",
      },
    ],
  };

  const report = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1,
    reviewer2,
  });

  assert.equal(report.totals.pairs, 4);
  assert.equal(report.totals.agreed, 1);
  assert.equal(report.totals.disagreed, 0);
  assert.equal(report.totals.unfinished, 3);
  assert.equal(report.totals.bothBlank, 1);
  assert.equal(report.totals.reviewer1Missing, 1);
  assert.equal(report.totals.reviewer2Missing, 1);

  assert.equal(report.items[1].status, "unfinished");
  assert.equal(report.items[1].reviewer1State, "blank");
  assert.equal(report.items[1].reviewer2State, "blank");

  assert.equal(report.items[2].status, "unfinished");
  assert.equal(report.items[2].reviewer1State, "missing");
  assert.equal(report.items[2].reviewer1SubmittedPosition, null);
  assert.equal(report.items[2].reviewer2State, "answered");

  assert.equal(report.items[3].status, "unfinished");
  assert.equal(report.items[3].reviewer1State, "blank");
  assert.equal(report.items[3].reviewer2State, "missing");
  assert.equal(report.items[3].reviewer2SubmittedPosition, null);
});

test("reconciles reordered submissions by ID and retains assigned and submitted positions", () => {
  const listings = [1, 2, 3, 4].map((n) => makeEntry(`skill:r/${n}`));
  const plan = createCategoryReviewOrderEffectPlan(listings);

  const r1Filled = fillWorksheet(plan.reviewers.reviewer1, () => ({
    category: "research-and-search",
  }));
  const r2Filled = fillWorksheet(plan.reviewers.reviewer2, () => ({
    category: "research-and-search",
  }));

  const reviewer1 = {
    ...r1Filled,
    items: [...r1Filled.items].reverse(),
  };
  const reviewer2 = {
    ...r2Filled,
    items: [
      r2Filled.items[1],
      r2Filled.items[0],
      r2Filled.items[2],
      r2Filled.items[3],
    ],
  };

  const report = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1,
    reviewer2,
  });

  assert.equal(report.totals.agreed, 4);
  assert.equal(report.totals.reviewer1Reordered, 4);
  assert.equal(report.totals.reviewer2Reordered, 2);

  const first = report.items[0];
  assert.equal(first.id, "skill:r/1");
  assert.equal(first.reviewer1AssignedPosition, 1);
  assert.equal(first.reviewer1SubmittedPosition, 4);
  assert.equal(first.reviewer2AssignedPosition, 4);
  assert.equal(first.reviewer2SubmittedPosition, 4);
});

test("rejects duplicate IDs, unknown IDs, source hints, and invalid metadata", () => {
  const duplicateListings = [
    makeEntry("skill:dup/1"),
    makeEntry("skill:dup/1"),
  ];
  assert.throws(
    () => createCategoryReviewOrderEffectPlan(duplicateListings),
    /duplicate listing IDs/,
  );

  const plan = createCategoryReviewOrderEffectPlan([
    makeEntry("skill:v/1"),
    makeEntry("skill:v/2"),
  ]);

  const validR1 = fillWorksheet(plan.reviewers.reviewer1, () => ({
    category: "security",
  }));
  const validR2 = fillWorksheet(plan.reviewers.reviewer2, () => ({
    category: "security",
  }));

  assert.throws(
    () =>
      reconcileCategoryReviewOrderEffects(plan, {
        reviewer1: {
          ...validR1,
          items: [validR1.items[0], validR1.items[0]],
        },
        reviewer2: validR2,
      }),
    /duplicate listing ID/,
  );

  assert.throws(
    () =>
      reconcileCategoryReviewOrderEffects(plan, {
        reviewer1: validR1,
        reviewer2: {
          ...validR2,
          items: [
            validR2.items[0],
            { ...validR2.items[1], id: "skill:v/unknown" },
          ],
        },
      }),
    /unknown listing ID/,
  );

  assert.throws(
    () =>
      reconcileCategoryReviewOrderEffects(plan, {
        reviewer1: {
          ...validR1,
          items: [{ ...validR1.items[0], sources: ["leak"] }, validR1.items[1]],
        },
        reviewer2: validR2,
      }),
    /unknown key sources/,
  );

  assert.throws(
    () =>
      reconcileCategoryReviewOrderEffects(plan, {
        reviewer1: { ...validR1, categories: ["other"] },
        reviewer2: validR2,
      }),
    /fixed category list/,
  );

  assert.throws(
    () =>
      reconcileCategoryReviewOrderEffects(
        plan,
        { reviewer1: validR1, reviewer2: validR2 },
        { bandCount: 0 },
      ),
    /positive integer/,
  );

  assert.throws(
    () =>
      reconcileCategoryReviewOrderEffects(plan, {
        reviewer1: { ...validR1, order: "reverse" },
        reviewer2: validR2,
      }),
    /order must be forward/,
  );
});

test("handles empty input cleanly", () => {
  const plan = createCategoryReviewOrderEffectPlan([]);
  const report = reconcileCategoryReviewOrderEffects(plan, {
    reviewer1: plan.reviewers.reviewer1,
    reviewer2: plan.reviewers.reviewer2,
  });

  assert.equal(plan.totalItems, 0);
  assert.equal(report.bandCount, 0);
  assert.deepEqual(report.bands, []);
  assert.deepEqual(report.items, []);
  assert.equal(report.totals.pairs, 0);
});

test("runs fifty-entry synthetic exercise across five original position bands", () => {
  const listings = Array.from({ length: 50 }, (_, idx) => {
    const padded = String(idx + 1).padStart(2, "0");
    return makeEntry(`skill:batch/item-${padded}`, {
      sources: {
        value: [`synthetic-source-${(idx % 5) + 1}`],
        origin: "stated",
      },
      sourceCategories: ["hidden-hint"],
    });
  });

  const plan = createCategoryReviewOrderEffectPlan(listings);
  assert.equal(plan.totalItems, 50);

  const reviewer1 = fillWorksheet(plan.reviewers.reviewer1, (item) => {
    const num = Number(item.id.slice(-2));
    if (num >= 41 && num <= 45) return { category: "" };
    if (num % 2 === 0) return { category: "software-development" };
    return { category: "documents-and-files" };
  });

  const reviewer2 = fillWorksheet(plan.reviewers.reviewer2, (item) => {
    const num = Number(item.id.slice(-2));
    if (num >= 46 && num <= 50) return { category: "" };
    if (num >= 11 && num <= 20) {
      return {
        category: num % 2 === 0 ? "testing-and-quality" : "security",
        reason: "synthetic disagreement",
      };
    }
    if (num % 2 === 0) return { category: "software-development" };
    return { category: "documents-and-files" };
  });

  const report = reconcileCategoryReviewOrderEffects(
    plan,
    { reviewer1, reviewer2 },
    { bandCount: 5 },
  );

  assert.equal(report.humanReviewValidated, false);
  assert.equal(report.reportType, "descriptive-counts-only");
  assert.equal(report.bandCount, 5);
  assert.deepEqual(
    report.bands.map((band) => band.band),
    ["1-10", "11-20", "21-30", "31-40", "41-50"],
  );

  assert.equal(report.bands[0].agreed, 10);
  assert.equal(report.bands[0].disagreed, 0);
  assert.equal(report.bands[0].unfinished, 0);

  assert.equal(report.bands[1].agreed, 0);
  assert.equal(report.bands[1].disagreed, 10);
  assert.equal(report.bands[1].unfinished, 0);

  assert.equal(report.bands[2].agreed, 10);
  assert.equal(report.bands[3].agreed, 10);

  assert.equal(report.bands[4].agreed, 0);
  assert.equal(report.bands[4].disagreed, 0);
  assert.equal(report.bands[4].unfinished, 10);
  assert.equal(report.bands[4].reviewer1Blank, 5);
  assert.equal(report.bands[4].reviewer2Blank, 5);

  assert.equal(report.totals.pairs, 50);
  assert.equal(report.totals.agreed, 30);
  assert.equal(report.totals.disagreed, 10);
  assert.equal(report.totals.unfinished, 10);

  assert.equal(report.items[0].reviewer1AssignedPosition, 1);
  assert.equal(report.items[0].reviewer2AssignedPosition, 50);
  assert.equal(report.items[24].reviewer1AssignedPosition, 25);
  assert.equal(report.items[24].reviewer2AssignedPosition, 26);
  assert.equal(report.items[49].reviewer1AssignedPosition, 50);
  assert.equal(report.items[49].reviewer2AssignedPosition, 1);
});
