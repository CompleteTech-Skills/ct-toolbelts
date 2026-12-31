import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";

const NAME = "release-audit";
const CONTENT_HASH = "sha256:synthetic-release-audit-content";
const REPO = "github.com/example-org/toolkit";
const PATH = "skills/release-audit";
const OTHER_REPO = "github.com/other-org/toolkit";

const listing = (source, listingUrl, details = {}) => ({
  source,
  name: NAME,
  listingUrl,
  scores: [],
  ...details,
});

const original = listing("origin", "https://origin.example/release-audit", {
  repo: REPO,
  path: PATH,
  contentHash: CONTENT_HASH,
  description: "Original repository listing.",
  tags: ["release", "audit"],
});
const contentOne = listing("catalog-one", "https://one.example/release-audit", {
  contentHash: CONTENT_HASH,
  description: "First content-only listing.",
  tags: ["catalog-one"],
});
const contentTwo = listing("catalog-two", "https://two.example/release-audit", {
  contentHash: CONTENT_HASH,
  description: "Second content-only listing.",
  tags: ["catalog-two"],
});
const namesake = listing("namesake", "https://namesake.example/release-audit", {
  repo: "github.com/unrelated-org/release-audit",
  path: "tools/release-audit",
  contentHash: "sha256:synthetic-unrelated-content",
  description: "An unrelated skill with the same name.",
});
const secondOrigin = listing(
  "second-origin",
  "https://second-origin.example/release-audit",
  {
    repo: OTHER_REPO,
    path: PATH,
    contentHash: CONTENT_HASH,
    description: "A different repository with matching content.",
  },
);

function combinedSnapshot(listings) {
  const bySource = new Map();
  for (const item of listings) {
    const sourceListings = bySource.get(item.source) ?? [];
    sourceListings.push(item);
    bySource.set(item.source, sourceListings);
  }
  return combineSearchResults({
    found: [...bySource].map(([source, results]) => ({
      source,
      results,
      more: false,
    })),
    skipped: [],
  });
}

function groupContaining(snapshot, source) {
  const group = snapshot.results.find((result) =>
    result.listings.some((item) => item.source === source),
  );
  assert.ok(group, `expected a result containing ${source}`);
  return group;
}

test("content evidence loses and regains its repository attribution across complete snapshots", () => {
  const first = combinedSnapshot([original, contentOne, contentTwo, namesake]);
  const firstMatch = groupContaining(first, "origin");
  const firstNamesake = groupContaining(first, "namesake");

  assert.equal(first.results.length, 2);
  assert.deepEqual(firstMatch.origin, { repo: REPO, path: PATH });
  assert.deepEqual(firstMatch.foundOn, [
    "catalog-one",
    "catalog-two",
    "origin",
  ]);
  assert.deepEqual(firstMatch.listings, [contentOne, contentTwo, original]);
  assert.deepEqual(firstNamesake.origin, {
    repo: "github.com/unrelated-org/release-audit",
    path: "tools/release-audit",
  });
  assert.deepEqual(firstNamesake.foundOn, ["namesake"]);
  assert.notEqual(firstMatch.id, firstNamesake.id);

  const withoutOrigin = combinedSnapshot([contentOne, contentTwo, namesake]);
  const unresolved = groupContaining(withoutOrigin, "catalog-one");
  assert.equal(withoutOrigin.results.length, 2);
  assert.equal(unresolved.origin, null);
  assert.deepEqual(unresolved.foundOn, ["catalog-one", "catalog-two"]);
  assert.deepEqual(unresolved.listings, [contentOne, contentTwo]);
  assert.deepEqual(groupContaining(withoutOrigin, "namesake").foundOn, [
    "namesake",
  ]);

  const returned = combinedSnapshot([
    original,
    contentOne,
    contentTwo,
    namesake,
  ]);
  const returnedMatch = groupContaining(returned, "origin");
  assert.deepEqual(returnedMatch.origin, { repo: REPO, path: PATH });
  assert.deepEqual(returnedMatch.foundOn, [
    "catalog-one",
    "catalog-two",
    "origin",
  ]);
  assert.deepEqual(returnedMatch.listings, [contentOne, contentTwo, original]);
  assert.equal(returnedMatch.id, firstMatch.id);
});

test("content-only listings remain unattributed when two repositories match", () => {
  const ambiguous = combinedSnapshot([
    original,
    secondOrigin,
    contentOne,
    contentTwo,
    namesake,
  ]);

  const contentMatch = groupContaining(ambiguous, "catalog-one");
  const secondContentMatch = groupContaining(ambiguous, "catalog-two");
  const firstRepository = groupContaining(ambiguous, "origin");
  const otherRepository = groupContaining(ambiguous, "second-origin");
  const unrelatedNamesake = groupContaining(ambiguous, "namesake");

  assert.equal(ambiguous.results.length, 5);
  assert.equal(contentMatch.origin, null);
  assert.deepEqual(contentMatch.foundOn, ["catalog-one"]);
  assert.deepEqual(contentMatch.listings, [contentOne]);
  assert.equal(secondContentMatch.origin, null);
  assert.deepEqual(secondContentMatch.foundOn, ["catalog-two"]);
  assert.deepEqual(secondContentMatch.listings, [contentTwo]);
  assert.deepEqual(firstRepository.origin, { repo: REPO, path: PATH });
  assert.deepEqual(firstRepository.foundOn, ["origin"]);
  assert.deepEqual(firstRepository.listings, [original]);
  assert.deepEqual(otherRepository.origin, { repo: OTHER_REPO, path: PATH });
  assert.deepEqual(otherRepository.foundOn, ["second-origin"]);
  assert.deepEqual(otherRepository.listings, [secondOrigin]);
  assert.deepEqual(unrelatedNamesake.foundOn, ["namesake"]);
  assert.equal(new Set(ambiguous.results.map(({ id }) => id)).size, 5);
});
