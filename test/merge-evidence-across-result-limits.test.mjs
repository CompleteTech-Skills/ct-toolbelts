import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";

const sharedHash = "shared-anonymous-skill-content";
const repoA = "github.com/example-org/skills-a";
const repoB = "github.com/example-org/skills-b";

function listing(source, name, slug, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${slug}`,
    scores: [],
    ...overrides,
  };
}

function page(source, results) {
  return {
    source,
    results,
    more: results.length < fixtureSources[source].length,
  };
}

function groupsAtLimit(limit) {
  return Object.entries(fixtureSources).map(([source, results]) =>
    page(source, results.slice(0, limit)),
  );
}

function findGroup(results, listingUrl) {
  const matches = results.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(matches.length, 1, `expected one group for ${listingUrl}`);
  return matches[0];
}

const fixtureSources = {
  skillsmp: [
    listing("skillsmp", "release-helper", "anonymous-shared", {
      contentHash: sharedHash,
    }),
    listing("skillsmp", "release-helper", "anonymous-shared-copy", {
      contentHash: sharedHash,
    }),
  ],
  "agentskill-sh": [
    listing("agentskill-sh", "release-helper", "folder-a", {
      repo: repoA,
      path: "skills/release-helper",
      contentHash: sharedHash,
    }),
    listing("agentskill-sh", "release-helper", "folder-a-extra", {
      repo: repoA,
      path: "skills/release-helper",
      contentHash: sharedHash,
    }),
  ],
  "skills-directory": [
    listing("skills-directory", "release-helper", "folder-b", {
      repo: repoB,
      path: "tools/release-helper",
      contentHash: "different-skill-content",
    }),
    listing("skills-directory", "release-helper", "conflicting-origin", {
      repo: repoB,
      path: "skills/release-helper",
      contentHash: sharedHash,
    }),
  ],
  "skills-sh": [
    listing("skills-sh", "release-helper", "anonymous-shared", {
      contentHash: sharedHash,
    }),
    listing("skills-sh", "unrelated", "unrelated", {
      repo: "github.com/elsewhere/skills",
      path: "skills/unrelated",
    }),
  ],
};

test("widening and narrowing result limits remerges only available evidence", () => {
  const tracker = new CrossPageListings();
  const snapshots = new Map();

  for (const limit of [1, 2]) {
    const found = groupsAtLimit(limit);
    const snapshot = tracker.add({ found, skipped: [] });
    const untruncatedEvidence = combineSearchResults({ found, skipped: [] });
    assert.deepEqual(snapshot, untruncatedEvidence, `limit ${limit}`);

    const allListings = snapshot.results.flatMap((group) => group.listings);
    assert.equal(
      allListings.length,
      new Set(allListings.map((item) => item.listingUrl)).size,
    );
    for (const group of snapshot.results) {
      assert.equal(group.foundOn.length, new Set(group.foundOn).size);
      assert.deepEqual(
        group.foundOn,
        [...new Set(group.listings.map((item) => item.source))].sort(),
      );
    }
    snapshots.set(limit, structuredClone(snapshot));
  }

  const initial = snapshots.get(1);
  const widened = snapshots.get(2);
  const anonymousUrl = fixtureSources.skillsmp[0].listingUrl;
  const initialAnonymous = findGroup(initial.results, anonymousUrl);
  assert.deepEqual(initialAnonymous.origin, {
    repo: repoA,
    path: "skills/release-helper",
  });
  assert.deepEqual(initialAnonymous.foundOn, [
    "agentskill-sh",
    "skills-sh",
    "skillsmp",
  ]);

  const sameNameOtherFolder = findGroup(
    initial.results,
    fixtureSources["skills-directory"][0].listingUrl,
  );
  assert.deepEqual(sameNameOtherFolder.origin, {
    repo: repoB,
    path: "tools/release-helper",
  });
  assert.notEqual(initialAnonymous.id, sameNameOtherFolder.id);

  const ambiguousAnonymous = findGroup(widened.results, anonymousUrl);
  assert.equal(ambiguousAnonymous.origin, null);
  assert.deepEqual(ambiguousAnonymous.foundOn, ["skillsmp"]);
  assert.equal(
    widened.results.some(
      (group) =>
        group.origin?.repo === repoB &&
        group.listings.some((item) => item.listingUrl === anonymousUrl),
    ),
    false,
  );

  const narrowed = tracker.add({ found: groupsAtLimit(1), skipped: [] });
  assert.deepEqual(narrowed, initial);
  assert.deepEqual(findGroup(narrowed.results, anonymousUrl), initialAnonymous);
  assert.deepEqual(
    findGroup(widened.results, anonymousUrl),
    ambiguousAnonymous,
  );
  assert.deepEqual(initial, snapshots.get(1));
});
