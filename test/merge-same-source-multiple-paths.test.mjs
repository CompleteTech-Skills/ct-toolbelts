import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl,
  scores: [],
  ...overrides,
});

const page = (source, results, more = false) => ({ source, results, more });
const search = (found) => ({ found, skipped: [] });

test("multiple paths from one source preserve other source credits and sibling identity", () => {
  const repo = "github.com/example-lab/skill-set";
  const sharedPath = "skills/shared-skill";
  const siblingPath = "archive/shared-skill";
  const hash = "c".repeat(64);

  const alpha = page("alpha-catalog", [
    listing("alpha-catalog", "https://alpha.example/listing-one", {
      repo,
      path: sharedPath,
    }),
    listing("alpha-catalog", "https://alpha.example/listing-two", {
      repo,
      path: sharedPath,
    }),
    listing("alpha-catalog", "https://alpha.example/shared-content", {
      repo,
      path: sharedPath,
      contentHash: hash,
    }),
    listing("alpha-catalog", "https://alpha.example/sibling", {
      repo,
      path: siblingPath,
      contentHash: "d".repeat(64),
    }),
  ]);
  const betaSightings = [
    listing("beta-catalog", "https://beta.example/shared", {
      repo,
      path: sharedPath,
    }),
    listing("beta-catalog", "https://beta.example/shared", {
      repo,
      path: sharedPath,
    }),
  ];
  const betaFirstPage = page("beta-catalog", [betaSightings[0]], true);
  const betaSecondPage = page("beta-catalog", [betaSightings[1]]);
  const gamma = page("gamma-catalog", [
    listing("gamma-catalog", "https://gamma.example/shared", {
      contentHash: hash,
    }),
    listing("gamma-catalog", "https://gamma.example/sibling", {
      contentHash: "d".repeat(64),
    }),
  ]);

  const fromBatch = combineSearchResults(
    search([
      page("alpha-catalog", [...alpha.results]),
      page("beta-catalog", betaSightings),
      gamma,
    ]),
  );

  const acrossPages = (reverse) => {
    const query = new CrossPageListings();
    const pages = reverse
      ? [gamma, betaSecondPage, betaFirstPage, alpha]
      : [alpha, betaFirstPage, betaSecondPage, gamma];
    for (const sourcePage of pages) {
      query.add(search([sourcePage]));
    }
    // Repeating the final sightings must not add another source credit or
    // change the merged identity.
    query.add(search([alpha, betaSecondPage, gamma]));
    return query.snapshot();
  };

  const forward = acrossPages(false);
  const reverse = acrossPages(true);
  assert.deepEqual(forward, reverse);

  const shared = fromBatch.results.find(
    (result) => result.origin?.path === sharedPath,
  );
  assert.ok(shared);
  assert.deepEqual(shared.origin, { repo, path: sharedPath });
  assert.deepEqual(shared.foundOn, [
    "alpha-catalog",
    "beta-catalog",
    "gamma-catalog",
  ]);
  assert.deepEqual(
    shared.listings
      .filter((item) => item.source === "alpha-catalog")
      .map((item) => item.listingUrl),
    [
      "https://alpha.example/listing-one",
      "https://alpha.example/listing-two",
      "https://alpha.example/shared-content",
    ],
  );
  assert.equal(
    shared.listings.filter((item) => item.source === "beta-catalog").length,
    2,
  );
  assert.equal(
    shared.listings.filter((item) => item.source === "gamma-catalog").length,
    1,
  );

  const sibling = fromBatch.results.find(
    (result) => result.origin?.path === siblingPath,
  );
  assert.ok(sibling);
  assert.deepEqual(sibling.foundOn, ["alpha-catalog", "gamma-catalog"]);
  assert.equal(fromBatch.results.length, 2);

  const pageShared = forward.results.find(
    (result) => result.origin?.path === sharedPath,
  );
  assert.ok(pageShared);
  assert.deepEqual(pageShared.foundOn, shared.foundOn);
  assert.deepEqual(
    pageShared.listings
      .filter((item) => item.source === "alpha-catalog")
      .map((item) => item.listingUrl),
    shared.listings
      .filter((item) => item.source === "alpha-catalog")
      .map((item) => item.listingUrl),
  );
  assert.equal(
    forward.results.find((result) => result.origin?.path === siblingPath)
      ?.foundOn.length,
    2,
  );
});
