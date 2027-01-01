import assert from "node:assert/strict";
import test from "node:test";
import { collectAliasListingPairs } from "../packages/core/src/merge-alias-listing-pairs.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareSourcePathsAcrossSnapshots } from "../packages/core/src/merge-source-path-disagreement.ts";

const repo = "github.com/example-org/mono-skills";

function listing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, ...overrides };
}

test("refresh splits a newly located alias from a same-repo namesake without losing attribution", () => {
  const alphaAlias = listing(
    "alpha",
    "old-helper-name",
    "https://alpha.example/listings/old-helper",
    { repo, path: "skills/real-helper" },
  );
  const betaAlias = listing(
    "beta",
    "helper",
    "https://beta.example/catalog/helper",
    { repo },
  );
  const gammaCanonical = listing(
    "gamma",
    "helper",
    "https://gamma.example/skills/helper",
    { repo, path: "skills/real-helper" },
  );
  const gammaNamesake = listing(
    "gamma",
    "helper",
    "https://gamma.example/skills/other-helper",
    { repo, path: "skills/other-helper" },
  );

  // The repeated URL is two observations from alpha and must remain a count of two.
  const beforeInput = [
    alphaAlias,
    { ...alphaAlias },
    betaAlias,
    gammaCanonical,
    gammaNamesake,
  ];
  const afterInput = [
    alphaAlias,
    { ...alphaAlias },
    { ...betaAlias, repo, path: "skills/real-helper" },
    gammaCanonical,
    gammaNamesake,
  ];
  const before = mergeListings(beforeInput);
  const after = mergeListings(afterInput);
  const disagreement = compareSourcePathsAcrossSnapshots(before, after);
  const comparison = disagreement.comparisons.find(
    (entry) => entry.repo === repo && entry.name === "helper",
  );

  assert.ok(comparison);
  assert.deepEqual(comparison.previous.paths, [
    { path: "skills/other-helper", sources: ["gamma"] },
    { path: "skills/real-helper", sources: ["gamma"] },
  ]);
  assert.deepEqual(comparison.previous.sourcesWithoutPath, ["beta"]);
  assert.deepEqual(comparison.suppliedPreviouslyMissingFolder, ["beta"]);
  assert.deepEqual(comparison.refreshed.paths, [
    { path: "skills/other-helper", sources: ["gamma"] },
    { path: "skills/real-helper", sources: ["beta", "gamma"] },
  ]);

  const beforeTarget = before.find((result) =>
    result.listings.some((row) => row.listingUrl === alphaAlias.listingUrl),
  );
  const beforeBeta = before.find((result) =>
    result.listings.some((row) => row.listingUrl === betaAlias.listingUrl),
  );
  assert.ok(beforeTarget);
  assert.ok(beforeBeta);
  assert.equal(beforeTarget.origin?.path, "skills/real-helper");
  assert.equal(beforeBeta.origin?.path, undefined);
  const beforeAliases = collectAliasListingPairs([beforeTarget])[0];
  assert.deepEqual(
    beforeAliases.names.map((entry) => entry.name),
    ["helper", "old-helper-name"],
  );
  assert.deepEqual(beforeAliases.names[0].listingPairs, [
    {
      source: "gamma",
      listingUrl: "https://gamma.example/skills/helper",
      count: 1,
    },
  ]);
  assert.deepEqual(beforeAliases.names[1].listingPairs, [
    {
      source: "alpha",
      listingUrl: "https://alpha.example/listings/old-helper",
      count: 2,
    },
  ]);
  assert.deepEqual(
    collectAliasListingPairs([beforeBeta])[0].names[0].listingPairs,
    [
      {
        source: "beta",
        listingUrl: "https://beta.example/catalog/helper",
        count: 1,
      },
    ],
  );

  const afterHelper = after.find(
    (result) => result.origin?.path === "skills/real-helper",
  );
  const afterNamesake = after.find(
    (result) =>
      result.origin?.repo === repo &&
      result.origin.path === "skills/other-helper",
  );
  assert.ok(afterHelper);
  assert.ok(afterNamesake);
  assert.equal(afterHelper.origin?.path, "skills/real-helper");
  assert.equal(afterNamesake.origin.path, "skills/other-helper");
  assert.equal(
    afterHelper.listings.some(
      (row) => row.listingUrl === gammaNamesake.listingUrl,
    ),
    false,
  );

  const afterAliases = collectAliasListingPairs(after);
  const helperAliases = afterAliases.find(
    (entry) => entry.origin?.path === "skills/real-helper",
  );
  assert.ok(helperAliases);
  assert.deepEqual(
    helperAliases.names.find((entry) => entry.name === "helper").listingPairs,
    [
      {
        source: "beta",
        listingUrl: "https://beta.example/catalog/helper",
        count: 1,
      },
      {
        source: "gamma",
        listingUrl: "https://gamma.example/skills/helper",
        count: 1,
      },
    ],
  );
  assert.deepEqual(
    helperAliases.names.find((entry) => entry.name === "old-helper-name")
      .listingPairs,
    [
      {
        source: "alpha",
        listingUrl: "https://alpha.example/listings/old-helper",
        count: 2,
      },
    ],
  );

  const reversed = mergeListings([...afterInput].reverse());
  assert.deepEqual(collectAliasListingPairs(reversed), afterAliases);
  assert.deepEqual(
    reversed.map((result) => [
      result.origin?.repo,
      result.origin?.path,
      result.listings.map((row) => row.listingUrl),
    ]),
    after.map((result) => [
      result.origin?.repo,
      result.origin?.path,
      result.listings.map((row) => row.listingUrl),
    ]),
  );
});
