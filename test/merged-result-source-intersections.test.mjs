import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { summarizeMergedResultSourceIntersections } from "../packages/core/src/merged-result-source-intersections.ts";

const listing = (source, name, overrides = {}) => ({
  source,
  name,
  listingUrl: `https://${source}/${name}`,
  ...overrides,
});

test("counts distinct merged results, exclusive results, and pair overlap", () => {
  const merged = mergeListings([
    listing("alpha", "one", { repo: "github.com/a/r", path: "one" }),
    listing("alpha", "one-page-two", {
      repo: "github.com/a/r",
      path: "one",
      listingUrl: "https://alpha/one?page=2",
    }),
    listing("beta", "one", { repo: "github.com/a/r", path: "one" }),
    listing("gamma", "one", { repo: "github.com/a/r", path: "one" }),
    listing("alpha", "two", { repo: "github.com/a/r", path: "two" }),
    listing("beta", "two", { repo: "github.com/a/r", path: "two" }),
    listing("beta", "three", { repo: "github.com/a/r", path: "three" }),
    listing("gamma", "four", { repo: "github.com/a/r", path: "four" }),
  ]);

  assert.deepEqual(summarizeMergedResultSourceIntersections(merged), {
    sources: [
      { source: "alpha", distinctResultCount: 2, exclusiveResultCount: 0 },
      { source: "beta", distinctResultCount: 3, exclusiveResultCount: 1 },
      { source: "gamma", distinctResultCount: 2, exclusiveResultCount: 1 },
    ],
    pairs: [
      { leftSource: "alpha", rightSource: "beta", sharedResultCount: 2 },
      { leftSource: "alpha", rightSource: "gamma", sharedResultCount: 1 },
      { leftSource: "beta", rightSource: "gamma", sharedResultCount: 1 },
    ],
  });
});

test("uses merger identities for names, paths, and content-only matches", () => {
  const inputs = [
    listing("alpha", "same", { repo: "github.com/a/r", path: "x" }),
    listing("beta", "same", { repo: "github.com/a/r", path: "x" }),
    listing("alpha", "same", { repo: "github.com/a/r", path: "y" }),
    listing("beta", "same", { repo: "github.com/a/r", path: "z" }),
    listing("alpha", "content", { contentHash: "sha256:shared" }),
    listing("gamma", "content", { contentHash: "sha256:shared" }),
  ];
  const merged = mergeListings(inputs);
  const expected = summarizeMergedResultSourceIntersections(merged);

  assert.equal(merged.length, 4);
  assert.deepEqual(expected, {
    sources: [
      { source: "alpha", distinctResultCount: 3, exclusiveResultCount: 1 },
      { source: "beta", distinctResultCount: 2, exclusiveResultCount: 1 },
      { source: "gamma", distinctResultCount: 1, exclusiveResultCount: 0 },
    ],
    pairs: [
      { leftSource: "alpha", rightSource: "beta", sharedResultCount: 1 },
      { leftSource: "alpha", rightSource: "gamma", sharedResultCount: 1 },
      { leftSource: "beta", rightSource: "gamma", sharedResultCount: 0 },
    ],
  });
  assert.deepEqual(
    summarizeMergedResultSourceIntersections(
      mergeListings([...inputs].reverse()),
    ),
    expected,
  );
});

test("returns empty counts for empty input", () => {
  assert.deepEqual(summarizeMergedResultSourceIntersections([]), {
    sources: [],
    pairs: [],
  });
});
