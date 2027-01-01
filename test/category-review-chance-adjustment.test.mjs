import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { calculateCategoryReviewChanceAdjustment } from "../packages/core/src/category-review-chance-adjustment.ts";

function assertClose(actual, expected, tolerance = 1e-12) {
  assert.equal(typeof actual, "number");
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test("identical ratings across multiple categories give kappa 1", () => {
  const report = calculateCategoryReviewChanceAdjustment({
    reviewer1: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "software-development" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "other" },
    ],
    reviewer2: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "software-development" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "other" },
    ],
  });

  // Hand calculation:
  // n = 4, agreed = 4, disagreed = 0
  // r1 = r2 = { software-development: 2, documents-and-files: 1, other: 1 }
  // p_o = 4/4 = 1
  // p_e = (2*2 + 1*1 + 1*1) / 16 = 6/16 = 0.375
  // kappa = (1 - 0.375) / (1 - 0.375) = 1
  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.ok(report.categories.includes("other"));
  assert.equal(report.commonSampleCount, 4);
  assert.equal(report.agreedCount, 4);
  assert.equal(report.disagreedCount, 0);
  assert.equal(report.unpairedCount, 0);
  assertClose(report.observedAgreement, 1);
  assertClose(report.expectedAgreement, 0.375);
  assertClose(report.cohenKappa, 1);
  assert.equal(report.undefinedReason, null);
  assert.match(report.explanation, /defined/i);
  assert.deepEqual(report.disagreements, []);
  assert.deepEqual(report.unpaired, []);

  const sw = report.marginals.find(
    (entry) => entry.category === "software-development",
  );
  const docs = report.marginals.find(
    (entry) => entry.category === "documents-and-files",
  );
  const other = report.marginals.find((entry) => entry.category === "other");
  assert.deepEqual(sw, {
    category: "software-development",
    reviewer1Count: 2,
    reviewer2Count: 2,
  });
  assert.deepEqual(docs, {
    category: "documents-and-files",
    reviewer1Count: 1,
    reviewer2Count: 1,
  });
  assert.deepEqual(other, {
    category: "other",
    reviewer1Count: 1,
    reviewer2Count: 1,
  });
  assert.equal(report.marginals.length, CATEGORIES.length);
  assert.equal(
    report.marginals.reduce((sum, entry) => sum + entry.reviewer1Count, 0),
    4,
  );
  assert.equal(
    report.marginals.reduce((sum, entry) => sum + entry.reviewer2Count, 0),
    4,
  );
});

test("heavily skewed labels expose low chance-adjusted agreement", () => {
  const reviewer1 = [];
  const reviewer2 = [];
  for (let index = 0; index < 9; index++) {
    reviewer1.push({
      id: `skill:item-${index}`,
      category: "software-development",
    });
    reviewer2.push({
      id: `skill:item-${index}`,
      category: "software-development",
    });
  }
  reviewer1.push({
    id: "skill:item-9",
    category: "software-development",
  });
  reviewer2.push({
    id: "skill:item-9",
    category: "other",
  });

  const report = calculateCategoryReviewChanceAdjustment({
    reviewer1,
    reviewer2,
  });

  // Hand calculation:
  // n = 10, agreed = 9, disagreed = 1
  // r1 = { software-development: 10 }, r2 = { software-development: 9, other: 1 }
  // p_o = 9/10 = 0.9
  // p_e = (10*9 + 0*1) / 100 = 0.9
  // kappa = (0.9 - 0.9) / (1 - 0.9) = 0
  assert.equal(report.commonSampleCount, 10);
  assert.equal(report.agreedCount, 9);
  assert.equal(report.disagreedCount, 1);
  assert.equal(report.unpairedCount, 0);
  assertClose(report.observedAgreement, 0.9);
  assertClose(report.expectedAgreement, 0.9);
  assertClose(report.cohenKappa, 0);
  assert.equal(Object.is(report.cohenKappa, -0), false);
  assert.equal(report.undefinedReason, null);
  assert.deepEqual(report.disagreements, [
    {
      id: "skill:item-9",
      reviewer1Category: "software-development",
      reviewer2Category: "other",
    },
  ]);
});

test("inverse ratings produce kappa -1", () => {
  const report = calculateCategoryReviewChanceAdjustment({
    reviewer1: [
      { id: "skill:1", category: "security" },
      { id: "skill:2", category: "security" },
      { id: "skill:3", category: "infrastructure" },
      { id: "skill:4", category: "infrastructure" },
    ],
    reviewer2: [
      { id: "skill:1", category: "infrastructure" },
      { id: "skill:2", category: "infrastructure" },
      { id: "skill:3", category: "security" },
      { id: "skill:4", category: "security" },
    ],
  });

  // Hand calculation:
  // n = 4, agreed = 0, disagreed = 4
  // r1 = { security: 2, infrastructure: 2 }
  // r2 = { security: 2, infrastructure: 2 }
  // p_o = 0
  // p_e = (2*2 + 2*2) / 16 = 0.5
  // kappa = (0 - 0.5) / (1 - 0.5) = -1
  assert.equal(report.commonSampleCount, 4);
  assert.equal(report.agreedCount, 0);
  assert.equal(report.disagreedCount, 4);
  assert.equal(report.unpairedCount, 0);
  assertClose(report.observedAgreement, 0);
  assertClose(report.expectedAgreement, 0.5);
  assertClose(report.cohenKappa, -1);
  assert.equal(report.undefinedReason, null);
  assert.equal(report.disagreements.length, 4);
});

test("same single category for both reviewers leaves kappa undefined", () => {
  const report = calculateCategoryReviewChanceAdjustment({
    reviewer1: [
      { id: "skill:1", category: "testing-and-quality" },
      { id: "skill:2", category: "testing-and-quality" },
      { id: "skill:3", category: "testing-and-quality" },
    ],
    reviewer2: [
      { id: "skill:1", category: "testing-and-quality" },
      { id: "skill:2", category: "testing-and-quality" },
      { id: "skill:3", category: "testing-and-quality" },
    ],
  });

  // Hand calculation:
  // n = 3, agreed = 3, disagreed = 0
  // p_o = 1, p_e = (3*3) / 9 = 1 -> denominator 1 - p_e = 0
  assert.equal(report.commonSampleCount, 3);
  assert.equal(report.agreedCount, 3);
  assert.equal(report.disagreedCount, 0);
  assertClose(report.observedAgreement, 1);
  assertClose(report.expectedAgreement, 1);
  assert.equal(report.cohenKappa, null);
  assert.equal(report.undefinedReason, "zero-chance-room");
  assert.match(report.explanation, /expected agreement is 1/i);
  assert.match(report.explanation, /undefined/i);
  assert.deepEqual(report.disagreements, []);
});

test("different single categories per reviewer give defined kappa 0", () => {
  const report = calculateCategoryReviewChanceAdjustment({
    reviewer1: [
      { id: "skill:1", category: "security" },
      { id: "skill:2", category: "security" },
    ],
    reviewer2: [
      { id: "skill:1", category: "other" },
      { id: "skill:2", category: "other" },
    ],
  });

  // Hand calculation:
  // n = 2, agreed = 0, disagreed = 2
  // p_o = 0, p_e = 0 -> kappa = (0 - 0) / (1 - 0) = 0
  assert.equal(report.commonSampleCount, 2);
  assert.equal(report.agreedCount, 0);
  assert.equal(report.disagreedCount, 2);
  assertClose(report.observedAgreement, 0);
  assertClose(report.expectedAgreement, 0);
  assertClose(report.cohenKappa, 0);
  assert.equal(report.undefinedReason, null);
  assert.equal(report.disagreements.length, 2);
});

test("no paired listings leaves all agreement scores undefined", () => {
  const empty = calculateCategoryReviewChanceAdjustment({
    reviewer1: [],
    reviewer2: [],
  });
  assert.equal(empty.commonSampleCount, 0);
  assert.equal(empty.agreedCount, 0);
  assert.equal(empty.disagreedCount, 0);
  assert.equal(empty.unpairedCount, 0);
  assert.equal(empty.observedAgreement, null);
  assert.equal(empty.expectedAgreement, null);
  assert.equal(empty.cohenKappa, null);
  assert.equal(empty.undefinedReason, "no-paired-items");
  assert.match(empty.explanation, /no paired listings/i);
  assert.deepEqual(empty.disagreements, []);
  assert.deepEqual(empty.unpaired, []);

  const disjoint = calculateCategoryReviewChanceAdjustment({
    reviewer1: [{ id: "skill:only-r1", category: "communication" }],
    reviewer2: [{ id: "skill:only-r2", category: "data-and-analysis" }],
  });
  assert.equal(disjoint.commonSampleCount, 0);
  assert.equal(disjoint.disagreedCount, 0);
  assert.equal(disjoint.unpairedCount, 2);
  assert.equal(disjoint.observedAgreement, null);
  assert.equal(disjoint.expectedAgreement, null);
  assert.equal(disjoint.cohenKappa, null);
  assert.equal(disjoint.undefinedReason, "no-paired-items");
  assert.deepEqual(disjoint.disagreements, []);
  assert.deepEqual(disjoint.unpaired, [
    {
      id: "skill:only-r1",
      reviewer: "reviewer-1",
      category: "communication",
    },
    {
      id: "skill:only-r2",
      reviewer: "reviewer-2",
      category: "data-and-analysis",
    },
  ]);
  assert.equal(
    disjoint.marginals.reduce(
      (sum, entry) => sum + entry.reviewer1Count + entry.reviewer2Count,
      0,
    ),
    0,
  );
});

test("distinguishes missing partners from disagreements and matches hand calculation", () => {
  const report = calculateCategoryReviewChanceAdjustment({
    reviewer1: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "software-development" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "documents-and-files" },
      { id: "skill:e", category: "other" },
      { id: "skill:only-1", category: "security" },
    ],
    reviewer2: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "documents-and-files" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "other" },
      { id: "skill:e", category: "other" },
      { id: "skill:only-2", category: "research-and-search" },
    ],
  });

  // Hand calculation on common sample {a, b, c, d, e} (n = 5):
  // agreed = 3 (a, c, e), disagreed = 2 (b, d)
  // r1 = { sw: 2, docs: 2, other: 1 }
  // r2 = { sw: 1, docs: 2, other: 2 }
  // p_o = 3/5 = 0.6
  // p_e = (2*1 + 2*2 + 1*2) / 25 = 8/25 = 0.32
  // kappa = (0.6 - 0.32) / (1 - 0.32) = 0.28 / 0.68 = 7/17
  assert.equal(report.commonSampleCount, 5);
  assert.equal(report.agreedCount, 3);
  assert.equal(report.disagreedCount, 2);
  assert.equal(report.unpairedCount, 2);
  assertClose(report.observedAgreement, 0.6);
  assertClose(report.expectedAgreement, 0.32);
  assertClose(report.cohenKappa, 7 / 17);
  assert.equal(report.undefinedReason, null);
  assert.deepEqual(report.disagreements, [
    {
      id: "skill:b",
      reviewer1Category: "software-development",
      reviewer2Category: "documents-and-files",
    },
    {
      id: "skill:d",
      reviewer1Category: "documents-and-files",
      reviewer2Category: "other",
    },
  ]);
  assert.deepEqual(report.unpaired, [
    { id: "skill:only-1", reviewer: "reviewer-1", category: "security" },
    {
      id: "skill:only-2",
      reviewer: "reviewer-2",
      category: "research-and-search",
    },
  ]);

  const security = report.marginals.find(
    (entry) => entry.category === "security",
  );
  const research = report.marginals.find(
    (entry) => entry.category === "research-and-search",
  );
  assert.deepEqual(security, {
    category: "security",
    reviewer1Count: 0,
    reviewer2Count: 0,
  });
  assert.deepEqual(research, {
    category: "research-and-search",
    reviewer1Count: 0,
    reviewer2Count: 0,
  });
});

test("reordered inputs produce identical reports", () => {
  const r1 = [
    { id: "skill:z", category: "other" },
    { id: "skill:a", category: "software-development" },
    { id: "skill:m", category: "documents-and-files" },
    { id: "skill:only-1", category: "security" },
  ];
  const r2 = [
    { id: "skill:m", category: "data-and-analysis" },
    { id: "skill:only-2", category: "communication" },
    { id: "skill:z", category: "other" },
    { id: "skill:a", category: "software-development" },
  ];

  const first = calculateCategoryReviewChanceAdjustment({
    reviewer1: r1,
    reviewer2: r2,
  });
  const second = calculateCategoryReviewChanceAdjustment({
    reviewer1: [...r1].reverse(),
    reviewer2: [r2[3], r2[0], r2[2], r2[1]],
  });

  assert.deepEqual(second, first);
  assert.deepEqual(
    first.unpaired.map((entry) => entry.id),
    ["skill:only-1", "skill:only-2"],
  );
  assert.deepEqual(first.disagreements, [
    {
      id: "skill:m",
      reviewer1Category: "documents-and-files",
      reviewer2Category: "data-and-analysis",
    },
  ]);
});

test("rejects invalid inputs, unknown categories, sparse arrays, and duplicate IDs", () => {
  assert.throws(
    () => calculateCategoryReviewChanceAdjustment(null),
    /must be an object/i,
  );
  assert.throws(
    () =>
      calculateCategoryReviewChanceAdjustment({
        reviewer1: [],
        reviewer2: [],
        extra: true,
      }),
    /unknown key extra/i,
  );
  assert.throws(
    () =>
      calculateCategoryReviewChanceAdjustment({
        reviewer1: "bad",
        reviewer2: [],
      }),
    /reviewer1 must be an array/i,
  );

  const sparse = [{ id: "skill:a", category: "other" }, ,];
  assert.throws(
    () =>
      calculateCategoryReviewChanceAdjustment({
        reviewer1: sparse,
        reviewer2: [],
      }),
    /reviewer1\[1\] is missing/i,
  );

  assert.throws(
    () =>
      calculateCategoryReviewChanceAdjustment({
        reviewer1: [{ id: "   ", category: "other" }],
        reviewer2: [],
      }),
    /non-empty string/i,
  );

  assert.throws(
    () =>
      calculateCategoryReviewChanceAdjustment({
        reviewer1: [{ id: "skill:a", category: "unknown-category" }],
        reviewer2: [],
      }),
    /unknown category/i,
  );

  assert.throws(
    () =>
      calculateCategoryReviewChanceAdjustment({
        reviewer1: [{ id: "skill:a", category: "other", reason: "extra" }],
        reviewer2: [],
      }),
    /unknown key reason/i,
  );

  assert.throws(
    () =>
      calculateCategoryReviewChanceAdjustment({
        reviewer1: [
          { id: "skill:dup-b", category: "other" },
          { id: "skill:dup-a", category: "security" },
          { id: "skill:dup-a", category: "other" },
          { id: "skill:dup-b", category: "security" },
        ],
        reviewer2: [],
      }),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /reviewer1.*duplicate/i);
      assert.match(error.message, /skill:dup-a/);
      assert.match(error.message, /skill:dup-b/);
      assert.ok(
        error.message.indexOf("skill:dup-a") <
          error.message.indexOf("skill:dup-b"),
      );
      return true;
    },
  );
});

test("mutating returned report does not affect inputs or CATEGORIES", () => {
  const input = {
    reviewer1: [{ id: "skill:a", category: "software-development" }],
    reviewer2: [{ id: "skill:a", category: "other" }],
  };
  const inputSnapshot = structuredClone(input);
  const categoriesSnapshot = [...CATEGORIES];

  const report = calculateCategoryReviewChanceAdjustment(input);
  report.categories.push("custom");
  report.marginals[0].reviewer1Count = 999;
  report.disagreements[0].reviewer1Category = "other";

  assert.deepEqual(input, inputSnapshot);
  assert.deepEqual(CATEGORIES, categoriesSnapshot);
});
