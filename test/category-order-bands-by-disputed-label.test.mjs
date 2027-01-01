import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { reportCategoryAgreementByLabel } from "../packages/core/src/category-agreement-by-label.ts";
import {
  createCategoryReviewOrderEffectPlan,
  reconcileCategoryReviewOrderEffects,
} from "../packages/core/src/category-review-order-effects.ts";

const compareCodeUnits = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

function makeEntry(id) {
  return {
    id,
    name: `name-${id}`,
    description: `Synthetic description for ${id}.`,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function buildSubmissionWorksheet(worksheet, answerById) {
  const items = [];
  for (const item of worksheet.items) {
    const answer = answerById.get(item.id);
    if (answer?.missing) continue;
    items.push({
      ...item,
      category: answer?.category ?? "",
      reason: answer?.reason ?? "",
    });
  }
  return {
    ...worksheet,
    categories: [...worksheet.categories],
    items,
  };
}

function toAgreementRows(orderReport) {
  return orderReport.items.map((item) => ({
    listingId: item.id,
    ...(item.reviewer1State === "answered"
      ? { reviewer1Category: item.reviewer1Category }
      : {}),
    ...(item.reviewer2State === "answered"
      ? { reviewer2Category: item.reviewer2Category }
      : {}),
  }));
}

function tabulateCompletedPairsByBandAndLabel(orderReport) {
  const byBand = new Map();
  for (const band of orderReport.bands) {
    const labelMap = new Map(
      CATEGORIES.map((category) => [
        category,
        {
          agreedIds: [],
          disagreedOnlyReviewer1Ids: [],
          disagreedOnlyReviewer2Ids: [],
        },
      ]),
    );
    byBand.set(band.band, labelMap);
  }

  for (const item of orderReport.items) {
    if (item.status === "unfinished") continue;
    const labelMap = byBand.get(item.band);
    if (item.status === "agree") {
      labelMap.get(item.reviewer1Category).agreedIds.push(item.id);
    } else {
      labelMap
        .get(item.reviewer1Category)
        .disagreedOnlyReviewer1Ids.push(item.id);
      labelMap
        .get(item.reviewer2Category)
        .disagreedOnlyReviewer2Ids.push(item.id);
    }
  }

  for (const labelMap of byBand.values()) {
    for (const bucket of labelMap.values()) {
      bucket.agreedIds.sort(compareCodeUnits);
      bucket.disagreedOnlyReviewer1Ids.sort(compareCodeUnits);
      bucket.disagreedOnlyReviewer2Ids.sort(compareCodeUnits);
    }
  }

  return byBand;
}

function assertOverallReconciled(orderReport, byLabelReport) {
  assert.equal(orderReport.totals.pairs, byLabelReport.overall.listingCount);
  assert.equal(
    orderReport.totals.agreed + orderReport.totals.disagreed,
    byLabelReport.overall.pairedListingCount,
  );
  assert.equal(
    orderReport.totals.agreed,
    byLabelReport.overall.agreedListingCount,
  );
  assert.equal(
    orderReport.totals.disagreed,
    byLabelReport.overall.disagreedListingCount,
  );
  assert.equal(
    orderReport.totals.unfinished,
    byLabelReport.overall.partialListingCount +
      byLabelReport.overall.unreviewedListingCount,
  );
  assert.equal(
    orderReport.totals.reviewer1Blank + orderReport.totals.reviewer1Missing,
    byLabelReport.overall.missingReviewer1RatingCount,
  );
  assert.equal(
    orderReport.totals.reviewer2Blank + orderReport.totals.reviewer2Missing,
    byLabelReport.overall.missingReviewer2RatingCount,
  );
}

function assertDisagreementIdsMatchWorksheet(
  orderReport,
  byLabelReport,
  completedByBand,
) {
  for (const category of CATEGORIES) {
    const labelBucket = byLabelReport.byCategory.find(
      (entry) => entry.category === category,
    );
    assert.ok(labelBucket);

    const bandCompletedR1 = [];
    const bandCompletedR2 = [];
    const bandAgreed = [];
    for (const labelMap of completedByBand.values()) {
      const bucket = labelMap.get(category);
      bandAgreed.push(...bucket.agreedIds);
      bandCompletedR1.push(...bucket.disagreedOnlyReviewer1Ids);
      bandCompletedR2.push(...bucket.disagreedOnlyReviewer2Ids);
    }
    assert.equal(bandAgreed.length, labelBucket.bothUsedCount);

    const partialR1 = orderReport.items
      .filter(
        (item) =>
          item.status === "unfinished" &&
          item.reviewer1State === "answered" &&
          item.reviewer1Category === category,
      )
      .map((item) => item.id);
    const partialR2 = orderReport.items
      .filter(
        (item) =>
          item.status === "unfinished" &&
          item.reviewer2State === "answered" &&
          item.reviewer2Category === category,
      )
      .map((item) => item.id);

    const expectedCompletedR1 = orderReport.items
      .filter(
        (item) =>
          item.status === "disagree" && item.reviewer1Category === category,
      )
      .map((item) => item.id)
      .sort(compareCodeUnits);
    const expectedCompletedR2 = orderReport.items
      .filter(
        (item) =>
          item.status === "disagree" && item.reviewer2Category === category,
      )
      .map((item) => item.id)
      .sort(compareCodeUnits);

    assert.deepEqual(
      [...bandCompletedR1].sort(compareCodeUnits),
      expectedCompletedR1,
    );
    assert.deepEqual(
      [...bandCompletedR2].sort(compareCodeUnits),
      expectedCompletedR2,
    );

    assert.deepEqual(
      [...bandCompletedR1, ...partialR1].sort(compareCodeUnits),
      labelBucket.onlyReviewer1ListingIds,
    );
    assert.deepEqual(
      [...bandCompletedR2, ...partialR2].sort(compareCodeUnits),
      labelBucket.onlyReviewer2ListingIds,
    );
  }
}

function makeScenarioAnswers(disputesAt) {
  const r1 = new Map();
  const r2 = new Map();

  // Middle and non-disputed items are identical in both scenarios.
  r1.set("skill:cat-order/03", { category: "software-development" });
  r2.set("skill:cat-order/03", { category: "software-development" });

  // Blank answer (reviewer 1 left blank with a note; reviewer 2 answered).
  r1.set("skill:cat-order/04", { category: "", reason: "blank-synthetic" });
  r2.set("skill:cat-order/04", { category: "data-and-analysis" });

  // Shared middle position (5 for both reviewers) using the fixed "other" category.
  r1.set("skill:cat-order/05", {
    category: "other",
    reason: "synthetic-other-match",
  });
  r2.set("skill:cat-order/05", {
    category: "other",
    reason: "synthetic-other-match",
  });

  // Missing return (reviewer 2 omitted the row entirely; reviewer 1 answered).
  r1.set("skill:cat-order/06", { category: "infrastructure" });
  r2.set("skill:cat-order/06", { missing: true });

  r1.set("skill:cat-order/07", { category: "software-development" });
  r2.set("skill:cat-order/07", { category: "software-development" });

  if (disputesAt === "start") {
    r1.set("skill:cat-order/01", { category: "security" });
    r2.set("skill:cat-order/01", {
      category: "testing-and-quality",
      reason: "synthetic-dispute",
    });

    r1.set("skill:cat-order/02", { category: "documents-and-files" });
    r2.set("skill:cat-order/02", {
      category: "other",
      reason: "synthetic-dispute",
    });

    r1.set("skill:cat-order/08", { category: "research-and-search" });
    r2.set("skill:cat-order/08", { category: "research-and-search" });

    r1.set("skill:cat-order/09", { category: "communication" });
    r2.set("skill:cat-order/09", { category: "communication" });
  } else {
    r1.set("skill:cat-order/01", { category: "research-and-search" });
    r2.set("skill:cat-order/01", { category: "research-and-search" });

    r1.set("skill:cat-order/02", { category: "communication" });
    r2.set("skill:cat-order/02", { category: "communication" });

    r1.set("skill:cat-order/08", { category: "security" });
    r2.set("skill:cat-order/08", {
      category: "testing-and-quality",
      reason: "synthetic-dispute",
    });

    r1.set("skill:cat-order/09", { category: "documents-and-files" });
    r2.set("skill:cat-order/09", {
      category: "other",
      reason: "synthetic-dispute",
    });
  }

  return { r1, r2 };
}

function rotateItems(items, shift) {
  if (items.length === 0) return [];
  const offset = ((shift % items.length) + items.length) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

test("reconciles order-effect bands with agreement-by-label when disputed categories move from start to end", () => {
  const listings = Array.from({ length: 9 }, (_, index) =>
    makeEntry(`skill:cat-order/${String(index + 1).padStart(2, "0")}`),
  );
  const plan = createCategoryReviewOrderEffectPlan(listings);

  assert.equal(plan.totalItems, 9);
  assert.equal(plan.reviewers.reviewer1.order, "forward");
  assert.equal(plan.reviewers.reviewer2.order, "reverse");
  assert.ok(plan.categories.includes("other"));

  const startAnswers = makeScenarioAnswers("start");
  const startReport = reconcileCategoryReviewOrderEffects(
    plan,
    {
      reviewer1: buildSubmissionWorksheet(
        plan.reviewers.reviewer1,
        startAnswers.r1,
      ),
      reviewer2: buildSubmissionWorksheet(
        plan.reviewers.reviewer2,
        startAnswers.r2,
      ),
    },
    { bandCount: 3 },
  );
  const startByLabel = reportCategoryAgreementByLabel(
    toAgreementRows(startReport),
  );

  const endAnswers = makeScenarioAnswers("end");
  const endReport = reconcileCategoryReviewOrderEffects(
    plan,
    {
      reviewer1: buildSubmissionWorksheet(
        plan.reviewers.reviewer1,
        endAnswers.r1,
      ),
      reviewer2: buildSubmissionWorksheet(
        plan.reviewers.reviewer2,
        endAnswers.r2,
      ),
    },
    { bandCount: 3 },
  );
  const endByLabel = reportCategoryAgreementByLabel(toAgreementRows(endReport));

  // Synthetic output never claims human review validation.
  for (const report of [startReport, endReport]) {
    assert.equal(report.scope, "order-effects-diagnostic");
    assert.equal(report.reportType, "descriptive-counts-only");
    assert.equal(report.humanReviewValidated, false);
    assert.match(report.note, /Descriptive counts only/);
    assert.match(report.note, /does not claim real human review results/);
    assert.deepEqual(report.categories, [...CATEGORIES]);
    assert.deepEqual(
      report.bands.map((band) => band.band),
      ["1-3", "4-6", "7-9"],
    );
  }

  // Reversed reviewer assignments preserve the shared middle position (5) on an odd count.
  const middleItem = startReport.items[4];
  assert.equal(middleItem.id, "skill:cat-order/05");
  assert.equal(middleItem.originalPosition, 5);
  assert.equal(middleItem.reviewer1AssignedPosition, 5);
  assert.equal(middleItem.reviewer2AssignedPosition, 5);
  assert.equal(middleItem.reviewer1Category, "other");
  assert.equal(middleItem.reviewer2Category, "other");
  assert.equal(middleItem.status, "agree");

  // Overall agreement stays unchanged across the two scenarios.
  assert.deepEqual(startByLabel.overall, endByLabel.overall);
  assert.deepEqual(startByLabel.overall, {
    listingCount: 9,
    pairedListingCount: 7,
    agreedListingCount: 5,
    disagreedListingCount: 2,
    partialListingCount: 2,
    unreviewedListingCount: 0,
    missingReviewer1RatingCount: 1,
    missingReviewer2RatingCount: 1,
  });

  // Per-label usage counts across the whole worksheet are unchanged.
  for (let index = 0; index < CATEGORIES.length; index += 1) {
    const startBucket = startByLabel.byCategory[index];
    const endBucket = endByLabel.byCategory[index];
    assert.equal(startBucket.category, endBucket.category);
    assert.equal(startBucket.reviewer1UsedCount, endBucket.reviewer1UsedCount);
    assert.equal(startBucket.reviewer2UsedCount, endBucket.reviewer2UsedCount);
    assert.equal(startBucket.bothUsedCount, endBucket.bothUsedCount);
  }

  assertOverallReconciled(startReport, startByLabel);
  assertOverallReconciled(endReport, endByLabel);

  // Disagreements move from band 1-3 to band 7-9 while middle band 4-6 holds unfinished rows.
  assert.equal(startReport.bands[0].disagreed, 2);
  assert.equal(startReport.bands[0].agreed, 1);
  assert.equal(startReport.bands[1].unfinished, 2);
  assert.equal(startReport.bands[1].disagreed, 0);
  assert.equal(startReport.bands[1].agreed, 1);
  assert.equal(startReport.bands[2].disagreed, 0);
  assert.equal(startReport.bands[2].agreed, 3);

  assert.equal(endReport.bands[0].disagreed, 0);
  assert.equal(endReport.bands[0].agreed, 3);
  assert.equal(endReport.bands[1].unfinished, 2);
  assert.equal(endReport.bands[1].disagreed, 0);
  assert.equal(endReport.bands[1].agreed, 1);
  assert.equal(endReport.bands[2].disagreed, 2);
  assert.equal(endReport.bands[2].agreed, 1);

  const startCompletedByBand =
    tabulateCompletedPairsByBandAndLabel(startReport);
  const endCompletedByBand = tabulateCompletedPairsByBandAndLabel(endReport);

  assertDisagreementIdsMatchWorksheet(
    startReport,
    startByLabel,
    startCompletedByBand,
  );
  assertDisagreementIdsMatchWorksheet(
    endReport,
    endByLabel,
    endCompletedByBand,
  );

  // Check disputed categories moved between bands 1-3 and 7-9.
  assert.deepEqual(
    startCompletedByBand.get("1-3").get("security").disagreedOnlyReviewer1Ids,
    ["skill:cat-order/01"],
  );
  assert.deepEqual(
    startCompletedByBand.get("1-3").get("testing-and-quality")
      .disagreedOnlyReviewer2Ids,
    ["skill:cat-order/01"],
  );
  assert.deepEqual(
    startCompletedByBand.get("1-3").get("documents-and-files")
      .disagreedOnlyReviewer1Ids,
    ["skill:cat-order/02"],
  );
  assert.deepEqual(
    startCompletedByBand.get("1-3").get("other").disagreedOnlyReviewer2Ids,
    ["skill:cat-order/02"],
  );

  assert.deepEqual(
    endCompletedByBand.get("7-9").get("security").disagreedOnlyReviewer1Ids,
    ["skill:cat-order/08"],
  );
  assert.deepEqual(
    endCompletedByBand.get("7-9").get("testing-and-quality")
      .disagreedOnlyReviewer2Ids,
    ["skill:cat-order/08"],
  );
  assert.deepEqual(
    endCompletedByBand.get("7-9").get("documents-and-files")
      .disagreedOnlyReviewer1Ids,
    ["skill:cat-order/09"],
  );
  assert.deepEqual(
    endCompletedByBand.get("7-9").get("other").disagreedOnlyReviewer2Ids,
    ["skill:cat-order/09"],
  );

  // Unfinished rows remain separate from disagreements and never become "other".
  const blankItem = startReport.items[3];
  assert.equal(blankItem.id, "skill:cat-order/04");
  assert.equal(blankItem.status, "unfinished");
  assert.equal(blankItem.reviewer1State, "blank");
  assert.equal(blankItem.reviewer1Category, "");
  assert.equal(blankItem.reviewer2State, "answered");
  assert.equal(blankItem.reviewer2Category, "data-and-analysis");

  const missingItem = startReport.items[5];
  assert.equal(missingItem.id, "skill:cat-order/06");
  assert.equal(missingItem.status, "unfinished");
  assert.equal(missingItem.reviewer1State, "answered");
  assert.equal(missingItem.reviewer1Category, "infrastructure");
  assert.equal(missingItem.reviewer2State, "missing");
  assert.equal(missingItem.reviewer2SubmittedPosition, null);

  // Fixed "other" category behaves as a real answer for both agreement and disagreement.
  const otherBucket = startByLabel.byCategory.find(
    (entry) => entry.category === "other",
  );
  assert.deepEqual(otherBucket, {
    category: "other",
    reviewer1UsedCount: 1,
    reviewer2UsedCount: 2,
    bothUsedCount: 1,
    onlyReviewer1ListingIds: [],
    onlyReviewer2ListingIds: ["skill:cat-order/02"],
  });
});

test("shuffling submission order preserves assigned positions, band counts, and label reconciliation", () => {
  const listings = Array.from({ length: 9 }, (_, index) =>
    makeEntry(`skill:cat-shuffle/${String(index + 1).padStart(2, "0")}`),
  );
  const plan = createCategoryReviewOrderEffectPlan(listings);

  const r1Answers = new Map([
    ["skill:cat-shuffle/01", { category: "security" }],
    ["skill:cat-shuffle/02", { category: "software-development" }],
    ["skill:cat-shuffle/03", { category: "documents-and-files" }],
    ["skill:cat-shuffle/04", { category: "", reason: "blank-row" }],
    ["skill:cat-shuffle/05", { category: "other" }],
    ["skill:cat-shuffle/06", { category: "infrastructure" }],
    ["skill:cat-shuffle/07", { category: "research-and-search" }],
    ["skill:cat-shuffle/08", { category: "communication" }],
    ["skill:cat-shuffle/09", { category: "software-development" }],
  ]);
  const r2Answers = new Map([
    ["skill:cat-shuffle/01", { category: "testing-and-quality" }],
    ["skill:cat-shuffle/02", { category: "software-development" }],
    ["skill:cat-shuffle/03", { category: "other" }],
    ["skill:cat-shuffle/04", { category: "data-and-analysis" }],
    ["skill:cat-shuffle/05", { category: "other" }],
    ["skill:cat-shuffle/06", { missing: true }],
    ["skill:cat-shuffle/07", { category: "research-and-search" }],
    ["skill:cat-shuffle/08", { category: "communication" }],
    ["skill:cat-shuffle/09", { category: "software-development" }],
  ]);

  const r1Assigned = buildSubmissionWorksheet(
    plan.reviewers.reviewer1,
    r1Answers,
  );
  const r2Assigned = buildSubmissionWorksheet(
    plan.reviewers.reviewer2,
    r2Answers,
  );

  const r1Shuffled = {
    ...r1Assigned,
    items: rotateItems(r1Assigned.items, 4),
  };
  const r2Shuffled = {
    ...r2Assigned,
    items: rotateItems([...r2Assigned.items].reverse(), 3),
  };

  const baselineReport = reconcileCategoryReviewOrderEffects(
    plan,
    { reviewer1: r1Assigned, reviewer2: r2Assigned },
    { bandCount: 3 },
  );
  const shuffledReport = reconcileCategoryReviewOrderEffects(
    plan,
    { reviewer1: r1Shuffled, reviewer2: r2Shuffled },
    { bandCount: 3 },
  );

  const baselineByLabel = reportCategoryAgreementByLabel(
    toAgreementRows(baselineReport),
  );
  const shuffledByLabel = reportCategoryAgreementByLabel(
    toAgreementRows(shuffledReport),
  );

  assert.equal(baselineReport.totals.reviewer1Reordered, 0);
  assert.ok(shuffledReport.totals.reviewer1Reordered > 0);
  assert.ok(shuffledReport.totals.reviewer2Reordered > 0);

  assert.deepEqual(shuffledReport.bands, baselineReport.bands);
  assert.deepEqual(shuffledByLabel, baselineByLabel);
  assert.deepEqual(
    tabulateCompletedPairsByBandAndLabel(shuffledReport),
    tabulateCompletedPairsByBandAndLabel(baselineReport),
  );

  for (let index = 0; index < baselineReport.items.length; index += 1) {
    const baseItem = baselineReport.items[index];
    const shuffledItem = shuffledReport.items[index];
    assert.equal(shuffledItem.id, baseItem.id);
    assert.equal(shuffledItem.band, baseItem.band);
    assert.equal(
      shuffledItem.reviewer1AssignedPosition,
      baseItem.reviewer1AssignedPosition,
    );
    assert.equal(
      shuffledItem.reviewer2AssignedPosition,
      baseItem.reviewer2AssignedPosition,
    );
    assert.equal(shuffledItem.status, baseItem.status);
    assert.equal(shuffledItem.reviewer1State, baseItem.reviewer1State);
    assert.equal(shuffledItem.reviewer2State, baseItem.reviewer2State);
  }
});
