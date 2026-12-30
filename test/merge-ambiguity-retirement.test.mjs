import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SHARED_NAME = "release-helper";
const SHARED_HASH = "a".repeat(64);
const UNRELATED_HASH = "c".repeat(64);
const REPLACEMENT_HASH = "d".repeat(64);

const REPO_A = "github.com/example-a/skills";
const PATH_A = "skills/release-helper";
const REPO_B = "github.com/example-b/skills";
const PATH_B = "skills/release-helper";
const REPO_UNRELATED = "github.com/example-other/release-helper";
const PATH_UNRELATED = "tools/release-helper";
const REPO_REPLACEMENT = "github.com/example-replacement/skills";
const PATH_REPLACEMENT = "skills/release-helper";

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: SHARED_NAME,
  listingUrl,
  scores: [],
  ...overrides,
});

const page = (source, results, more = false) => ({ source, results, more });
const batch = (found = [], skipped = []) => ({ found, skipped });

function findGroupByUrl(results, url) {
  const matches = results.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `expected exactly one group for ${url}`);
  return matches[0];
}

function assertSnapshotMatchesActive(snapshot, activePages, expectedMore = []) {
  const activeListings = activePages.flatMap((entry) => entry.results);
  assert.deepEqual(snapshot.results, mergeListings(activeListings));
  assert.deepEqual(snapshot.moreSources, expectedMore);
  assert.deepEqual(snapshot.skipped, []);
}

test("retires and restores content-match ambiguity as a repeated page changes", () => {
  const repoAListing = listing("origin-a", "https://origin-a.example/target", {
    repo: REPO_A,
    path: PATH_A,
    contentHash: SHARED_HASH,
  });
  const hiddenListing = listing("catalog", "https://catalog.example/target", {
    contentHash: SHARED_HASH,
  });
  const unrelatedSameName = listing(
    "other-site",
    "https://other-site.example/unrelated",
    {
      repo: REPO_UNRELATED,
      path: PATH_UNRELATED,
      contentHash: UNRELATED_HASH,
    },
  );
  const conflictingRepoB = listing(
    "origin-b",
    "https://origin-b.example/target",
    {
      repo: REPO_B,
      path: PATH_B,
      contentHash: SHARED_HASH,
    },
  );
  const replacementUnrelated = listing(
    "origin-b",
    "https://origin-b.example/replacement",
    {
      name: "changelog-lint",
      repo: REPO_REPLACEMENT,
      path: "skills/changelog-lint",
      contentHash: REPLACEMENT_HASH,
    },
  );
  const replacementSameName = listing(
    "origin-b",
    "https://origin-b.example/same-name-other",
    {
      repo: REPO_REPLACEMENT,
      path: PATH_REPLACEMENT,
      contentHash: REPLACEMENT_HASH,
    },
  );

  const query = new CrossPageListings();

  // 1. Start with one repository listing, a matching repo-free listing, and an unrelated same-name skill.
  const initialPages = [
    page("origin-a", [repoAListing], false),
    page("catalog", [hiddenListing], false),
    page("other-site", [unrelatedSameName], false),
  ];
  const initialSnapshot = query.add(batch(initialPages));
  assertSnapshotMatchesActive(initialSnapshot, initialPages);
  assert.equal(initialSnapshot.results.length, 2);

  const initialMerged = findGroupByUrl(
    initialSnapshot.results,
    repoAListing.listingUrl,
  );
  assert.deepEqual(initialMerged.origin, { repo: REPO_A, path: PATH_A });
  assert.deepEqual(initialMerged.foundOn, ["catalog", "origin-a"]);
  assert.deepEqual(
    initialMerged.listings.map((item) => item.listingUrl),
    [hiddenListing.listingUrl, repoAListing.listingUrl],
  );

  const initialUnrelated = findGroupByUrl(
    initialSnapshot.results,
    unrelatedSameName.listingUrl,
  );
  assert.deepEqual(initialUnrelated.origin, {
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
  });
  assert.deepEqual(initialUnrelated.foundOn, ["other-site"]);
  assert.notEqual(initialMerged.id, initialUnrelated.id);

  // 2. Add a different repository with the same content on another page.
  const ambiguousPages = [
    ...initialPages,
    page("origin-b", [conflictingRepoB], true),
  ];
  const ambiguousSnapshot = query.add(
    batch([page("origin-b", [conflictingRepoB], true)]),
  );
  assertSnapshotMatchesActive(ambiguousSnapshot, ambiguousPages, ["origin-b"]);
  assert.equal(ambiguousSnapshot.results.length, 4);

  const ambiguousHidden = findGroupByUrl(
    ambiguousSnapshot.results,
    hiddenListing.listingUrl,
  );
  assert.equal(ambiguousHidden.origin, null);
  assert.deepEqual(ambiguousHidden.foundOn, ["catalog"]);
  assert.deepEqual(
    ambiguousHidden.listings.map((item) => item.listingUrl),
    [hiddenListing.listingUrl],
  );

  const ambiguousA = findGroupByUrl(
    ambiguousSnapshot.results,
    repoAListing.listingUrl,
  );
  assert.deepEqual(ambiguousA.origin, { repo: REPO_A, path: PATH_A });
  assert.deepEqual(ambiguousA.foundOn, ["origin-a"]);

  const ambiguousB = findGroupByUrl(
    ambiguousSnapshot.results,
    conflictingRepoB.listingUrl,
  );
  assert.deepEqual(ambiguousB.origin, { repo: REPO_B, path: PATH_B });
  assert.deepEqual(ambiguousB.foundOn, ["origin-b"]);

  const ambiguousUnrelated = findGroupByUrl(
    ambiguousSnapshot.results,
    unrelatedSameName.listingUrl,
  );
  assert.deepEqual(ambiguousUnrelated.origin, {
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
  });
  assert.deepEqual(ambiguousUnrelated.foundOn, ["other-site"]);
  assert.equal(
    new Set([
      ambiguousHidden.id,
      ambiguousA.id,
      ambiguousB.id,
      ambiguousUnrelated.id,
    ]).size,
    4,
  );

  // 3. Replace origin-b's page with unrelated results (including another unrelated same-name skill).
  const retiredPages = [
    ...initialPages,
    page("origin-b", [replacementUnrelated, replacementSameName], false),
  ];
  const retiredSnapshot = query.add(
    batch([
      page("origin-b", [replacementUnrelated, replacementSameName], false),
    ]),
  );
  assertSnapshotMatchesActive(retiredSnapshot, retiredPages);
  assert.equal(retiredSnapshot.results.length, 4);

  assert.equal(
    retiredSnapshot.results.some((group) =>
      group.listings.some(
        (item) => item.listingUrl === conflictingRepoB.listingUrl,
      ),
    ),
    false,
  );

  const retiredMerged = findGroupByUrl(
    retiredSnapshot.results,
    repoAListing.listingUrl,
  );
  assert.deepEqual(retiredMerged.origin, { repo: REPO_A, path: PATH_A });
  assert.deepEqual(retiredMerged.foundOn, ["catalog", "origin-a"]);
  assert.deepEqual(
    retiredMerged.listings.map((item) => item.listingUrl),
    [hiddenListing.listingUrl, repoAListing.listingUrl],
  );
  assert.deepEqual(retiredMerged, initialMerged);

  const retiredReplacementOther = findGroupByUrl(
    retiredSnapshot.results,
    replacementUnrelated.listingUrl,
  );
  assert.deepEqual(retiredReplacementOther.origin, {
    repo: REPO_REPLACEMENT,
    path: "skills/changelog-lint",
  });
  assert.deepEqual(retiredReplacementOther.foundOn, ["origin-b"]);

  const retiredReplacementSameName = findGroupByUrl(
    retiredSnapshot.results,
    replacementSameName.listingUrl,
  );
  assert.deepEqual(retiredReplacementSameName.origin, {
    repo: REPO_REPLACEMENT,
    path: PATH_REPLACEMENT,
  });
  assert.deepEqual(retiredReplacementSameName.foundOn, ["origin-b"]);

  const retiredUnrelated = findGroupByUrl(
    retiredSnapshot.results,
    unrelatedSameName.listingUrl,
  );
  assert.deepEqual(retiredUnrelated.origin, {
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
  });
  assert.deepEqual(retiredUnrelated.foundOn, ["other-site"]);
  assert.equal(
    new Set([
      retiredMerged.id,
      retiredReplacementOther.id,
      retiredReplacementSameName.id,
      retiredUnrelated.id,
    ]).size,
    4,
  );

  // 4. Restore origin-b's conflicting page and verify ambiguity returns identically.
  const restoredSnapshot = query.add(
    batch([page("origin-b", [conflictingRepoB], true)]),
  );
  assertSnapshotMatchesActive(restoredSnapshot, ambiguousPages, ["origin-b"]);
  assert.deepEqual(restoredSnapshot, ambiguousSnapshot);
  assert.equal(
    restoredSnapshot.results.some((group) =>
      group.listings.some(
        (item) =>
          item.listingUrl === replacementUnrelated.listingUrl ||
          item.listingUrl === replacementSameName.listingUrl,
      ),
    ),
    false,
  );
});

test("retires ambiguity when the conflicting page is replaced with empty results and restores it", () => {
  const repoAListing = listing("origin-a", "https://origin-a.example/skill", {
    repo: REPO_A,
    path: PATH_A,
    contentHash: SHARED_HASH,
  });
  const hiddenListing = listing("catalog", "https://catalog.example/skill", {
    contentHash: SHARED_HASH,
  });
  const hiddenSameNameDifferent = listing(
    "catalog",
    "https://catalog.example/same-name-different",
    {
      contentHash: UNRELATED_HASH,
    },
  );
  const conflictingRepoB = listing(
    "origin-b",
    "https://origin-b.example/skill",
    {
      repo: REPO_B,
      path: PATH_B,
      contentHash: SHARED_HASH,
    },
  );

  const query = new CrossPageListings();

  const initialPages = [
    page("origin-a", [repoAListing]),
    page("catalog", [hiddenListing, hiddenSameNameDifferent]),
  ];
  const initial = query.add(batch(initialPages));
  assertSnapshotMatchesActive(initial, initialPages);
  assert.equal(initial.results.length, 2);

  const ambiguousPages = [
    ...initialPages,
    page("origin-b", [conflictingRepoB]),
  ];
  const ambiguous = query.add(batch([page("origin-b", [conflictingRepoB])]));
  assertSnapshotMatchesActive(ambiguous, ambiguousPages);
  assert.equal(ambiguous.results.length, 4);

  const retiredPages = [...initialPages, page("origin-b", [])];
  const retired = query.add(batch([page("origin-b", [])]));
  assertSnapshotMatchesActive(retired, retiredPages);
  assert.deepEqual(retired, initial);

  const hiddenSameNameGroup = findGroupByUrl(
    retired.results,
    hiddenSameNameDifferent.listingUrl,
  );
  assert.equal(hiddenSameNameGroup.origin, null);
  assert.deepEqual(hiddenSameNameGroup.foundOn, ["catalog"]);

  const restored = query.add(batch([page("origin-b", [conflictingRepoB])]));
  assertSnapshotMatchesActive(restored, ambiguousPages);
  assert.deepEqual(restored, ambiguous);
});

test("keeps cross-page snapshots pure and independent of input mutation during transitions", () => {
  const repoAListing = listing("origin-a", "https://origin-a.example/s", {
    repo: REPO_A,
    path: PATH_A,
    contentHash: SHARED_HASH,
  });
  const hiddenListing = listing("catalog", "https://catalog.example/s", {
    contentHash: SHARED_HASH,
  });
  const repoBListing = listing("origin-b", "https://origin-b.example/s", {
    repo: REPO_B,
    path: PATH_B,
    contentHash: SHARED_HASH,
  });
  const unrelatedListing = listing("origin-b", "https://origin-b.example/u", {
    repo: REPO_UNRELATED,
    path: PATH_UNRELATED,
    contentHash: UNRELATED_HASH,
  });

  const query = new CrossPageListings();
  const basePages = [
    page("origin-a", [repoAListing]),
    page("catalog", [hiddenListing]),
  ];
  const before = structuredClone([repoAListing, hiddenListing, repoBListing]);

  query.add(batch(basePages));
  const ambiguous = query.add(batch([page("origin-b", [repoBListing])]));
  repoBListing.contentHash = "f".repeat(64);
  assert.deepEqual(query.snapshot(), ambiguous);

  const retired = query.add(batch([page("origin-b", [unrelatedListing])]));
  assertSnapshotMatchesActive(retired, [
    ...basePages,
    page("origin-b", [unrelatedListing]),
  ]);

  const restoredInput = structuredClone(before[2]);
  const restored = query.add(batch([page("origin-b", [restoredInput])]));
  assert.deepEqual(restored, ambiguous);
  assertSnapshotMatchesActive(restored, [
    ...basePages,
    page("origin-b", [restoredInput]),
  ]);
  assert.deepEqual(repoAListing, before[0]);
  assert.deepEqual(hiddenListing, before[1]);
});
