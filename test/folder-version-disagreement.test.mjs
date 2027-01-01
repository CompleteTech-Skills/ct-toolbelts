import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareSourcePathsAcrossSnapshots } from "../packages/core/src/merge-source-path-disagreement.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const repo = "github.com/example/monorepo";
const firstPath = "skills/shared/first";
const secondPath = "skills/shared/second";
const sharedVersion = "2026.12";
const conflictingVersion = "2027.01";

function listing(source, path, sourceVersion) {
  return {
    source,
    name: "shared-skill",
    listingUrl: `https://${source}.example/${path}`,
    repo,
    path,
    sourceVersion,
  };
}

const firstSnapshot = [
  listing("alpha", firstPath, sharedVersion),
  listing("alpha", secondPath, sharedVersion),
  listing("beta", secondPath, conflictingVersion),
];

const refreshedSnapshot = [
  listing("alpha", secondPath, conflictingVersion),
  listing("beta", firstPath, sharedVersion),
  listing("beta", secondPath, sharedVersion),
];

function evidence(listings) {
  const merged = mergeListings(listings);
  const byPath = new Map(
    merged.map((group) => {
      assert.equal(group.name, "shared-skill");
      assert.deepEqual(group.origin, { repo, path: group.listings[0].path });
      return [
        group.origin.path,
        {
          sources: group.foundOn,
          versions: describeMergedListingVersions(group).versions,
        },
      ];
    }),
  );
  return { merged, byPath };
}

function versions(sharedSources, conflictingSources) {
  return [
    {
      sourceVersion: sharedVersion,
      sources: sharedSources,
      siteCount: sharedSources.length,
      listingCount: sharedSources.length,
    },
    {
      sourceVersion: conflictingVersion,
      sources: conflictingSources,
      siteCount: conflictingSources.length,
      listingCount: conflictingSources.length,
    },
  ];
}

test("keeps same-named folder versions with their explicit paths across source changes", () => {
  assert.equal(firstSnapshot.length, refreshedSnapshot.length);

  const first = evidence(firstSnapshot);
  const refreshed = evidence(refreshedSnapshot);

  assert.equal(first.merged.length, 2);
  assert.equal(refreshed.merged.length, 2);
  assert.deepEqual(first.byPath.get(firstPath), {
    sources: ["alpha"],
    versions: [
      {
        sourceVersion: sharedVersion,
        sources: ["alpha"],
        siteCount: 1,
        listingCount: 1,
      },
    ],
  });
  assert.deepEqual(first.byPath.get(secondPath), {
    sources: ["alpha", "beta"],
    versions: versions(["alpha"], ["beta"]),
  });

  assert.deepEqual(refreshed.byPath.get(firstPath), {
    sources: ["beta"],
    versions: [
      {
        sourceVersion: sharedVersion,
        sources: ["beta"],
        siteCount: 1,
        listingCount: 1,
      },
    ],
  });
  assert.deepEqual(refreshed.byPath.get(secondPath), {
    sources: ["alpha", "beta"],
    versions: versions(["beta"], ["alpha"]),
  });

  const [comparison] = compareSourcePathsAcrossSnapshots(
    first.merged,
    refreshed.merged,
  ).comparisons;
  assert.equal(comparison.repo, repo);
  assert.equal(comparison.name, "shared-skill");
  assert.deepEqual(comparison.previous.paths, [
    { path: firstPath, sources: ["alpha"] },
    { path: secondPath, sources: ["alpha", "beta"] },
  ]);
  assert.deepEqual(comparison.refreshed.paths, [
    { path: firstPath, sources: ["beta"] },
    { path: secondPath, sources: ["alpha", "beta"] },
  ]);
  assert.deepEqual(comparison.previous.sourcesWithoutPath, []);
  assert.deepEqual(comparison.refreshed.sourcesWithoutPath, []);
  assert.deepEqual(comparison.previous.sourcesWithMultipleFolders, ["alpha"]);
  assert.deepEqual(comparison.refreshed.sourcesWithMultipleFolders, ["beta"]);
  assert.equal(comparison.previous.disagrees, true);
  assert.equal(comparison.refreshed.disagrees, true);
  assert.deepEqual(comparison.previous.disagreeingSources, ["alpha", "beta"]);
  assert.deepEqual(comparison.refreshed.disagreeingSources, ["alpha", "beta"]);
});

test("results are stable when listings in both snapshots are reordered", () => {
  const expected = {
    first: evidence(firstSnapshot),
    refreshed: evidence(refreshedSnapshot),
  };
  const expectedComparison = compareSourcePathsAcrossSnapshots(
    expected.first.merged,
    expected.refreshed.merged,
  );
  const reorderedFirst = evidence([...firstSnapshot].reverse());
  const reorderedRefreshed = evidence([...refreshedSnapshot].reverse());

  assert.deepEqual(reorderedFirst, expected.first);
  assert.deepEqual(reorderedRefreshed, expected.refreshed);
  assert.deepEqual(
    compareSourcePathsAcrossSnapshots(
      reorderedFirst.merged,
      reorderedRefreshed.merged,
    ),
    expectedComparison,
  );
});
