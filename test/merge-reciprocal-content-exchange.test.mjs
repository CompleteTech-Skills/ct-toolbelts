import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const repo = "github.com/example-org/synthetic-skills";
const pathA = "skills/amber";
const pathB = "skills/violet";
const contentA = "opaque-content-7Qm2";
const contentB = "opaque-content-9Lp4";
const contentShared = "opaque-content-3Xr8";

const establishedA = {
  source: "site-established",
  name: "Amber Tool",
  listingUrl: "https://established.example/amber-tool",
  repo,
  path: pathA,
};
const establishedB = {
  source: "site-established",
  name: "Violet Tool",
  listingUrl: "https://established.example/violet-tool",
  repo,
  path: pathB,
};
const contentListing = {
  source: "site-content",
  name: "Unlocated Tool",
  listingUrl: "https://content.example/unlocated-tool",
};
const pathReportA = {
  source: "site-path-report",
  name: "Amber Mirror",
  listingUrl: "https://paths.example/amber-mirror",
  repo,
  path: pathA,
};
const pathReportB = {
  source: "site-path-report",
  name: "Violet Mirror",
  listingUrl: "https://paths.example/violet-mirror",
  repo,
  path: pathB,
};

const identity = (listing) => `${listing.source}:${listing.listingUrl}`;
const expectedGroup = (originPath, listings) => ({
  origin: { repo, path: originPath },
  foundOn: [...new Set(listings.map((listing) => listing.source))].sort(),
  listings: listings.map(identity).sort(),
});
const expectedAnonymous = (listing) => ({
  origin: null,
  foundOn: [listing.source],
  listings: [identity(listing)],
});

function summarize(groups) {
  return groups
    .map(({ origin, foundOn, listings }) => ({
      origin,
      foundOn,
      listings: listings.map(identity).sort(),
    }))
    .sort((left, right) =>
      JSON.stringify(left.origin).localeCompare(JSON.stringify(right.origin)),
    );
}

function shuffled(items) {
  return [items[2], items[4], items[0], items[3], items[1]];
}

function assertSnapshot(label, listings, expected) {
  const baseline = mergeListings(listings);
  assert.deepEqual(summarize(baseline), expected, `${label}: expected groups`);
  assert.deepEqual(
    mergeListings(shuffled(listings)),
    baseline,
    `${label}: shuffled input should preserve the full result`,
  );
  assert.deepEqual(
    summarize(mergeListings(shuffled(listings))),
    expected,
    `${label}: shuffled input should preserve expected membership`,
  );
  return baseline;
}

test("reciprocal content exchange follows current evidence without losing path identity", () => {
  const makeSnapshot = (aHash, bHash, anonymousHash) => [
    { ...establishedA, contentHash: aHash },
    { ...establishedB, contentHash: bHash },
    { ...contentListing, contentHash: anonymousHash },
    { ...pathReportA, contentHash: aHash },
    { ...pathReportB, contentHash: bHash },
  ];

  const first = makeSnapshot(contentA, contentB, contentA);
  const firstExpected = [
    expectedGroup(pathA, [first[0], first[3], first[2]]),
    expectedGroup(pathB, [first[1], first[4]]),
  ];
  const initialResult = assertSnapshot(
    "initial contents",
    first,
    firstExpected,
  );

  const identical = makeSnapshot(contentShared, contentShared, contentShared);
  const identicalExpected = [
    expectedGroup(pathA, [identical[0], identical[3]]),
    expectedGroup(pathB, [identical[1], identical[4]]),
    expectedAnonymous(identical[2]),
  ];
  assertSnapshot(
    "identical contents are ambiguous",
    identical,
    identicalExpected,
  );

  const exchanged = makeSnapshot(contentB, contentA, contentA);
  const exchangedExpected = [
    expectedGroup(pathA, [exchanged[0], exchanged[3]]),
    expectedGroup(pathB, [exchanged[1], exchanged[4], exchanged[2]]),
  ];
  assertSnapshot("reciprocal exchange", exchanged, exchangedExpected);

  const restored = makeSnapshot(contentA, contentB, contentA);
  const restoredResult = assertSnapshot(
    "restored initial contents",
    restored,
    firstExpected,
  );
  assert.deepEqual(restoredResult, initialResult);
});
