import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCategoryReviewUnusedLabels } from "../packages/core/src/category-review-unused-labels.ts";
import {
  CATEGORIES,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";

function worksheet(reviewer, rows) {
  return {
    reviewer,
    items: rows.map(([id, category, reason = "Synthetic choice."]) => ({
      id,
      name: id,
      category,
      reason,
    })),
  };
}

function pair(firstRows, secondRows) {
  return {
    reviewers: {
      reviewer1: worksheet("reviewer-1", firstRows),
      reviewer2: worksheet("reviewer-2", secondRows),
    },
  };
}

function byCategoryMap(report) {
  return new Map(report.byCategory.map((entry) => [entry.category, entry]));
}

test("empty worksheets report every fixed category as unused", () => {
  const report = analyzeCategoryReviewUnusedLabels(pair([], []));

  assert.deepEqual(report.categories, [...CATEGORIES]);
  assert.equal(report.listingCount, 0);
  assert.equal(report.completePairCount, 0);
  assert.deepEqual(report.incomplete, {
    reviewer1OnlyIds: [],
    reviewer2OnlyIds: [],
    neitherIds: [],
    totalCount: 0,
  });
  assert.deepEqual(report.explicitOther, {
    reviewer1Ids: [],
    reviewer2Ids: [],
    bothIds: [],
  });
  assert.deepEqual(report.unanswered, {
    reviewer1Ids: [],
    reviewer2Ids: [],
  });
  assert.deepEqual(report.byStatus, {
    bothSameListing: [],
    bothSeparately: [],
    reviewer1Only: [],
    reviewer2Only: [],
    unused: [...CATEGORIES],
  });
  assert.deepEqual(report.disagreements, []);
  assert.equal(report.byCategory.length, CATEGORIES.length);
  for (const entry of report.byCategory) {
    assert.equal(entry.status, "unused");
    assert.deepEqual(entry.pairedAgreedIds, []);
    assert.deepEqual(entry.pairedReviewer1DisagreementIds, []);
    assert.deepEqual(entry.pairedReviewer2DisagreementIds, []);
    assert.deepEqual(entry.disagreementIds, []);
    assert.deepEqual(entry.incomplete, {
      reviewer1OnlyIds: [],
      reviewer2OnlyIds: [],
    });
    assert.deepEqual(entry.counts, {
      pairedAgreed: 0,
      pairedReviewer1Disagreed: 0,
      pairedReviewer2Disagreed: 0,
      reviewer1PairedTotal: 0,
      reviewer2PairedTotal: 0,
      incompleteReviewer1Only: 0,
      incompleteReviewer2Only: 0,
    });
  }
});

test("classifies both-same-listing, both-separately, reviewer-only and unused categories with disagreement IDs", () => {
  const report = analyzeCategoryReviewUnusedLabels(
    pair(
      [
        ["agreed-sec", "security"],
        ["swap-a", "infrastructure"],
        ["swap-b", "data-and-analysis"],
        ["r1-only", "design-and-media"],
      ],
      [
        ["agreed-sec", "security"],
        ["swap-a", "data-and-analysis"],
        ["swap-b", "infrastructure"],
        ["r1-only", "writing-and-content"],
      ],
    ),
  );

  assert.equal(report.listingCount, 4);
  assert.equal(report.completePairCount, 4);
  assert.equal(report.incomplete.totalCount, 0);
  assert.deepEqual(report.byStatus.bothSameListing, ["security"]);
  assert.deepEqual(report.byStatus.bothSeparately, [
    "infrastructure",
    "data-and-analysis",
  ]);
  assert.deepEqual(report.byStatus.reviewer1Only, ["design-and-media"]);
  assert.deepEqual(report.byStatus.reviewer2Only, ["writing-and-content"]);

  const accounted = [
    ...report.byStatus.bothSameListing,
    ...report.byStatus.bothSeparately,
    ...report.byStatus.reviewer1Only,
    ...report.byStatus.reviewer2Only,
    ...report.byStatus.unused,
  ];
  assert.equal(accounted.length, CATEGORIES.length);
  assert.equal(new Set(accounted).size, CATEGORIES.length);
  assert.ok(report.byStatus.unused.includes("communication"));
  assert.ok(report.byStatus.unused.includes("other"));

  assert.deepEqual(report.disagreements, [
    {
      id: "r1-only",
      reviewer1Category: "design-and-media",
      reviewer2Category: "writing-and-content",
    },
    {
      id: "swap-a",
      reviewer1Category: "infrastructure",
      reviewer2Category: "data-and-analysis",
    },
    {
      id: "swap-b",
      reviewer1Category: "data-and-analysis",
      reviewer2Category: "infrastructure",
    },
  ]);

  const map = byCategoryMap(report);
  assert.deepEqual(map.get("security").pairedAgreedIds, ["agreed-sec"]);
  assert.deepEqual(map.get("security").disagreementIds, []);
  assert.deepEqual(map.get("infrastructure").pairedReviewer1DisagreementIds, [
    "swap-a",
  ]);
  assert.deepEqual(map.get("infrastructure").pairedReviewer2DisagreementIds, [
    "swap-b",
  ]);
  assert.deepEqual(map.get("infrastructure").disagreementIds, [
    "swap-a",
    "swap-b",
  ]);
  assert.deepEqual(map.get("design-and-media").disagreementIds, ["r1-only"]);
  assert.deepEqual(map.get("writing-and-content").disagreementIds, ["r1-only"]);
});

test("handles completely disjoint choices without claiming agreement", () => {
  const report = analyzeCategoryReviewUnusedLabels(
    pair(
      [
        ["d1", "software-development"],
        ["d2", "testing-and-quality"],
      ],
      [
        ["d1", "security"],
        ["d2", "infrastructure"],
      ],
    ),
  );

  assert.equal(report.completePairCount, 2);
  assert.deepEqual(report.byStatus.bothSameListing, []);
  assert.deepEqual(report.byStatus.bothSeparately, []);
  assert.deepEqual(report.byStatus.reviewer1Only, [
    "software-development",
    "testing-and-quality",
  ]);
  assert.deepEqual(report.byStatus.reviewer2Only, [
    "security",
    "infrastructure",
  ]);
  assert.equal(report.byStatus.unused.length, CATEGORIES.length - 4);
  assert.deepEqual(
    report.disagreements.map((entry) => entry.id),
    ["d1", "d2"],
  );
});

test("keeps incomplete pairs separate and distinguishes explicit other from unanswered rows", () => {
  const report = analyzeCategoryReviewUnusedLabels(
    pair(
      [
        ["both-other", "other"],
        ["r1-other-vs-sec", "other"],
        ["r1-other-missing-r2", "other"],
        ["r2-only-blank", ""],
        ["neither-blank", ""],
        ["r1-sec-absent-r2", "security"],
      ],
      [
        ["both-other", "other"],
        ["r1-other-vs-sec", "security"],
        ["r1-other-missing-r2", ""],
        ["r2-only-blank", "communication"],
        ["neither-blank", ""],
      ],
    ),
  );

  assert.equal(report.listingCount, 6);
  assert.equal(report.completePairCount, 2);
  assert.deepEqual(report.incomplete, {
    reviewer1OnlyIds: ["r1-other-missing-r2", "r1-sec-absent-r2"],
    reviewer2OnlyIds: ["r2-only-blank"],
    neitherIds: ["neither-blank"],
    totalCount: 4,
  });
  assert.deepEqual(report.explicitOther, {
    reviewer1Ids: ["both-other", "r1-other-missing-r2", "r1-other-vs-sec"],
    reviewer2Ids: ["both-other"],
    bothIds: ["both-other"],
  });
  assert.deepEqual(report.unanswered, {
    reviewer1Ids: ["neither-blank", "r2-only-blank"],
    reviewer2Ids: ["neither-blank", "r1-other-missing-r2", "r1-sec-absent-r2"],
  });
  assert.deepEqual(report.disagreements, [
    {
      id: "r1-other-vs-sec",
      reviewer1Category: "other",
      reviewer2Category: "security",
    },
  ]);

  const map = byCategoryMap(report);
  assert.equal(map.get("other").status, "both-same-listing");
  assert.deepEqual(map.get("other").pairedAgreedIds, ["both-other"]);
  assert.deepEqual(map.get("other").disagreementIds, ["r1-other-vs-sec"]);
  assert.deepEqual(map.get("other").incomplete, {
    reviewer1OnlyIds: ["r1-other-missing-r2"],
    reviewer2OnlyIds: [],
  });
  assert.equal(map.get("security").status, "reviewer-2-only");
  assert.deepEqual(map.get("security").incomplete, {
    reviewer1OnlyIds: ["r1-sec-absent-r2"],
    reviewer2OnlyIds: [],
  });
  assert.equal(map.get("communication").status, "unused");
  assert.deepEqual(map.get("communication").incomplete, {
    reviewer1OnlyIds: [],
    reviewer2OnlyIds: ["r2-only-blank"],
  });
});

test("is order independent and does not mutate input worksheets", () => {
  const firstInput = pair(
    [
      ["z-item", "business-and-finance"],
      ["a-item", "security"],
      ["m-item", "other"],
      ["p-item", ""],
    ],
    [
      ["a-item", "security"],
      ["m-item", "research-and-search"],
      ["z-item", "documents-and-files"],
      ["p-item", "communication"],
    ],
  );
  const reorderedInput = pair(
    [
      ["m-item", "other"],
      ["p-item", ""],
      ["z-item", "business-and-finance"],
      ["a-item", "security"],
    ],
    [
      ["p-item", "communication"],
      ["z-item", "documents-and-files"],
      ["a-item", "security"],
      ["m-item", "research-and-search"],
    ],
  );

  const snapshot = structuredClone(firstInput);
  const firstReport = analyzeCategoryReviewUnusedLabels(firstInput);
  const reorderedReport = analyzeCategoryReviewUnusedLabels(reorderedInput);

  assert.deepEqual(firstReport, reorderedReport);
  assert.deepEqual(firstInput, snapshot);
});

test("works with createCategoryReviewWorksheet output using synthetic entries", () => {
  const entries = [
    entryFromListing(
      {
        name: "Alpha",
        listingUrl: "https://example.invalid/alpha",
        sources: ["synthetic-source"],
      },
      { mayBeSaved: false },
    ),
    entryFromListing(
      {
        name: "Beta",
        listingUrl: "https://example.invalid/beta",
        sources: ["synthetic-source"],
      },
      { mayBeSaved: false },
    ),
  ];
  const sheets = createCategoryReviewWorksheet(entries);
  sheets.reviewers.reviewer1.items[0].category = "security";
  sheets.reviewers.reviewer2.items[0].category = "security";
  sheets.reviewers.reviewer1.items[1].category = "other";

  const report = analyzeCategoryReviewUnusedLabels(sheets);
  assert.equal(report.listingCount, 2);
  assert.equal(report.completePairCount, 1);
  assert.equal(report.incomplete.totalCount, 1);
  assert.deepEqual(report.byStatus.bothSameListing, ["security"]);
  assert.equal(report.byStatus.unused.length, CATEGORIES.length - 1);
});

test("rejects duplicate IDs and invalid worksheet inputs", () => {
  assert.throws(
    () =>
      analyzeCategoryReviewUnusedLabels(
        pair(
          [
            ["dup", "security"],
            ["dup", "other"],
          ],
          [["dup", "security"]],
        ),
      ),
    /duplicate listing ID/i,
  );
  assert.throws(
    () =>
      analyzeCategoryReviewUnusedLabels(
        pair(
          [["dup", "security"]],
          [
            ["dup", "security"],
            ["dup", "infrastructure"],
          ],
        ),
      ),
    /duplicate listing ID/i,
  );
  assert.throws(() => analyzeCategoryReviewUnusedLabels(null), TypeError);
  assert.throws(() => analyzeCategoryReviewUnusedLabels({}), TypeError);
  assert.throws(
    () =>
      analyzeCategoryReviewUnusedLabels({
        reviewers: {
          reviewer1: worksheet("reviewer-2", []),
          reviewer2: worksheet("reviewer-2", []),
        },
      }),
    TypeError,
  );
  assert.throws(
    () =>
      analyzeCategoryReviewUnusedLabels(pair([["a", "not-a-category"]], [])),
    TypeError,
  );
  assert.throws(
    () => analyzeCategoryReviewUnusedLabels(pair([["   ", "security"]], [])),
    TypeError,
  );
  assert.throws(() => {
    const items = [];
    items.length = 1;
    analyzeCategoryReviewUnusedLabels({
      reviewers: {
        reviewer1: { reviewer: "reviewer-1", items },
        reviewer2: worksheet("reviewer-2", []),
      },
    });
  }, TypeError);
});
