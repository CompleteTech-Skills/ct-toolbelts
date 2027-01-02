import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { calculateCategoryReviewChanceAdjustment } from "../packages/core/src/category-review-chance-adjustment.ts";
import { calculateCategoryAgreementListingInfluence } from "../packages/core/src/category-agreement-listing-influence.ts";

function assertClose(actual, expected, tolerance = 1e-12) {
  assert.equal(typeof actual, "number");
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

function assertDeltaExtremumClose(actual, expectedDelta, expectedIds) {
  if (expectedDelta === null) {
    assert.equal(actual.delta, null);
  } else {
    assertClose(actual.delta, expectedDelta);
  }
  assert.deepEqual(actual.listingIds, expectedIds);
}

test("balanced synthetic answers report exact leave-one-out deltas and ties", () => {
  const input = {
    reviewer1: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "software-development" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "documents-and-files" },
      { id: "skill:e", category: "other" },
      { id: "skill:f", category: "other" },
    ],
    reviewer2: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "documents-and-files" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "software-development" },
      { id: "skill:e", category: "other" },
      { id: "skill:f", category: "other" },
    ],
  };

  // Baseline (n = 6):
  // agreed = 4 (a, c, e, f), disagreed = 2 (b, d)
  // r1 = r2 = { sw: 2, docs: 2, other: 2 }
  // p_o = 4/6 = 2/3, p_e = (4+4+4)/36 = 1/3, kappa = (1/3)/(2/3) = 0.5
  const report = calculateCategoryAgreementListingInfluence(input);
  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.equal(report.baseline.commonSampleCount, 6);
  assert.equal(report.baseline.agreedCount, 4);
  assert.equal(report.baseline.disagreedCount, 2);
  assert.equal(report.baseline.unpairedCount, 0);
  assertClose(report.baseline.observedAgreement, 2 / 3);
  assertClose(report.baseline.expectedAgreement, 1 / 3);
  assertClose(report.baseline.cohenKappa, 0.5);
  assert.equal(report.baseline.undefinedReason, null);
  assert.deepEqual(report.unpaired, []);
  assert.equal(report.listings.length, 6);

  const byId = new Map(report.listings.map((entry) => [entry.id, entry]));

  // Removing a or c (agreed sw/docs): n = 5, agreed = 3
  // r1 = r2 = { sw: 1, docs: 2, other: 2 } (or { sw: 2, docs: 1, other: 2 } for c)
  // p_o = 3/5 = 0.6, p_e = (1+4+4)/25 = 9/25 = 0.36
  // kappa = (0.6 - 0.36)/(1 - 0.36) = 0.24/0.64 = 0.375
  for (const id of ["skill:a", "skill:c"]) {
    const row = byId.get(id);
    assert.equal(row.agreed, true);
    assertClose(row.observedAgreementWithout, 0.6);
    assertClose(row.expectedAgreementWithout, 0.36);
    assertClose(row.cohenKappaWithout, 0.375);
    assert.equal(row.undefinedReasonWithout, null);
    assertClose(row.observedAgreementDelta, 0.6 - 2 / 3);
    assertClose(row.cohenKappaDelta, 0.375 - 0.5);
  }

  // Removing e or f (agreed other): n = 5, agreed = 3
  // r1 = r2 = { sw: 2, docs: 2, other: 1 }
  // p_o = 0.6, p_e = (4+4+1)/25 = 9/25 = 0.36
  // kappa = (0.6 - 0.36)/(1 - 0.36) = 0.24/0.64 = 0.375
  for (const id of ["skill:e", "skill:f"]) {
    const row = byId.get(id);
    assert.equal(row.agreed, true);
    assertClose(row.observedAgreementWithout, 0.6);
    assertClose(row.expectedAgreementWithout, 0.36);
    assertClose(row.cohenKappaWithout, 0.375);
    assert.equal(row.undefinedReasonWithout, null);
    assertClose(row.observedAgreementDelta, 0.6 - 2 / 3);
    assertClose(row.cohenKappaDelta, 0.375 - 0.5);
  }

  // Removing b or d (disagreed sw <-> docs): n = 5, agreed = 4
  // p_o = 0.8, p_e = (2*1 + 1*2 + 2*2)/25 = 8/25 = 0.32
  // kappa = (0.8 - 0.32)/(1 - 0.32) = 0.48/0.68 = 12/17
  for (const id of ["skill:b", "skill:d"]) {
    const row = byId.get(id);
    assert.equal(row.agreed, false);
    assertClose(row.observedAgreementWithout, 0.8);
    assertClose(row.expectedAgreementWithout, 0.32);
    assertClose(row.cohenKappaWithout, 12 / 17);
    assert.equal(row.undefinedReasonWithout, null);
    assertClose(row.observedAgreementDelta, 0.8 - 2 / 3);
    assertClose(row.cohenKappaDelta, 12 / 17 - 0.5);
  }

  // Ties are preserved in deterministic code-unit order.
  assertDeltaExtremumClose(
    report.largestChanges.observedAgreement.largestUpward,
    0.8 - 2 / 3,
    ["skill:b", "skill:d"],
  );
  assertDeltaExtremumClose(
    report.largestChanges.observedAgreement.largestDownward,
    0.6 - 2 / 3,
    ["skill:a", "skill:c", "skill:e", "skill:f"],
  );
  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestUpward,
    12 / 17 - 0.5,
    ["skill:b", "skill:d"],
  );
  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestDownward,
    0.375 - 0.5,
    ["skill:a", "skill:c", "skill:e", "skill:f"],
  );
});

test("skewed answers with sole disagreement preserve zero-chance-room when removed", () => {
  const reviewer1 = [];
  const reviewer2 = [];
  for (let index = 0; index < 9; index += 1) {
    reviewer1.push({
      id: `skill:item-${index}`,
      category: "software-development",
    });
    reviewer2.push({
      id: `skill:item-${index}`,
      category: "software-development",
    });
  }
  reviewer1.push({ id: "skill:item-9", category: "software-development" });
  reviewer2.push({ id: "skill:item-9", category: "other" });

  // Baseline (n = 10): p_o = 0.9, p_e = 0.9, kappa = 0
  const report = calculateCategoryAgreementListingInfluence({
    reviewer1,
    reviewer2,
  });
  assertClose(report.baseline.observedAgreement, 0.9);
  assertClose(report.baseline.expectedAgreement, 0.9);
  assertClose(report.baseline.cohenKappa, 0);
  assert.equal(report.baseline.undefinedReason, null);

  // Removing any agreed item (n = 9): agreed = 8
  // r1 = { sw: 9 }, r2 = { sw: 8, other: 1 }
  // p_o = 8/9, p_e = 72/81 = 8/9, kappa = 0
  for (let index = 0; index < 9; index += 1) {
    const row = report.listings.find(
      (entry) => entry.id === `skill:item-${index}`,
    );
    assert.equal(row.agreed, true);
    assertClose(row.observedAgreementWithout, 8 / 9);
    assertClose(row.expectedAgreementWithout, 8 / 9);
    assertClose(row.cohenKappaWithout, 0);
    assert.equal(Object.is(row.cohenKappaWithout, -0), false);
    assert.equal(row.undefinedReasonWithout, null);
    assertClose(row.observedAgreementDelta, 8 / 9 - 0.9);
    assertClose(row.cohenKappaDelta, 0);
    assert.equal(Object.is(row.cohenKappaDelta, -0), false);
  }

  // Removing the sole disagreement leaves all 9 listings in one category -> zero-chance-room.
  const sole = report.listings.find((entry) => entry.id === "skill:item-9");
  assert.equal(sole.agreed, false);
  assertClose(sole.observedAgreementWithout, 1);
  assertClose(sole.expectedAgreementWithout, 1);
  assert.equal(sole.cohenKappaWithout, null);
  assert.equal(sole.undefinedReasonWithout, "zero-chance-room");
  assertClose(sole.observedAgreementDelta, 0.1);
  assert.equal(sole.cohenKappaDelta, null);

  assertDeltaExtremumClose(
    report.largestChanges.observedAgreement.largestUpward,
    0.1,
    ["skill:item-9"],
  );
  assertDeltaExtremumClose(
    report.largestChanges.observedAgreement.largestDownward,
    8 / 9 - 0.9,
    [
      "skill:item-0",
      "skill:item-1",
      "skill:item-2",
      "skill:item-3",
      "skill:item-4",
      "skill:item-5",
      "skill:item-6",
      "skill:item-7",
      "skill:item-8",
    ],
  );
  // Every defined kappa delta is 0, and the sole disagreement produces null.
  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestUpward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestDownward,
    null,
    [],
  );
});

test("removal of the sole disagreement still yields defined kappa when multiple categories remain", () => {
  const input = {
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
      { id: "skill:d", category: "security" },
    ],
  };

  // Baseline (n = 4): p_o = 3/4 = 0.75, p_e = (4+1)/16 = 5/16, kappa = (7/16)/(11/16) = 7/11
  const report = calculateCategoryAgreementListingInfluence(input);
  assertClose(report.baseline.cohenKappa, 7 / 11);

  const sole = report.listings.find((entry) => entry.id === "skill:d");
  assert.equal(sole.agreed, false);
  assertClose(sole.observedAgreementWithout, 1);
  assertClose(sole.expectedAgreementWithout, 5 / 9);
  assertClose(sole.cohenKappaWithout, 1);
  assert.equal(sole.undefinedReasonWithout, null);
  assertClose(sole.observedAgreementDelta, 0.25);
  assertClose(sole.cohenKappaDelta, 4 / 11);

  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestUpward,
    4 / 11,
    ["skill:d"],
  );
});

test("swapping reviewers keeps agreement influence metrics and extrema identical", () => {
  const input = {
    reviewer1: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "security" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "other" },
      { id: "skill:only-1", category: "communication" },
    ],
    reviewer2: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "infrastructure" },
      { id: "skill:c", category: "documents-and-files" },
      { id: "skill:d", category: "other" },
      { id: "skill:only-2", category: "data-and-analysis" },
    ],
  };

  const forward = calculateCategoryAgreementListingInfluence(input);
  const swapped = calculateCategoryAgreementListingInfluence({
    reviewer1: input.reviewer2,
    reviewer2: input.reviewer1,
  });

  assert.equal(
    swapped.baseline.commonSampleCount,
    forward.baseline.commonSampleCount,
  );
  assert.equal(swapped.baseline.agreedCount, forward.baseline.agreedCount);
  assert.equal(
    swapped.baseline.disagreedCount,
    forward.baseline.disagreedCount,
  );
  assert.equal(swapped.baseline.unpairedCount, forward.baseline.unpairedCount);
  assert.equal(
    swapped.baseline.observedAgreement,
    forward.baseline.observedAgreement,
  );
  assert.equal(
    swapped.baseline.expectedAgreement,
    forward.baseline.expectedAgreement,
  );
  assert.equal(swapped.baseline.cohenKappa, forward.baseline.cohenKappa);
  assert.equal(
    swapped.baseline.undefinedReason,
    forward.baseline.undefinedReason,
  );
  assert.deepEqual(swapped.largestChanges, forward.largestChanges);
  assert.equal(swapped.listings.length, forward.listings.length);
  for (let index = 0; index < forward.listings.length; index += 1) {
    const f = forward.listings[index];
    const s = swapped.listings[index];
    assert.equal(s.id, f.id);
    assert.equal(s.reviewer1Category, f.reviewer2Category);
    assert.equal(s.reviewer2Category, f.reviewer1Category);
    assert.equal(s.agreed, f.agreed);
    assert.equal(s.observedAgreementWithout, f.observedAgreementWithout);
    assert.equal(s.expectedAgreementWithout, f.expectedAgreementWithout);
    assert.equal(s.cohenKappaWithout, f.cohenKappaWithout);
    assert.equal(s.undefinedReasonWithout, f.undefinedReasonWithout);
    assert.equal(s.observedAgreementDelta, f.observedAgreementDelta);
    assert.equal(s.cohenKappaDelta, f.cohenKappaDelta);
  }
  assert.deepEqual(swapped.unpaired, [
    { id: "skill:only-1", reviewer: "reviewer-2", category: "communication" },
    {
      id: "skill:only-2",
      reviewer: "reviewer-1",
      category: "data-and-analysis",
    },
  ]);
});

test("one missing vote stays separate in unpaired and does not alter paired influence", () => {
  const base = {
    reviewer1: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "documents-and-files" },
      { id: "skill:c", category: "other" },
    ],
    reviewer2: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "security" },
      { id: "skill:c", category: "other" },
    ],
  };
  const withMissingVote = {
    reviewer1: [
      ...base.reviewer1,
      { id: "skill:missing-r2", category: "testing-and-quality" },
    ],
    reviewer2: base.reviewer2,
  };

  const baseReport = calculateCategoryAgreementListingInfluence(base);
  const missingReport =
    calculateCategoryAgreementListingInfluence(withMissingVote);

  assert.equal(missingReport.baseline.unpairedCount, 1);
  assert.deepEqual(missingReport.unpaired, [
    {
      id: "skill:missing-r2",
      reviewer: "reviewer-1",
      category: "testing-and-quality",
    },
  ]);
  assert.equal(
    missingReport.baseline.commonSampleCount,
    baseReport.baseline.commonSampleCount,
  );
  assert.equal(
    missingReport.baseline.observedAgreement,
    baseReport.baseline.observedAgreement,
  );
  assert.equal(
    missingReport.baseline.cohenKappa,
    baseReport.baseline.cohenKappa,
  );
  assert.deepEqual(missingReport.listings, baseReport.listings);
  assert.deepEqual(missingReport.largestChanges, baseReport.largestChanges);
});

test("no paired items preserves undefined baseline and empty influence list", () => {
  const empty = calculateCategoryAgreementListingInfluence({
    reviewer1: [],
    reviewer2: [],
  });
  assert.equal(empty.baseline.commonSampleCount, 0);
  assert.equal(empty.baseline.observedAgreement, null);
  assert.equal(empty.baseline.expectedAgreement, null);
  assert.equal(empty.baseline.cohenKappa, null);
  assert.equal(empty.baseline.undefinedReason, "no-paired-items");
  assert.deepEqual(empty.listings, []);
  assert.deepEqual(empty.unpaired, []);
  assertDeltaExtremumClose(
    empty.largestChanges.observedAgreement.largestUpward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    empty.largestChanges.observedAgreement.largestDownward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    empty.largestChanges.cohenKappa.largestUpward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    empty.largestChanges.cohenKappa.largestDownward,
    null,
    [],
  );

  const disjoint = calculateCategoryAgreementListingInfluence({
    reviewer1: [{ id: "skill:only-1", category: "security" }],
    reviewer2: [{ id: "skill:only-2", category: "other" }],
  });
  assert.equal(disjoint.baseline.undefinedReason, "no-paired-items");
  assert.equal(disjoint.baseline.unpairedCount, 2);
  assert.deepEqual(disjoint.listings, []);
  assert.equal(disjoint.unpaired.length, 2);
});

test("single paired item produces no-paired-items on leave-one-out", () => {
  const report = calculateCategoryAgreementListingInfluence({
    reviewer1: [{ id: "skill:solo", category: "software-development" }],
    reviewer2: [{ id: "skill:solo", category: "other" }],
  });

  assert.equal(report.baseline.commonSampleCount, 1);
  assertClose(report.baseline.observedAgreement, 0);
  assertClose(report.baseline.cohenKappa, 0);
  assert.equal(report.listings.length, 1);
  const [solo] = report.listings;
  assert.equal(solo.id, "skill:solo");
  assert.equal(solo.observedAgreementWithout, null);
  assert.equal(solo.expectedAgreementWithout, null);
  assert.equal(solo.cohenKappaWithout, null);
  assert.equal(solo.undefinedReasonWithout, "no-paired-items");
  assert.equal(solo.observedAgreementDelta, null);
  assert.equal(solo.cohenKappaDelta, null);
  assertDeltaExtremumClose(
    report.largestChanges.observedAgreement.largestUpward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestUpward,
    null,
    [],
  );
});

test("single shared category preserves zero-chance-room across baseline and leave-one-out", () => {
  const report = calculateCategoryAgreementListingInfluence({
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

  assert.equal(report.baseline.undefinedReason, "zero-chance-room");
  assert.equal(report.baseline.cohenKappa, null);
  assertClose(report.baseline.observedAgreement, 1);
  for (const row of report.listings) {
    assertClose(row.observedAgreementWithout, 1);
    assertClose(row.expectedAgreementWithout, 1);
    assert.equal(row.cohenKappaWithout, null);
    assert.equal(row.undefinedReasonWithout, "zero-chance-room");
    assertClose(row.observedAgreementDelta, 0);
    assert.equal(row.cohenKappaDelta, null);
  }
  assertDeltaExtremumClose(
    report.largestChanges.observedAgreement.largestUpward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    report.largestChanges.observedAgreement.largestDownward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestUpward,
    null,
    [],
  );
  assertDeltaExtremumClose(
    report.largestChanges.cohenKappa.largestDownward,
    null,
    [],
  );
});

test("each leave-one-out score matches direct chance-adjusted report calculation", () => {
  const input = {
    reviewer1: [
      { id: "skill:z", category: "other" },
      { id: "skill:a", category: "software-development" },
      { id: "skill:m", category: "documents-and-files" },
      { id: "skill:k", category: "security" },
      { id: "skill:only-1", category: "research-and-search" },
    ],
    reviewer2: [
      { id: "skill:m", category: "data-and-analysis" },
      { id: "skill:z", category: "other" },
      { id: "skill:a", category: "software-development" },
      { id: "skill:k", category: "software-development" },
      { id: "skill:only-2", category: "communication" },
    ],
  };

  const report = calculateCategoryAgreementListingInfluence(input);
  for (const row of report.listings) {
    const direct = calculateCategoryReviewChanceAdjustment({
      reviewer1: input.reviewer1.filter((item) => item.id !== row.id),
      reviewer2: input.reviewer2.filter((item) => item.id !== row.id),
    });
    assert.equal(row.observedAgreementWithout, direct.observedAgreement);
    assert.equal(row.expectedAgreementWithout, direct.expectedAgreement);
    assert.equal(row.cohenKappaWithout, direct.cohenKappa);
    assert.equal(row.undefinedReasonWithout, direct.undefinedReason);
  }
});

test("rejects invalid inputs via chance-adjustment validation without side effects", () => {
  assert.throws(
    () => calculateCategoryAgreementListingInfluence(null),
    /must be an object/i,
  );
  assert.throws(
    () =>
      calculateCategoryAgreementListingInfluence({
        reviewer1: [],
        reviewer2: [],
        extra: true,
      }),
    /unknown key extra/i,
  );
  assert.throws(
    () =>
      calculateCategoryAgreementListingInfluence({
        reviewer1: [{ id: "skill:a", category: "not-a-category" }],
        reviewer2: [],
      }),
    /unknown category/i,
  );
  assert.throws(
    () =>
      calculateCategoryAgreementListingInfluence({
        reviewer1: [
          { id: "skill:dup", category: "other" },
          { id: "skill:dup", category: "security" },
        ],
        reviewer2: [],
      }),
    /duplicate listing IDs/i,
  );
});

test("mutating returned report does not affect inputs or CATEGORIES", () => {
  const input = {
    reviewer1: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "other" },
    ],
    reviewer2: [
      { id: "skill:a", category: "software-development" },
      { id: "skill:b", category: "security" },
    ],
  };
  const inputSnapshot = structuredClone(input);
  const categoriesSnapshot = [...CATEGORIES];

  const report = calculateCategoryAgreementListingInfluence(input);
  report.categories.push("custom");
  report.listings[0].id = "mutated";
  report.largestChanges.observedAgreement.largestUpward.listingIds.push(
    "mutated",
  );

  assert.deepEqual(input, inputSnapshot);
  assert.deepEqual(CATEGORIES, categoriesSnapshot);
});
