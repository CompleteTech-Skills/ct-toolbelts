import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/skills";
const REF_URL = "https://ref-site.example/guide";
const SHALLOW_URL = "https://ref-site.example/shallow-guide";
const DEEP_URL = "https://folder-site.example/guide";

function listing(source, listingUrl, overrides = {}) {
  return { source, name: "guide", listingUrl, ...overrides };
}

function page(source, results) {
  return { source, results, more: false };
}

function batch(...found) {
  return { found, skipped: [] };
}

function assertMatchesFreshMerge(snapshot, rows) {
  assert.deepEqual(snapshot.results, mergeListings(rows));
}

function groupAt(snapshot, url) {
  const matches = snapshot.results.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `one group should contain ${url}`);
  return matches[0];
}

test("refreshes ambiguous ref path attribution when competing folder depth changes", () => {
  const tracker = new CrossPageListings();
  const refListing = listing("ref-site", REF_URL, {
    repo: REPO,
    refAndPath: "release/teams/skills/guide",
  });
  const shallowFolder = listing("ref-site", SHALLOW_URL, {
    repo: REPO,
    path: "skills/guide",
  });

  const initialRows = [refListing, shallowFolder];
  const initialSnapshot = tracker.add(batch(page("ref-site", initialRows)));
  assertMatchesFreshMerge(initialSnapshot, initialRows);
  const initiallyResolved = groupAt(initialSnapshot, REF_URL);
  assert.equal(initiallyResolved, groupAt(initialSnapshot, SHALLOW_URL));
  assert.deepEqual(initiallyResolved.foundOn, ["ref-site"]);

  const deepFolder = listing("folder-site", DEEP_URL, {
    repo: REPO,
    path: "teams/skills/guide",
  });
  const middleRows = [...initialRows, deepFolder];
  const middleSnapshot = tracker.add(batch(page("folder-site", [deepFolder])));
  assertMatchesFreshMerge(middleSnapshot, middleRows);
  const unresolvedRef = groupAt(middleSnapshot, REF_URL);
  assert.deepEqual(unresolvedRef.foundOn, ["ref-site"]);
  assert.notEqual(unresolvedRef, groupAt(middleSnapshot, SHALLOW_URL));
  assert.notEqual(unresolvedRef, groupAt(middleSnapshot, DEEP_URL));
  assert.deepEqual(groupAt(middleSnapshot, SHALLOW_URL).foundOn, ["ref-site"]);
  assert.deepEqual(groupAt(middleSnapshot, DEEP_URL).foundOn, ["folder-site"]);

  const finalRows = [deepFolder];
  const finalSnapshot = tracker.add(batch(page("ref-site", [])));
  assertMatchesFreshMerge(finalSnapshot, finalRows);
  const survivingOrigin = groupAt(finalSnapshot, DEEP_URL);
  assert.deepEqual(survivingOrigin.foundOn, ["folder-site"]);

  // Later refreshes must not mutate snapshots already handed to callers.
  assert.deepEqual(initialSnapshot.results, mergeListings(initialRows));
  assert.deepEqual(middleSnapshot.results, mergeListings(middleRows));
  assert.deepEqual(initiallyResolved.foundOn, ["ref-site"]);
  assert.deepEqual(unresolvedRef.foundOn, ["ref-site"]);
});
