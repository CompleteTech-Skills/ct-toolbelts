import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { mergedSkillToListing } from "../packages/core/src/index-search-batches.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const sourceListing = (source, tags, overrides = {}) => ({
  source,
  name: "Quiet helper",
  listingUrl: "https://catalog.invalid/quiet-helper",
  repo: "github.com/synthetic/quiet-helper",
  path: "skill",
  tags,
  ...overrides,
});

const entryFor = (listings) => {
  const [merged] = mergeListings(listings);
  assert.ok(merged, "synthetic listings merge to one skill");
  const listing = mergedSkillToListing(merged);
  const entry = entryFromListing(listing, {
    mayBeSaved: true,
    private: false,
  });
  return { listing, entry, inferred: inferFields(entry) };
};

test("repeated clear category wording is deduplicated and order independent", () => {
  const single = [sourceListing("alpha", ["PDF"])];
  const repeated = [
    sourceListing("zeta", ["pdf"]),
    sourceListing("alpha", ["PDF"]),
    sourceListing("middle", ["PDF"]),
  ];
  const reversed = [...repeated].reverse();
  const baseline = entryFor(single);
  const duplicated = entryFor(repeated);
  const reordered = entryFor(reversed);

  assert.deepEqual(baseline.listing.tags, ["PDF"]);
  assert.deepEqual(duplicated.listing.tags, ["PDF", "pdf"]);
  assert.deepEqual(duplicated.listing.tags, reordered.listing.tags);
  assert.equal(baseline.inferred.category.value, "documents-and-files");
  assert.equal(duplicated.inferred.category.value, "documents-and-files");
  assert.equal(duplicated.inferred.category.origin, "worked-out");
  assert.deepEqual(duplicated.inferred, reordered.inferred);
});

test("repeating a tied category tag does not break the tie", () => {
  const single = entryFor([sourceListing("alpha", ["cloud test"])]);
  const repeated = entryFor([
    sourceListing("zeta", ["CLOUD TEST"]),
    sourceListing("alpha", ["cloud test"]),
    sourceListing("middle", ["Cloud Test"]),
  ]);
  const reordered = entryFor([
    sourceListing("middle", ["Cloud Test"]),
    sourceListing("alpha", ["cloud test"]),
    sourceListing("zeta", ["CLOUD TEST"]),
  ]);

  assert.deepEqual(repeated.listing.tags, [
    "CLOUD TEST",
    "Cloud Test",
    "cloud test",
  ]);
  assert.deepEqual(repeated.listing.tags, reordered.listing.tags);
  assert.equal(single.inferred.category.value, "other");
  assert.equal(repeated.inferred.category.value, "other");
  assert.equal(repeated.inferred.category.origin, "worked-out");
  assert.deepEqual(repeated.inferred, reordered.inferred);
});

test("repeating a non-category tag leaves insufficient evidence as other", () => {
  const single = entryFor([sourceListing("alpha", ["helper"])]);
  const repeated = entryFor([
    sourceListing("zeta", ["HELPER"]),
    sourceListing("alpha", ["helper"]),
  ]);

  assert.equal(single.inferred.category.value, "other");
  assert.equal(repeated.inferred.category.value, "other");
  assert.equal(repeated.inferred.category.origin, "worked-out");
  assert.equal(repeated.entry.sourceTags.length, 2);
});

test("a stated category and source tags keep stated and worked-out provenance", () => {
  const merged = mergeListings([
    sourceListing("zeta", ["PDF", "archive"], {
      categories: ["security"],
    }),
    sourceListing("alpha", ["pdf", "archive"], {
      categories: ["security"],
    }),
  ])[0];
  assert.ok(merged);
  const listing = mergedSkillToListing(merged);
  const entry = entryFromListing(listing, {
    mayBeSaved: true,
    private: false,
  });
  const inferred = inferFields(entry);

  assert.deepEqual(listing.categories, ["security"]);
  assert.deepEqual(entry.category, { value: "security", origin: "stated" });
  assert.deepEqual(inferred.category, { value: "security", origin: "stated" });
  assert.deepEqual(inferred.sourceTags, ["PDF", "archive", "pdf"]);
});
