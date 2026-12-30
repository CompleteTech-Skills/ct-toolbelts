import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { reportCategoryAgreementByLabel } from "../packages/core/src/category-agreement-by-label.ts";

const row = (listingId, reviewer1Category, reviewer2Category) => ({
  listingId,
  ...(reviewer1Category === undefined ? {} : { reviewer1Category }),
  ...(reviewer2Category === undefined ? {} : { reviewer2Category }),
});

test("reports category use, overlap, one-sided listing IDs, and missing ratings", () => {
  const report = reportCategoryAgreementByLabel([
    row("synthetic-a", "software-development", "software-development"),
    row("synthetic-b", "other", "security"),
    row("synthetic-c", undefined, "other"),
    row("synthetic-d", undefined, undefined),
  ]);

  assert.deepEqual(report.overall, {
    listingCount: 4,
    pairedListingCount: 2,
    agreedListingCount: 1,
    disagreedListingCount: 1,
    partialListingCount: 1,
    unreviewedListingCount: 1,
    missingReviewer1RatingCount: 2,
    missingReviewer2RatingCount: 1,
  });
  assert.deepEqual(
    report.byCategory.map(({ category }) => category),
    [...CATEGORIES],
  );
  assert.deepEqual(
    report.byCategory.find(
      ({ category }) => category === "software-development",
    ),
    {
      category: "software-development",
      reviewer1UsedCount: 1,
      reviewer2UsedCount: 1,
      bothUsedCount: 1,
      onlyReviewer1ListingIds: [],
      onlyReviewer2ListingIds: [],
    },
  );
  assert.deepEqual(
    report.byCategory.find(({ category }) => category === "other"),
    {
      category: "other",
      reviewer1UsedCount: 1,
      reviewer2UsedCount: 1,
      bothUsedCount: 0,
      onlyReviewer1ListingIds: ["synthetic-b"],
      onlyReviewer2ListingIds: ["synthetic-c"],
    },
  );
  assert.deepEqual(
    report.byCategory.find(({ category }) => category === "communication"),
    {
      category: "communication",
      reviewer1UsedCount: 0,
      reviewer2UsedCount: 0,
      bothUsedCount: 0,
      onlyReviewer1ListingIds: [],
      onlyReviewer2ListingIds: [],
    },
  );
});

test("exposes a rare-label disagreement hidden by dominant-label agreement", () => {
  const report = reportCategoryAgreementByLabel([
    row("synthetic-common-1", "software-development", "software-development"),
    row("synthetic-common-2", "software-development", "software-development"),
    row("synthetic-rare", "security", "other"),
  ]);
  assert.equal(report.overall.agreedListingCount, 2);
  assert.equal(report.overall.disagreedListingCount, 1);
  assert.deepEqual(
    report.byCategory.find(({ category }) => category === "security")
      ?.onlyReviewer1ListingIds,
    ["synthetic-rare"],
  );
  assert.deepEqual(
    report.byCategory.find(({ category }) => category === "other")
      ?.onlyReviewer2ListingIds,
    ["synthetic-rare"],
  );
});

test("rejects duplicate listing identifiers", () => {
  assert.throws(
    () =>
      reportCategoryAgreementByLabel([
        row("synthetic-duplicate", "security", "security"),
        row("synthetic-duplicate", "other", "other"),
      ]),
    /duplicate listing IDs: synthetic-duplicate/,
  );
});

test("reviewer order reversal swaps one-sided results and preserves overall totals", () => {
  const input = [
    row("synthetic-a", "security", "other"),
    row("synthetic-b", "software-development", "software-development"),
    row("synthetic-c", undefined, "security"),
  ];
  const forward = reportCategoryAgreementByLabel(input);
  const reverse = reportCategoryAgreementByLabel(
    input.map(({ listingId, reviewer1Category, reviewer2Category }) =>
      row(listingId, reviewer2Category, reviewer1Category),
    ),
  );
  assert.deepEqual(reverse.overall, {
    ...forward.overall,
    missingReviewer1RatingCount: forward.overall.missingReviewer2RatingCount,
    missingReviewer2RatingCount: forward.overall.missingReviewer1RatingCount,
  });
  for (let index = 0; index < CATEGORIES.length; index += 1) {
    const expected = forward.byCategory[index];
    const actual = reverse.byCategory[index];
    assert.equal(actual.category, expected.category);
    assert.equal(actual.reviewer1UsedCount, expected.reviewer2UsedCount);
    assert.equal(actual.reviewer2UsedCount, expected.reviewer1UsedCount);
    assert.equal(actual.bothUsedCount, expected.bothUsedCount);
    assert.deepEqual(
      actual.onlyReviewer1ListingIds,
      expected.onlyReviewer2ListingIds,
    );
    assert.deepEqual(
      actual.onlyReviewer2ListingIds,
      expected.onlyReviewer1ListingIds,
    );
  }
});
