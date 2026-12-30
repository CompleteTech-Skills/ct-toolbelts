import assert from "node:assert/strict";
import test from "node:test";
import { summarizeCategoryReviewCoverage } from "../packages/core/src/category-review-coverage.ts";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";

// All fixtures in this file are invented synthetic records for offline unit tests.

test("empty sample returns zero counts and null agreement rate", () => {
  const report = summarizeCategoryReviewCoverage([], []);
  assert.deepEqual(report, {
    overall: {
      total: 0,
      paired: 0,
      singleReviewer: 0,
      unreviewed: 0,
      explicitOtherAnswers: 0,
      missingAnswers: 0,
      listingsWithMissingAnswer: 0,
      pairedAgreed: 0,
      pairedDisagreed: 0,
      agreementRate: null,
    },
    bySource: [],
    byReviewer: [],
    listings: [],
    categories: [...CATEGORIES],
    exactDuplicateReviewsIgnored: 0,
    multiSourceListingCount: 0,
  });
});

test("reports uneven reviewer coverage across sources and reviewers", () => {
  const listings = [
    { listingId: "syn:alpha", sources: ["source-one"] },
    { listingId: "syn:beta", sources: ["source-one"] },
    { listingId: "syn:gamma", sources: ["source-two"] },
    { listingId: "syn:delta", sources: ["source-two"] },
    { listingId: "syn:epsilon", sources: ["source-three"] },
  ];
  const reviews = [
    {
      listingId: "syn:alpha",
      reviewerId: "rev-a",
      category: "documents-and-files",
    },
    {
      listingId: "syn:alpha",
      reviewerId: "rev-b",
      category: "documents-and-files",
    },
    { listingId: "syn:beta", reviewerId: "rev-a", category: "security" },
    { listingId: "syn:beta", reviewerId: "rev-b", category: "infrastructure" },
    {
      listingId: "syn:gamma",
      reviewerId: "rev-a",
      category: "testing-and-quality",
    },
    { listingId: "syn:delta", reviewerId: "rev-b", category: null },
  ];

  const report = summarizeCategoryReviewCoverage(listings, reviews);

  assert.deepEqual(report.overall, {
    total: 5,
    paired: 2,
    singleReviewer: 1,
    unreviewed: 2,
    explicitOtherAnswers: 0,
    missingAnswers: 1,
    listingsWithMissingAnswer: 1,
    pairedAgreed: 1,
    pairedDisagreed: 1,
    agreementRate: 0.5,
  });

  assert.deepEqual(report.bySource, [
    {
      source: "source-one",
      total: 2,
      paired: 2,
      singleReviewer: 0,
      unreviewed: 0,
      explicitOtherAnswers: 0,
      missingAnswers: 0,
      listingsWithMissingAnswer: 0,
      pairedAgreed: 1,
      pairedDisagreed: 1,
      agreementRate: 0.5,
    },
    {
      source: "source-three",
      total: 1,
      paired: 0,
      singleReviewer: 0,
      unreviewed: 1,
      explicitOtherAnswers: 0,
      missingAnswers: 0,
      listingsWithMissingAnswer: 0,
      pairedAgreed: 0,
      pairedDisagreed: 0,
      agreementRate: null,
    },
    {
      source: "source-two",
      total: 2,
      paired: 0,
      singleReviewer: 1,
      unreviewed: 1,
      explicitOtherAnswers: 0,
      missingAnswers: 1,
      listingsWithMissingAnswer: 1,
      pairedAgreed: 0,
      pairedDisagreed: 0,
      agreementRate: null,
    },
  ]);

  assert.deepEqual(report.byReviewer, [
    {
      reviewerId: "rev-a",
      answeredListings: 3,
      missingListings: 0,
      explicitOtherListings: 0,
    },
    {
      reviewerId: "rev-b",
      answeredListings: 2,
      missingListings: 1,
      explicitOtherListings: 0,
    },
  ]);
});

test("counts multi-site listings once overall and once under each source", () => {
  const listings = [
    { listingId: "syn:shared", sources: ["site-a", "site-b"] },
    { listingId: "syn:shared", sources: ["site-b", "site-c"] },
    { listingId: "syn:only-a", sources: ["site-a"] },
  ];
  const reviews = [
    { listingId: "syn:shared", reviewerId: "rev-1", category: "security" },
    { listingId: "syn:shared", reviewerId: "rev-2", category: "security" },
  ];

  const report = summarizeCategoryReviewCoverage(listings, reviews);

  assert.equal(report.overall.total, 2);
  assert.equal(report.overall.paired, 1);
  assert.equal(report.overall.unreviewed, 1);
  assert.equal(report.overall.agreementRate, 1);
  assert.equal(report.multiSourceListingCount, 1);

  assert.deepEqual(
    report.bySource.map((entry) => ({
      source: entry.source,
      total: entry.total,
      paired: entry.paired,
      unreviewed: entry.unreviewed,
    })),
    [
      { source: "site-a", total: 2, paired: 1, unreviewed: 1 },
      { source: "site-b", total: 1, paired: 1, unreviewed: 0 },
      { source: "site-c", total: 1, paired: 1, unreviewed: 0 },
    ],
  );

  const shared = report.listings.find(
    (item) => item.listingId === "syn:shared",
  );
  assert.deepEqual(shared?.sources, ["site-a", "site-b", "site-c"]);
});

test("keeps explicit other distinct from missing answers", () => {
  const listings = [
    { listingId: "syn:other-paired", sources: ["site-a"] },
    { listingId: "syn:other-and-missing", sources: ["site-a"] },
    { listingId: "syn:only-missing", sources: ["site-b"] },
  ];
  const reviews = [
    {
      listingId: "syn:other-paired",
      reviewerId: "rev-1",
      category: "other",
      reason: "does not match a fixed category",
    },
    {
      listingId: "syn:other-paired",
      reviewerId: "rev-2",
      category: "other",
    },
    {
      listingId: "syn:other-and-missing",
      reviewerId: "rev-1",
      category: "other",
    },
    {
      listingId: "syn:other-and-missing",
      reviewerId: "rev-2",
    },
    {
      listingId: "syn:only-missing",
      reviewerId: "rev-1",
      category: undefined,
    },
    {
      listingId: "syn:only-missing",
      reviewerId: "rev-2",
      category: null,
    },
  ];

  const report = summarizeCategoryReviewCoverage(listings, reviews);

  assert.deepEqual(report.overall, {
    total: 3,
    paired: 1,
    singleReviewer: 1,
    unreviewed: 1,
    explicitOtherAnswers: 3,
    missingAnswers: 3,
    listingsWithMissingAnswer: 2,
    pairedAgreed: 1,
    pairedDisagreed: 0,
    agreementRate: 1,
  });

  const otherPaired = report.listings.find(
    (item) => item.listingId === "syn:other-paired",
  );
  assert.equal(otherPaired?.status, "paired");
  assert.equal(otherPaired?.agreed, true);
  assert.equal(otherPaired?.explicitOtherCount, 2);
  assert.deepEqual(otherPaired?.missingReviewers, []);

  const otherAndMissing = report.listings.find(
    (item) => item.listingId === "syn:other-and-missing",
  );
  assert.equal(otherAndMissing?.status, "single-reviewer");
  assert.equal(otherAndMissing?.agreed, null);
  assert.equal(otherAndMissing?.explicitOtherCount, 1);
  assert.deepEqual(otherAndMissing?.missingReviewers, ["rev-2"]);

  const onlyMissing = report.listings.find(
    (item) => item.listingId === "syn:only-missing",
  );
  assert.equal(onlyMissing?.status, "unreviewed");
  assert.equal(onlyMissing?.explicitOtherCount, 0);
  assert.deepEqual(onlyMissing?.missingReviewers, ["rev-1", "rev-2"]);

  assert.deepEqual(report.byReviewer, [
    {
      reviewerId: "rev-1",
      answeredListings: 2,
      missingListings: 1,
      explicitOtherListings: 2,
    },
    {
      reviewerId: "rev-2",
      answeredListings: 1,
      missingListings: 2,
      explicitOtherListings: 1,
    },
  ]);
});

test("produces identical reports for shuffled listings and review rows", () => {
  const listings = [
    { listingId: "syn:1", sources: ["s-b", "s-a"] },
    { listingId: "syn:2", sources: ["s-c"] },
    { listingId: "syn:3", sources: ["s-a"] },
    { listingId: "syn:4", sources: ["s-b"] },
  ];
  const reviews = [
    { listingId: "syn:1", reviewerId: "r-2", category: "security" },
    { listingId: "syn:1", reviewerId: "r-1", category: "security" },
    { listingId: "syn:2", reviewerId: "r-2", category: "data-and-analysis" },
    { listingId: "syn:2", reviewerId: "r-1", category: "other" },
    { listingId: "syn:3", reviewerId: "r-1", category: null },
    { listingId: "syn:4", reviewerId: "r-2", category: "communication" },
  ];

  const baseline = summarizeCategoryReviewCoverage(listings, reviews);
  const shuffled = summarizeCategoryReviewCoverage(
    [listings[2], listings[0], listings[3], listings[1]],
    [reviews[5], reviews[2], reviews[0], reviews[4], reviews[1], reviews[3]],
  );

  assert.deepEqual(shuffled, baseline);
});

test("deduplicates exact duplicate reviews and rejects conflicts", () => {
  const listings = [{ listingId: "syn:dup", sources: ["s-a"] }];
  const exactDuplicates = [
    {
      listingId: "syn:dup",
      reviewerId: "r-1",
      category: "writing-and-content",
    },
    {
      listingId: "syn:dup",
      reviewerId: "r-1",
      category: "writing-and-content",
      reason: "drafts prose",
    },
    {
      listingId: "syn:dup",
      reviewerId: "r-2",
      category: null,
    },
    {
      listingId: "syn:dup",
      reviewerId: "r-2",
    },
  ];

  const report = summarizeCategoryReviewCoverage(listings, exactDuplicates);
  assert.equal(report.exactDuplicateReviewsIgnored, 2);
  assert.equal(report.overall.singleReviewer, 1);
  assert.equal(report.overall.missingAnswers, 1);

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(listings, [
        { listingId: "syn:dup", reviewerId: "r-1", category: "security" },
        { listingId: "syn:dup", reviewerId: "r-1", category: "infrastructure" },
      ]),
    /conflicting duplicate review/i,
  );

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(listings, [
        { listingId: "syn:dup", reviewerId: "r-1", category: "other" },
        { listingId: "syn:dup", reviewerId: "r-1", category: null },
      ]),
    /conflicting duplicate review/i,
  );

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(listings, [
        { listingId: "syn:dup", reviewerId: "r-1", category: "other" },
        { listingId: "syn:dup", reviewerId: "r-1" },
      ]),
    /conflicting duplicate review/i,
  );

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(listings, [
        {
          listingId: "syn:dup",
          reviewerId: "r-1",
          category: "security",
          reason: "first reason",
        },
        {
          listingId: "syn:dup",
          reviewerId: "r-1",
          category: "security",
          reason: "different reason",
        },
      ]),
    /conflicting duplicate review reason/i,
  );
});

test("reuses fixed categories and rejects invalid inputs without mutating", () => {
  const listings = [{ listingId: "syn:one", sources: ["s-b", "s-a"] }];
  const reviews = [
    {
      listingId: "syn:one",
      reviewerId: "r-1",
      category: "research-and-search",
    },
  ];
  const listingsBefore = structuredClone(listings);
  const reviewsBefore = structuredClone(reviews);

  const report = summarizeCategoryReviewCoverage(listings, reviews);
  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.deepEqual(listings, listingsBefore);
  assert.deepEqual(reviews, reviewsBefore);

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(listings, [
        { listingId: "syn:one", reviewerId: "r-1", category: "not-a-category" },
      ]),
    /fixed category/i,
  );

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(listings, [
        { listingId: "syn:one", reviewerId: "r-1", category: "" },
      ]),
    /fixed category/i,
  );

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(listings, [
        {
          listingId: "syn:unknown",
          reviewerId: "r-1",
          category: "security",
        },
      ]),
    /unknown listing/i,
  );

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(
        [{ listingId: "syn:empty-sources", sources: [] }],
        [],
      ),
    /non-empty/i,
  );

  assert.throws(
    () =>
      summarizeCategoryReviewCoverage(
        [{ listingId: "syn:extra", sources: ["s-a"], extra: true }],
        [],
      ),
    /unknown key/i,
  );

  const sparse = [];
  sparse[1] = { listingId: "syn:sparse", sources: ["s-a"] };
  assert.throws(() => summarizeCategoryReviewCoverage(sparse, []), /missing/i);
});
