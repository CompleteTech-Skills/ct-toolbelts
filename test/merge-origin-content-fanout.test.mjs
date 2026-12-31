import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SHARED_CONTENT = "a".repeat(64);
const UNRELATED_CONTENT = "b".repeat(64);

const REPO_FIRST = "github.com/example-first/skill-pack";
const PATH_FIRST = "skills/first-template";
const REPO_SECOND = "github.com/example-second/skill-pack";
const PATH_SECOND = "skills/second-template";
const REPO_UNRELATED = "github.com/example-unrelated/skill-pack";
const PATH_UNRELATED = "skills/unrelated-template";

function makeListing(source, name, listingUrl, contentHash, extra = {}) {
  return {
    source,
    name,
    listingUrl,
    contentHash,
    scores: [],
    ...extra,
  };
}

function makeSources(listings) {
  const bySource = new Map();
  for (const item of listings) {
    const bucket = bySource.get(item.source) ?? [];
    bucket.push(item);
    bySource.set(item.source, bucket);
  }
  return [...bySource.entries()].map(([source, results]) => ({
    source,
    results,
    more: false,
  }));
}

function evaluateSnapshot(listings) {
  const merged = mergeListings(listings);
  const combined = combineSearchResults({
    found: makeSources(listings),
    skipped: [],
  });
  assert.deepEqual(combined.results, merged);
  assert.deepEqual(combined.moreSources, []);
  assert.deepEqual(combined.skipped, []);

  // Every input listing must appear exactly once across all output groups.
  const seenUrls = [];
  for (const group of merged) {
    for (const item of group.listings) seenUrls.push(item.listingUrl);
  }
  assert.equal(seenUrls.length, listings.length);
  assert.equal(new Set(seenUrls).size, listings.length);
  assert.deepEqual(
    [...seenUrls].sort(),
    listings.map((item) => item.listingUrl).sort(),
  );

  // Every group must carry a unique id and exact sorted source set.
  assert.equal(
    new Set(merged.map((group) => group.id)).size,
    merged.length,
    "group ids must be unique",
  );
  for (const group of merged) {
    const expectedSources = [
      ...new Set(group.listings.map((item) => item.source)),
    ].sort();
    assert.deepEqual(group.foundOn, expectedSources);
  }

  return { merged, combined };
}

function findGroup(results, listingUrl) {
  const matches = results.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(matches.length, 1, `expected one group for ${listingUrl}`);
  return matches[0];
}

function buildScenario(disputedTitle, unrelatedTitle) {
  const firstRepoListing = makeListing(
    "site-first",
    disputedTitle,
    "https://site-first.example/skills/template-alpha",
    SHARED_CONTENT,
    { repo: REPO_FIRST, path: PATH_FIRST },
  );
  const secondRepoListing = makeListing(
    "site-second",
    disputedTitle,
    "https://site-second.example/skills/template-alpha",
    SHARED_CONTENT,
    { repo: REPO_SECOND, path: PATH_SECOND },
  );
  const hiddenListing = makeListing(
    "site-hidden",
    disputedTitle,
    "https://site-hidden.example/catalog/template-alpha",
    SHARED_CONTENT,
  );
  const unrelatedRepoListing = makeListing(
    "site-unrelated",
    unrelatedTitle,
    "https://site-unrelated.example/skills/template-beta",
    UNRELATED_CONTENT,
    { repo: REPO_UNRELATED, path: PATH_UNRELATED },
  );
  const unrelatedHiddenListing = makeListing(
    "site-unrelated-mirror",
    unrelatedTitle,
    "https://site-unrelated-mirror.example/catalog/template-beta",
    UNRELATED_CONTENT,
  );

  return {
    firstRepoListing,
    secondRepoListing,
    hiddenListing,
    unrelatedRepoListing,
    unrelatedHiddenListing,
    snapshots: [
      {
        label: "unique origin in first repository",
        listings: [
          firstRepoListing,
          hiddenListing,
          unrelatedRepoListing,
          unrelatedHiddenListing,
        ],
      },
      {
        label: "ambiguous across two repositories",
        listings: [
          firstRepoListing,
          secondRepoListing,
          hiddenListing,
          unrelatedRepoListing,
          unrelatedHiddenListing,
        ],
      },
      {
        label: "removed from first repository, unique in second",
        listings: [
          secondRepoListing,
          hiddenListing,
          unrelatedRepoListing,
          unrelatedHiddenListing,
        ],
      },
    ],
  };
}

function assertFanoutProgression(scenario) {
  const {
    firstRepoListing,
    secondRepoListing,
    hiddenListing,
    unrelatedRepoListing,
    unrelatedHiddenListing,
    snapshots,
  } = scenario;

  // Snapshot 1: hidden listing follows the sole repository origin.
  const first = evaluateSnapshot(snapshots[0].listings);
  assert.equal(first.merged.length, 2);

  const firstDisputed = findGroup(first.merged, hiddenListing.listingUrl);
  assert.deepEqual(firstDisputed.origin, {
    repo: REPO_FIRST,
    path: PATH_FIRST,
  });
  assert.deepEqual(firstDisputed.foundOn, ["site-first", "site-hidden"]);
  assert.deepEqual(
    firstDisputed.listings.map((item) => item.listingUrl),
    [firstRepoListing.listingUrl, hiddenListing.listingUrl],
  );

  const firstUnrelated = findGroup(
    first.merged,
    unrelatedRepoListing.listingUrl,
  );
  assert.deepEqual(firstUnrelated.origin, {
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
  });
  assert.deepEqual(firstUnrelated.foundOn, [
    "site-unrelated",
    "site-unrelated-mirror",
  ]);
  assert.deepEqual(
    firstUnrelated.listings.map((item) => item.listingUrl),
    [unrelatedRepoListing.listingUrl, unrelatedHiddenListing.listingUrl],
  );

  // Snapshot 2: second repository appears; repositories stay separate and hidden listing clears origin.
  const second = evaluateSnapshot(snapshots[1].listings);
  assert.equal(second.merged.length, 4);

  const secondFirstRepo = findGroup(second.merged, firstRepoListing.listingUrl);
  assert.deepEqual(secondFirstRepo.origin, {
    repo: REPO_FIRST,
    path: PATH_FIRST,
  });
  assert.deepEqual(secondFirstRepo.foundOn, ["site-first"]);

  const secondOtherRepo = findGroup(
    second.merged,
    secondRepoListing.listingUrl,
  );
  assert.deepEqual(secondOtherRepo.origin, {
    repo: REPO_SECOND,
    path: PATH_SECOND,
  });
  assert.deepEqual(secondOtherRepo.foundOn, ["site-second"]);

  const secondHidden = findGroup(second.merged, hiddenListing.listingUrl);
  assert.equal(secondHidden.origin, null);
  assert.deepEqual(secondHidden.foundOn, ["site-hidden"]);

  assert.equal(
    new Set([secondFirstRepo.id, secondOtherRepo.id, secondHidden.id]).size,
    3,
    "ambiguous content must not collapse distinct repositories or attribute the hidden listing",
  );

  const secondUnrelated = findGroup(
    second.merged,
    unrelatedRepoListing.listingUrl,
  );
  assert.deepEqual(secondUnrelated, firstUnrelated);

  // Snapshot 3: first repository disappears; hidden listing now attributes unambiguously to second repository.
  const third = evaluateSnapshot(snapshots[2].listings);
  assert.equal(third.merged.length, 2);
  assert.equal(
    third.merged.some((group) =>
      group.listings.some(
        (item) => item.listingUrl === firstRepoListing.listingUrl,
      ),
    ),
    false,
  );

  const thirdDisputed = findGroup(third.merged, hiddenListing.listingUrl);
  assert.deepEqual(thirdDisputed.origin, {
    repo: REPO_SECOND,
    path: PATH_SECOND,
  });
  assert.deepEqual(thirdDisputed.foundOn, ["site-hidden", "site-second"]);
  assert.deepEqual(
    thirdDisputed.listings.map((item) => item.listingUrl),
    [hiddenListing.listingUrl, secondRepoListing.listingUrl],
  );

  const thirdUnrelated = findGroup(
    third.merged,
    unrelatedRepoListing.listingUrl,
  );
  assert.deepEqual(thirdUnrelated, firstUnrelated);

  return [first, second, third];
}

test("resolves content fanout across snapshots without affecting an unrelated template", () => {
  const scenario = buildScenario("template-alpha", "template-beta");
  const forward = assertFanoutProgression(scenario);

  // Repeat with reversed arrival order for every snapshot.
  for (let index = 0; index < scenario.snapshots.length; index += 1) {
    const reversedListings = [...scenario.snapshots[index].listings].reverse();
    const reversed = evaluateSnapshot(reversedListings);
    assert.deepEqual(reversed.merged, forward[index].merged);
    assert.deepEqual(reversed.combined, forward[index].combined);
  }
});

test("keeps the same fanout resolution when all skill titles are identical", () => {
  const scenario = buildScenario("shared-template", "shared-template");
  const forward = assertFanoutProgression(scenario);

  // Reversed arrival order with identical titles must produce identical groups, origins, and source sets.
  for (let index = 0; index < scenario.snapshots.length; index += 1) {
    const reversedListings = [...scenario.snapshots[index].listings].reverse();
    const reversed = evaluateSnapshot(reversedListings);
    assert.deepEqual(reversed.merged, forward[index].merged);
    assert.deepEqual(reversed.combined, forward[index].combined);
  }
});
