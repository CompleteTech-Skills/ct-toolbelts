import assert from "node:assert/strict";
import test from "node:test";
import {
  CATEGORIES,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { reportCategoryReviewReasonCoverage } from "../packages/core/src/category-review-reason-coverage.ts";
import { createBlindReviewListingCodes } from "../packages/core/src/blind-review-listing-codes.ts";

function listing(overrides = {}) {
  return {
    name: "same name",
    listingUrl: "https://site.invalid/one",
    sources: ["synthetic"],
    ...overrides,
  };
}

test("codes hide URL and repository identities and restore answers by code after sorting", () => {
  const entries = [
    entryFromListing(listing({ listingUrl: "https://site.invalid/a" }), {
      mayBeSaved: true,
    }),
    entryFromListing(
      listing({
        repo: "example/private-name",
        path: "skills/b",
        listingUrl: "https://site.invalid/b",
      }),
      { mayBeSaved: true },
    ),
    entryFromListing(
      listing({
        repo: "example/private-name",
        path: "skills/a",
        listingUrl: "https://site.invalid/c",
      }),
      { mayBeSaved: true },
    ),
  ];
  const review = createBlindReviewListingCodes(entries);
  const blind = review.worksheets;
  const codes = blind.reviewers.reviewer1.items.map(({ id }) => id);
  assert.equal(new Set(codes).size, entries.length);
  assert.ok(codes.every((code) => /^row-\d{6}$/.test(code)));
  assert.equal(JSON.stringify(blind).includes("site.invalid"), false);
  assert.equal(JSON.stringify(blind).includes("private-name"), false);
  assert.deepEqual(
    blind.reviewers.reviewer1.items.map((row) => row.name),
    ["same name", "same name", "same name"],
  );

  const reviewer1 = structuredClone(blind.reviewers.reviewer1);
  reviewer1.items[0].category = "security";
  reviewer1.items[1].category = "other";
  reviewer1.items.pop();
  reviewer1.items.reverse();
  const reviewer2 = structuredClone(blind.reviewers.reviewer2);
  reviewer2.items[2].category = "security";
  reviewer2.items[2].reason = "Synthetic reason.";
  reviewer2.items[0].category = "other";

  const restored = review.restoreAnswers({ reviewer1, reviewer2 });
  assert.deepEqual(restored.unanswered.reviewer1, [entries[0].id]);
  assert.deepEqual(restored.unanswered.reviewer2, [entries[1].id]);
  assert.equal(
    restored.worksheets.reviewers.reviewer1.items.find(
      (row) => row.id === entries[1].id,
    ).category,
    "other",
  );
  assert.equal(
    restored.worksheets.reviewers.reviewer1.items.find(
      (row) => row.id === entries[0].id,
    ).category,
    "",
  );
  assert.equal(
    restored.worksheets.reviewers.reviewer2.items.find(
      (row) => row.id === entries[0].id,
    ).reason,
    "Synthetic reason.",
  );
  assert.equal(
    reportCategoryReviewReasonCoverage(restored.worksheets).agreement
      .incompleteCount,
    2,
  );
});

test("rejects unknown and repeated codes independently per reviewer", () => {
  const review = createBlindReviewListingCodes([
    entryFromListing(listing(), { mayBeSaved: true }),
  ]);
  const valid1 = structuredClone(review.worksheets.reviewers.reviewer1);
  const valid2 = structuredClone(review.worksheets.reviewers.reviewer2);
  valid1.items[0].id = "row-999999";
  assert.throws(
    () => review.restoreAnswers({ reviewer1: valid1, reviewer2: valid2 }),
    /unknown row code/,
  );

  const duplicate = structuredClone(review.worksheets.reviewers.reviewer1);
  duplicate.items.push(structuredClone(duplicate.items[0]));
  assert.throws(
    () => review.restoreAnswers({ reviewer1: duplicate, reviewer2: valid2 }),
    /repeated row code/,
  );
});

test("separate calls have independent code lookups and preserve explicit other choices", () => {
  const entries = [entryFromListing(listing(), { mayBeSaved: true })];
  const first = createBlindReviewListingCodes(entries);
  const secondEntry = entryFromListing(
    listing({ listingUrl: "https://site.invalid/two" }),
    { mayBeSaved: true },
  );
  const second = createBlindReviewListingCodes([secondEntry]);
  const answers = (review, category) => {
    const reviewer1 = structuredClone(review.worksheets.reviewers.reviewer1);
    const reviewer2 = structuredClone(review.worksheets.reviewers.reviewer2);
    reviewer1.items[0].category = category;
    reviewer2.items[0].category = category;
    return review.restoreAnswers({ reviewer1, reviewer2 });
  };
  const restoredFirst = answers(first, "other");
  const restoredSecond = answers(second, "");
  assert.equal(
    restoredFirst.worksheets.reviewers.reviewer1.items[0].category,
    "other",
  );
  assert.equal(
    restoredSecond.worksheets.reviewers.reviewer1.items[0].category,
    "",
  );
  assert.deepEqual(restoredFirst.unanswered.reviewer1, []);
  assert.deepEqual(restoredSecond.unanswered.reviewer1, [secondEntry.id]);
  assert.ok(CATEGORIES.includes("other"));
});
