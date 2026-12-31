import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareSourcePathsAcrossSnapshots } from "../packages/core/src/merge-source-path-disagreement.ts";

const repo = "github.com/example/mono";

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}/${overrides.path ?? "unknown"}`,
    repo,
    ...overrides,
  };
}

function compare(before, after) {
  return compareSourcePathsAcrossSnapshots(
    mergeListings(before),
    mergeListings(after),
  );
}

test("reports a site's folder correction and remaining path disagreements", () => {
  const before = [
    listing("alpha", "helper", { path: "packages/one" }),
    listing("beta", "helper"),
    listing("gamma", "helper", { path: "packages/old" }),
  ];
  const after = [
    listing("alpha", "helper", { path: "packages/one" }),
    listing("beta", "helper", { path: "packages/two" }),
    listing("gamma", "helper", { path: "packages/old" }),
  ];

  const [result] = compare(before, after).comparisons;
  assert.equal(result.repo, repo);
  assert.equal(result.name, "helper");
  assert.deepEqual(result.previous.sourcesWithoutPath, ["beta"]);
  assert.deepEqual(result.refreshed.sourcesWithoutPath, []);
  assert.deepEqual(result.suppliedPreviouslyMissingFolder, ["beta"]);
  assert.deepEqual(result.refreshed.paths, [
    { path: "packages/old", sources: ["gamma"] },
    { path: "packages/one", sources: ["alpha"] },
    { path: "packages/two", sources: ["beta"] },
  ]);
  assert.deepEqual(result.refreshed.sourcesWithMultipleFolders, []);
  assert.equal(result.refreshed.disagrees, true);
  assert.deepEqual(result.refreshed.disagreeingSources, [
    "alpha",
    "beta",
    "gamma",
  ]);
});

test("does not call an existing folder newly supplied when a pathless listing disappears", () => {
  const [result] = compare(
    [listing("site", "helper", { path: "a" }), listing("site", "helper")],
    [listing("site", "helper", { path: "a" })],
  ).comparisons;

  assert.deepEqual(result.previous.paths, [{ path: "a", sources: ["site"] }]);
  assert.deepEqual(result.previous.sourcesWithoutPath, ["site"]);
  assert.deepEqual(result.suppliedPreviouslyMissingFolder, []);
});

test("keeps same-named monorepo siblings and known root distinct from missing path", () => {
  const result = compare(
    [
      listing("root-site", "shared", { path: "." }),
      listing("sibling-site", "shared", { path: "packages/shared" }),
      listing("unknown-site", "shared"),
    ],
    [
      listing("root-site", "shared", { path: "." }),
      listing("sibling-site", "shared", { path: "packages/shared" }),
      listing("unknown-site", "shared"),
    ],
  ).comparisons[0];

  assert.deepEqual(result.refreshed.paths, [
    { path: ".", sources: ["root-site"] },
    { path: "packages/shared", sources: ["sibling-site"] },
  ]);
  assert.deepEqual(result.refreshed.sourcesWithoutPath, ["unknown-site"]);
  assert.equal(result.refreshed.disagrees, true);
});

test("deduplicates repeated identical listings but flags a source reporting two folders", () => {
  const listings = [
    listing("multi", "helper", { path: "one" }),
    listing("multi", "helper", {
      path: "one",
      listingUrl: "https://multi.example/duplicate",
    }),
    listing("multi", "helper", {
      path: "two",
      listingUrl: "https://multi.example/second",
    }),
    listing("missing", "helper"),
  ];
  const [result] = compare(listings, listings).comparisons;

  assert.deepEqual(result.refreshed.paths, [
    { path: "one", sources: ["multi"] },
    { path: "two", sources: ["multi"] },
  ]);
  assert.deepEqual(result.refreshed.sourcesWithMultipleFolders, ["multi"]);
  assert.deepEqual(result.refreshed.sourcesWithoutPath, ["missing"]);
});

test("keeps identical folders on unrelated repositories separate", () => {
  const otherRepo = "github.com/other/mono";
  const before = [listing("site-a", "helper", { path: "skills/helper" })];
  const after = [
    listing("site-a", "helper", { path: "skills/helper" }),
    listing("site-b", "helper", {
      repo: otherRepo,
      path: "skills/helper",
      listingUrl: "https://site-b.example/helper",
    }),
  ];

  const result = compare(before, after).comparisons;
  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((entry) => entry.repo),
    [repo, otherRepo],
  );
  assert.deepEqual(result[1].refreshed.paths, [
    { path: "skills/helper", sources: ["site-b"] },
  ]);
});

test("output ordering does not depend on listing or snapshot group order", () => {
  const before = [
    listing("z-site", "alpha", { path: "z" }),
    listing("a-site", "alpha"),
    listing("a-site", "beta", { path: "b" }),
  ];
  const after = [
    listing("z-site", "alpha", { path: "z" }),
    listing("a-site", "alpha", { path: "a" }),
    listing("a-site", "beta", { path: "b" }),
  ];
  const expected = compare(before, after);
  const actual = compare([...before].reverse(), [...after].reverse());

  assert.deepEqual(actual, expected);
  assert.ok(Object.isFrozen(actual));
  assert.ok(Object.isFrozen(actual.comparisons));
});
