import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { analyzeCategoryReviewDirectedDisagreements } from "../packages/core/src/category-review-directed-disagreements.ts";
import { calculateCategoryReviewChanceAdjustment } from "../packages/core/src/category-review-chance-adjustment.ts";

function makeEntry(id, name = "same display name") {
  const kind = id.startsWith("tool:") ? "tool" : "skill";
  return {
    id,
    name,
    description: "Synthetic listing.",
    kind: { value: kind, origin: "stated" },
    sources: { value: ["skillsmp"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function answer(worksheet, id, category, reason) {
  const item = worksheet.items.find((candidate) => candidate.id === id);
  assert.ok(item);
  item.category = category;
  item.reason = reason;
}

test("reports both directions for unordered pairs and reconciles agreement totals", () => {
  const entries = [
    makeEntry("skill:a"),
    makeEntry("skill:b"),
    makeEntry("tool:c"),
    makeEntry("skill:d"),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  answer(reviewer1, "skill:a", "other", "Broad catch-all use.");
  answer(reviewer2, "skill:a", "security", "Checks security posture.");
  answer(reviewer1, "skill:b", "security", "Reviews security risks.");
  answer(reviewer2, "skill:b", "other", "General-purpose tool.");
  answer(reviewer1, "tool:c", "other", "No narrower fit.");
  answer(reviewer2, "tool:c", "security", "Audits access controls.");
  answer(reviewer1, "skill:d", "security", "Security-focused.");
  answer(reviewer2, "skill:d", "security", "Also security-focused.");

  // Deliberately shuffle each sheet; the report remains ID ordered.
  reviewer1.items.reverse();
  reviewer2.items.sort((a, b) => b.id.localeCompare(a.id));
  const report = analyzeCategoryReviewDirectedDisagreements(
    entries,
    worksheets,
  );

  assert.deepEqual(report.totals, {
    entryCount: 4,
    pairedCount: 4,
    agreedCount: 1,
    disagreedCount: 3,
    partialCount: 0,
    unreviewedCount: 0,
    agreementRate: 1 / 4,
  });
  assert.deepEqual(report.pairs, [
    {
      categories: ["other", "security"],
      pairKey: '["other","security"]',
      forward: {
        from: "other",
        to: "security",
        count: 2,
        listings: [
          {
            id: "skill:a",
            name: "same display name",
            reviewer1Reason: "Broad catch-all use.",
            reviewer2Reason: "Checks security posture.",
          },
          {
            id: "tool:c",
            name: "same display name",
            reviewer1Reason: "No narrower fit.",
            reviewer2Reason: "Audits access controls.",
          },
        ],
      },
      reverse: {
        from: "security",
        to: "other",
        count: 1,
        listings: [
          {
            id: "skill:b",
            name: "same display name",
            reviewer1Reason: "Reviews security risks.",
            reviewer2Reason: "General-purpose tool.",
          },
        ],
      },
    },
  ]);

  const agreement = calculateCategoryReviewChanceAdjustment({
    reviewer1: reviewer1.items
      .map(({ id, category }) => ({ id, category }))
      .filter((item) => item.category),
    reviewer2: reviewer2.items
      .map(({ id, category }) => ({ id, category }))
      .filter((item) => item.category),
  });
  assert.equal(report.totals.pairedCount, agreement.commonSampleCount);
  assert.equal(report.totals.agreedCount, agreement.agreedCount);
  assert.equal(report.totals.disagreedCount, agreement.disagreedCount);
});

test("separates incomplete judgments and preserves direction when reviewers swap", () => {
  const entries = [
    makeEntry("skill:a"),
    makeEntry("skill:b"),
    makeEntry("skill:c"),
  ];
  const worksheets = createCategoryReviewWorksheet(entries);
  answer(worksheets.reviewers.reviewer1, "skill:a", "other", "General fit.");
  answer(
    worksheets.reviewers.reviewer2,
    "skill:a",
    "security",
    "Security fit.",
  );
  answer(worksheets.reviewers.reviewer1, "skill:b", "other", "General fit.");
  answer(
    worksheets.reviewers.reviewer2,
    "skill:b",
    "security",
    "Security fit.",
  );
  answer(
    worksheets.reviewers.reviewer1,
    "skill:c",
    "security",
    "Only one judgment.",
  );
  worksheets.reviewers.reviewer2.items =
    worksheets.reviewers.reviewer2.items.filter(
      (item) => item.id !== "skill:c",
    );

  const first = analyzeCategoryReviewDirectedDisagreements(entries, worksheets);
  assert.equal(first.totals.pairedCount, 2);
  assert.equal(first.totals.disagreedCount, 2);
  assert.equal(first.totals.partialCount, 1);
  assert.equal(first.totals.unreviewedCount, 0);
  assert.equal(first.pairs[0].forward.count, 2);
  assert.equal(first.pairs[0].reverse.count, 0);

  const swapped = {
    categories: worksheets.categories,
    reviewers: {
      reviewer1: { ...worksheets.reviewers.reviewer2, reviewer: "reviewer-1" },
      reviewer2: { ...worksheets.reviewers.reviewer1, reviewer: "reviewer-2" },
    },
  };
  const second = analyzeCategoryReviewDirectedDisagreements(entries, swapped);
  assert.equal(second.pairs[0].forward.count, first.pairs[0].reverse.count);
  assert.deepEqual(
    second.pairs[0].forward.listings,
    first.pairs[0].reverse.listings.map((listing) => ({
      ...listing,
      reviewer1Reason: listing.reviewer2Reason,
      reviewer2Reason: listing.reviewer1Reason,
    })),
  );
  assert.equal(second.pairs[0].reverse.count, first.pairs[0].forward.count);
  assert.deepEqual(
    second.pairs[0].reverse.listings,
    first.pairs[0].forward.listings.map((listing) => ({
      ...listing,
      reviewer1Reason: listing.reviewer2Reason,
      reviewer2Reason: listing.reviewer1Reason,
    })),
  );
  assert.equal(second.totals.partialCount, first.totals.partialCount);
});

test("rejects repeated IDs in a worksheet", () => {
  const entries = [makeEntry("skill:a")];
  const worksheets = createCategoryReviewWorksheet(entries);
  worksheets.reviewers.reviewer1.items.push({
    ...worksheets.reviewers.reviewer1.items[0],
  });
  assert.throws(
    () => analyzeCategoryReviewDirectedDisagreements(entries, worksheets),
    /duplicate listing IDs/,
  );
});
