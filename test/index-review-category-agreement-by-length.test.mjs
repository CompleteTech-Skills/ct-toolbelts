import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { reportCategoryReviewSourceAgreement } from "../packages/core/src/category-review-source-agreement.ts";
import {
  DEFAULT_DESCRIPTION_LENGTH_RANGES,
  DESCRIPTION_LENGTH_LIMIT,
  reportCategoryReviewDescriptionLength,
} from "../packages/core/src/category-review-description-length.ts";

function makeListing(slug, name, description, sources = ["synthetic-a"]) {
  const listing = {
    name,
    listingUrl: `https://example.invalid/skills/${slug}`,
    sources,
  };
  if (description !== undefined) listing.description = description;
  return listing;
}

function makeEntry(listing) {
  return entryFromListing(listing, { mayBeSaved: true, private: false });
}

function answer(worksheet, id, category, reason = "") {
  const item = worksheet.items.find((candidate) => candidate.id === id);
  assert.ok(item, `missing worksheet item ${id}`);
  item.category = category;
  item.reason = reason;
}

function groupByLabel(report, label) {
  const group = report.ranges.find((candidate) => candidate.label === label);
  assert.ok(group, `missing range group ${label}`);
  return group;
}

test("groups eligible pairs across boundary lengths and reconciles with overall agreement", () => {
  const listings = [
    makeListing("len-absent", "absent-item", undefined),
    makeListing("len-blank", "blank-item", " \t\n "),
    makeListing("len-1", "one-char", "a"),
    makeListing("len-40", "forty-chars", "b".repeat(40)),
    makeListing("len-41", "forty-one-chars", "c".repeat(41)),
    makeListing("len-120", "one-twenty", "d".repeat(120)),
    makeListing("len-121", "one-twenty-one", "e".repeat(121)),
    makeListing("len-500", "five-hundred", "f".repeat(500)),
    makeListing("len-501", "five-zero-one", "g".repeat(501)),
    makeListing("len-2000", "two-thousand", "h".repeat(2000)),
    makeListing("len-2001", "two-zero-zero-one", "i".repeat(2001)),
    makeListing("len-surrogate", "surrogate-boundary", `${"j".repeat(1999)}😀`),
  ];
  const entries = listings.map(makeEntry);
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  const bySlug = new Map(
    entries.map((entry, index) => [
      listings[index].listingUrl.split("/").pop(),
      entry.id,
    ]),
  );

  // Absent: agreed on explicit "other"
  answer(reviewer1, bySlug.get("len-absent"), "other", "No text to judge.");
  answer(reviewer2, bySlug.get("len-absent"), "other", "Insufficient context.");

  // Blank: disputed
  answer(reviewer1, bySlug.get("len-blank"), "security", "Guess from name.");
  answer(
    reviewer2,
    bySlug.get("len-blank"),
    "testing-and-quality",
    "Unclear job.",
  );

  // 1-40: len-1 agreed, len-40 disputed
  answer(
    reviewer1,
    bySlug.get("len-1"),
    "software-development",
    "Synthetic match.",
  );
  answer(
    reviewer2,
    bySlug.get("len-1"),
    "software-development",
    "Synthetic match.",
  );
  answer(reviewer1, bySlug.get("len-40"), "infrastructure", "Ops hint.");
  answer(reviewer2, bySlug.get("len-40"), "security", "Security hint.");

  // 41-120: len-41 agreed, len-120 partial (reviewer 1 only)
  answer(reviewer1, bySlug.get("len-41"), "data-and-analysis", "Data job.");
  answer(reviewer2, bySlug.get("len-41"), "data-and-analysis", "Data job.");
  answer(reviewer1, bySlug.get("len-120"), "documents-and-files", "File job.");

  // 121-500: len-121 partial (reviewer 2 only), len-500 unreviewed
  answer(
    reviewer2,
    bySlug.get("len-121"),
    "research-and-search",
    "Search job.",
  );

  // 501-2000: len-501 agreed, len-2000 agreed
  answer(reviewer1, bySlug.get("len-501"), "communication", "Messaging.");
  answer(reviewer2, bySlug.get("len-501"), "communication", "Messaging.");
  answer(reviewer1, bySlug.get("len-2000"), "writing-and-content", "Prose.");
  answer(reviewer2, bySlug.get("len-2000"), "writing-and-content", "Prose.");

  // 2001+: both shortened during index conversion
  answer(reviewer1, bySlug.get("len-2001"), "design-and-media", "Media.");
  answer(reviewer2, bySlug.get("len-2001"), "design-and-media", "Media.");
  answer(
    reviewer1,
    bySlug.get("len-surrogate"),
    "business-and-finance",
    "Finance.",
  );
  answer(
    reviewer2,
    bySlug.get("len-surrogate"),
    "testing-and-quality",
    "Checks.",
  );

  // Shuffle reviewer items to confirm joining is strictly by ID.
  reviewer1.items.reverse();
  reviewer2.items = [
    ...reviewer2.items.slice(5),
    ...reviewer2.items.slice(0, 5),
  ];

  const overall = reportCategoryReviewSourceAgreement(worksheets, entries);
  const report = reportCategoryReviewDescriptionLength(worksheets, entries, {
    suppliedListings: listings,
  });

  assert.equal(report.basis, "supplied-reviews-only");
  assert.equal(report.unit, "code-units");
  assert.equal(report.originalLengthSource, "supplied-listings");
  assert.equal(report.descriptionLimit, DESCRIPTION_LENGTH_LIMIT);
  assert.equal(report.ranges.length, DEFAULT_DESCRIPTION_LENGTH_RANGES.length);
  assert.deepEqual(report.editedListings, []);

  // Absent is kept separate from blank and from shortened text.
  assert.equal(report.absentDescription.rowCount, 1);
  assert.equal(report.absentDescription.absentCount, 1);
  assert.equal(report.absentDescription.blankCount, 0);
  assert.equal(report.absentDescription.shortenedCount, 0);
  assert.equal(report.absentDescription.agreedCount, 1);
  assert.equal(report.absentDescription.explicitOtherCount, 1);
  assert.equal(report.absentDescription.pairs[0].suppliedLength, null);
  assert.equal(report.absentDescription.pairs[0].retainedLength, null);

  assert.equal(report.blankDescription.rowCount, 1);
  assert.equal(report.blankDescription.blankCount, 1);
  assert.equal(report.blankDescription.disputedCount, 1);
  assert.equal(report.blankDescription.pairs[0].suppliedLength, 4);
  assert.equal(report.blankDescription.pairs[0].retainedLength, 0);
  assert.equal(report.blankDescription.pairs[0].droppedCount, 4);

  // Check exact boundary ranges
  const r1_40 = groupByLabel(report, "1-40");
  assert.equal(r1_40.rowCount, 2);
  assert.equal(r1_40.agreedCount, 1);
  assert.equal(r1_40.disputedCount, 1);
  assert.equal(r1_40.agreementRate, 0.5);
  assert.equal(r1_40.preservedCount, 2);
  assert.equal(r1_40.shortenedCount, 0);

  const r41_120 = groupByLabel(report, "41-120");
  assert.equal(r41_120.rowCount, 2);
  assert.equal(r41_120.agreedCount, 1);
  assert.equal(r41_120.incompleteCount, 1);
  assert.equal(r41_120.partialCount, 1);
  assert.equal(r41_120.reviewer1OnlyCount, 1);
  assert.equal(r41_120.reviewer2OnlyCount, 0);
  assert.equal(r41_120.agreementRate, 1);

  const r121_500 = groupByLabel(report, "121-500");
  assert.equal(r121_500.rowCount, 2);
  assert.equal(r121_500.pairedCount, 0);
  assert.equal(r121_500.agreementRate, null);
  assert.equal(r121_500.incompleteCount, 2);
  assert.equal(r121_500.partialCount, 1);
  assert.equal(r121_500.unreviewedCount, 1);
  assert.equal(r121_500.reviewer2OnlyCount, 1);

  const r501_2000 = groupByLabel(report, "501-2000");
  assert.equal(r501_2000.rowCount, 2);
  assert.equal(r501_2000.agreedCount, 2);
  assert.equal(r501_2000.shortenedCount, 0);
  assert.equal(r501_2000.preservedCount, 2);

  const r2001 = groupByLabel(report, "2001+");
  assert.equal(r2001.rowCount, 2);
  assert.equal(r2001.shortenedCount, 2);
  assert.equal(r2001.preservedCount, 0);
  assert.equal(r2001.agreedCount, 1);
  assert.equal(r2001.disputedCount, 1);
  assert.equal(r2001.agreementRate, 0.5);

  const plainShortened = r2001.pairs.find(
    (pair) => pair.id === bySlug.get("len-2001"),
  );
  assert.equal(plainShortened.descriptionStatus, "shortened");
  assert.equal(plainShortened.suppliedLength, 2001);
  assert.equal(plainShortened.retainedLength, 2000);
  assert.equal(plainShortened.droppedCount, 1);
  assert.equal(plainShortened.surrogateBoundaryAdjusted, false);

  const surrogateShortened = r2001.pairs.find(
    (pair) => pair.id === bySlug.get("len-surrogate"),
  );
  assert.equal(surrogateShortened.descriptionStatus, "shortened");
  assert.equal(surrogateShortened.suppliedLength, 2001);
  assert.equal(surrogateShortened.retainedLength, 1999);
  assert.equal(surrogateShortened.droppedCount, 2);
  assert.equal(surrogateShortened.surrogateBoundaryAdjusted, true);

  // Reconcile against existing overall agreement report
  assert.deepEqual(report.overallAgreement, overall.overall);
  assert.equal(report.reconciliation.eligiblePlusEditedMatchesOverall, true);
  assert.equal(report.reconciliation.eligibleCount, 12);
  assert.equal(report.reconciliation.editedListingCount, 0);
  assert.equal(report.reconciliation.totalListings, overall.overall.rowCount);
});

test("handles multiline descriptions, CRLF, edited listings, and incomplete pairs", () => {
  const multiline = "Line one.\r\nLine two.\nLine three."; // 33 code units
  const listings = [
    makeListing("multi", "multiline-skill", multiline),
    makeListing("edited-name", "original-name", "Stable short description."),
    makeListing("edited-desc", "desc-skill", "Original text."),
    makeListing("added-desc", "no-desc-skill", undefined),
  ];
  const entries = listings.map(makeEntry);
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  const bySlug = new Map(
    entries.map((entry, index) => [
      listings[index].listingUrl.split("/").pop(),
      entry.id,
    ]),
  );

  // Multiline description is eligible and length includes CRLF and LF.
  answer(
    reviewer1,
    bySlug.get("multi"),
    "documents-and-files",
    "Transforms lines.",
  );
  answer(
    reviewer2,
    bySlug.get("multi"),
    "documents-and-files",
    "Works on files.",
  );

  // Edited name between reviewers: excluded from eligible length groups
  answer(reviewer1, bySlug.get("edited-name"), "security", "R1.");
  answer(reviewer2, bySlug.get("edited-name"), "security", "R2.");
  reviewer2.items.find((item) => item.id === bySlug.get("edited-name")).name =
    "renamed-after-review";

  // Edited description between reviewers: excluded
  answer(reviewer1, bySlug.get("edited-desc"), "security", "R1.");
  answer(reviewer2, bySlug.get("edited-desc"), "infrastructure", "R2.");
  reviewer2.items.find(
    (item) => item.id === bySlug.get("edited-desc"),
  ).description = "Changed text.";

  // Reviewer 2 saw a description where reviewer 1 saw none: excluded, partial
  answer(reviewer1, bySlug.get("added-desc"), "other", "No text.");
  reviewer2.items.find(
    (item) => item.id === bySlug.get("added-desc"),
  ).description = "Added later.";

  const report = reportCategoryReviewDescriptionLength(worksheets, entries, {
    suppliedListings: listings,
  });

  const r1_40 = groupByLabel(report, "1-40");
  assert.equal(r1_40.rowCount, 1);
  assert.equal(r1_40.pairs[0].id, bySlug.get("multi"));
  assert.equal(r1_40.pairs[0].suppliedLength, multiline.length);
  assert.equal(r1_40.pairs[0].retainedLength, multiline.length);
  assert.equal(r1_40.pairs[0].descriptionStatus, "preserved");

  assert.equal(report.editedListings.length, 3);
  assert.deepEqual(
    report.editedListings.map((item) => ({
      id: item.id,
      fields: item.fields,
      status: item.status,
    })),
    [
      {
        id: bySlug.get("added-desc"),
        fields: ["description"],
        status: "partial",
      },
      {
        id: bySlug.get("edited-desc"),
        fields: ["description"],
        status: "disputed",
      },
      { id: bySlug.get("edited-name"), fields: ["name"], status: "agreed" },
    ],
  );

  // Still reconciles cleanly with overall agreement (1 eligible + 3 edited = 4)
  assert.equal(report.reconciliation.eligibleCount, 1);
  assert.equal(report.reconciliation.editedListingCount, 3);
  assert.equal(report.reconciliation.totalListings, 4);
  assert.equal(report.reconciliation.overallRowCount, 4);
  assert.equal(report.reconciliation.eligiblePlusEditedMatchesOverall, true);
});

test("supports custom ranges and index-entry-only mode without mutating inputs", () => {
  const listings = [
    makeListing("short", "short-skill", "tiny"),
    makeListing("medium", "medium-skill", "x".repeat(25)),
    makeListing("none", "none-skill", undefined),
  ];
  const entries = listings.map(makeEntry);
  const worksheets = createCategoryReviewWorksheet(entries);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  for (const item of reviewer1.items) item.category = "other";
  for (const item of reviewer2.items) item.category = "other";

  const snapshotEntries = structuredClone(entries);
  const snapshotWorksheets = structuredClone(worksheets);

  const report = reportCategoryReviewDescriptionLength(worksheets, entries, {
    ranges: [
      { label: "tiny", min: 1, max: 10 },
      { label: "longer", min: 11, max: null },
    ],
  });

  assert.equal(report.originalLengthSource, "index-entries");
  assert.equal(report.absentDescription.rowCount, 1);
  assert.equal(groupByLabel(report, "tiny").rowCount, 1);
  assert.equal(groupByLabel(report, "longer").rowCount, 1);
  assert.equal(report.reconciliation.eligiblePlusEditedMatchesOverall, true);
  assert.deepEqual(entries, snapshotEntries);
  assert.deepEqual(worksheets, snapshotWorksheets);

  // Empty sample
  const empty = reportCategoryReviewDescriptionLength(
    createCategoryReviewWorksheet([]),
    [],
  );
  assert.equal(empty.absentDescription.rowCount, 0);
  assert.equal(empty.absentDescription.agreementRate, null);
  assert.equal(empty.blankDescription.rowCount, 0);
  assert.equal(empty.blankDescription.agreementRate, null);
  assert.equal(empty.reconciliation.totalListings, 0);
  assert.equal(empty.reconciliation.eligiblePlusEditedMatchesOverall, true);
});

test("rejects invalid ranges, uncovered lengths, and mismatched suppliedListings", () => {
  const listings = [makeListing("a", "alpha", "x".repeat(15))];
  const entries = listings.map(makeEntry);
  const worksheets = createCategoryReviewWorksheet(entries);

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        ranges: [],
      }),
    /non-empty array/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        ranges: [
          { label: "a", min: 1, max: 10 },
          { label: "b", min: 10, max: 20 },
        ],
      }),
    /must start after previous range max/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        ranges: [
          { label: "a", min: 1, max: null },
          { label: "b", min: 10, max: 20 },
        ],
      }),
    /cannot follow an unbounded range/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        ranges: [{ label: "too-narrow", min: 1, max: 10 }],
      }),
    /does not fall in any configured range/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        suppliedListings: [],
      }),
    /suppliedListings is missing IDs/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        suppliedListings: [
          listings[0],
          makeListing("ghost", "ghost", "Unexpected."),
        ],
      }),
    /suppliedListings has unknown IDs/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        suppliedListings: [listings[0], listings[0]],
      }),
    /suppliedListings has duplicate IDs/,
  );

  assert.throws(
    () =>
      reportCategoryReviewDescriptionLength(worksheets, entries, {
        extra: true,
      }),
    /unknown key extra/,
  );
});
