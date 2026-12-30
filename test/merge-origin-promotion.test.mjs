import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const repo = "github.com/example-org/skill-catalog";
const sharedHash = "shared-content-hash";

function listing(source, listingUrl, contentHash, extra = {}) {
  return {
    source,
    name: "release-helper",
    listingUrl,
    contentHash,
    ...extra,
  };
}

function findListingGroup(results, listingUrl) {
  const group = results.find((item) =>
    item.listings.some((entry) => entry.listingUrl === listingUrl),
  );
  assert.ok(group, `expected a group containing ${listingUrl}`);
  return group;
}

test("promotes an unresolved content match when a later source supplies origin evidence", () => {
  const firstListing = listing(
    "catalog-a",
    "https://catalog-a.example/releases/release-helper",
    sharedHash,
    { summary: "First catalog description" },
  );
  const resolvingListing = listing(
    "catalog-b",
    "https://catalog-b.example/skills/release-helper",
    sharedHash,
    {
      repo,
      path: "skills/release-helper",
      summary: "Repository-backed catalog description",
    },
  );
  const sameNameDifferentSkill = listing(
    "catalog-b",
    "https://catalog-b.example/skills/other-release-helper",
    "different-content-hash",
    {
      repo,
      path: "skills/other-release-helper",
      summary: "A separate skill with the same display name",
    },
  );

  const tracker = new CrossPageListings();
  const earlierSnapshot = tracker.add({
    found: [
      {
        source: "catalog-a",
        results: [firstListing],
        more: false,
      },
    ],
    skipped: [],
  });
  assert.equal(earlierSnapshot.results.length, 1);
  const earlierGroup = earlierSnapshot.results[0];
  assert.deepEqual(resolveMergedSkillOrigin(earlierGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog-a"],
  });

  const laterBatch = {
    found: [
      {
        source: "catalog-b",
        results: [resolvingListing, sameNameDifferentSkill],
        more: false,
      },
    ],
    skipped: [],
  };
  const finalSnapshot = tracker.add(laterBatch);
  const oneShot = combineSearchResults({
    found: [
      {
        source: "catalog-a",
        results: [firstListing],
        more: false,
      },
      ...laterBatch.found,
    ],
    skipped: [],
  });

  assert.deepEqual(finalSnapshot, oneShot);
  assert.equal(finalSnapshot.results.length, 2);

  const promoted = findListingGroup(
    finalSnapshot.results,
    firstListing.listingUrl,
  );
  assert.deepEqual(promoted.foundOn, ["catalog-a", "catalog-b"]);
  assert.deepEqual(resolveMergedSkillOrigin(promoted), {
    status: "resolved",
    repo,
    path: "skills/release-helper",
    foundOn: ["catalog-a", "catalog-b"],
  });
  assert.deepEqual(promoted.listings, [firstListing, resolvingListing]);

  const separate = findListingGroup(
    finalSnapshot.results,
    sameNameDifferentSkill.listingUrl,
  );
  assert.notEqual(separate.id, promoted.id);
  assert.deepEqual(separate.foundOn, ["catalog-b"]);
  assert.deepEqual(separate.listings, [sameNameDifferentSkill]);
  assert.deepEqual(resolveMergedSkillOrigin(separate), {
    status: "resolved",
    repo,
    path: "skills/other-release-helper",
    foundOn: ["catalog-b"],
  });

  assert.deepEqual(earlierSnapshot.results[0], earlierGroup);
  assert.deepEqual(earlierGroup.listings, [firstListing]);
  assert.equal(earlierGroup.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(earlierGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog-a"],
  });
});
