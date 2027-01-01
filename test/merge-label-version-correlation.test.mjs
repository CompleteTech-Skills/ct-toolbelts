import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainMergeLabelVersionCorrelation } from "../packages/core/src/merge-label-version-correlation.ts";

const repo = "github.com/example/skills";
const sharedPath = "skills/original";
const input = [
  {
    source: "alpha",
    name: "original-name",
    sourceVersion: "1.0.0",
    listingUrl: "https://alpha.example/one",
    repo,
    path: sharedPath,
    contentHash: "shared-content",
  },
  {
    source: "alpha",
    name: "new-label",
    sourceVersion: "1.0.0",
    listingUrl: "https://alpha.example/two",
    repo,
    path: sharedPath,
  },
  {
    source: "beta",
    name: "new-label",
    sourceVersion: "2.0.0",
    listingUrl: "https://beta.example/one",
    repo: repo.toUpperCase(),
    path: sharedPath,
  },
  {
    source: "gamma",
    name: "new-label",
    listingUrl: "https://gamma.example/one",
    contentHash: "shared-content",
  },
  {
    source: "delta",
    name: "original-name",
    sourceVersion: "9.0.0",
    listingUrl: "https://delta.example/unrelated",
    repo,
    path: "skills/unrelated",
  },
];

const describe = (rows) => {
  const merged = mergeListings(rows);
  return {
    merged,
    correlation: explainMergeLabelVersionCorrelation(rows, merged),
  };
};

test("keeps every supplied name and version paired on its merged origin witness", () => {
  const { merged, correlation } = describe(input);
  assert.equal(merged.length, 2);
  const shared = correlation.find((group) => group.foundOn.includes("alpha"));
  const unrelated = correlation.find((group) =>
    group.foundOn.includes("delta"),
  );
  assert.ok(shared);
  assert.ok(unrelated);
  assert.deepEqual(shared.origin, { repo, path: sharedPath });
  assert.deepEqual(shared.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(
    shared.witnesses.map(({ source, name, sourceVersion }) => ({
      source,
      name,
      sourceVersion,
    })),
    [
      { source: "alpha", name: "new-label", sourceVersion: "1.0.0" },
      { source: "alpha", name: "original-name", sourceVersion: "1.0.0" },
      { source: "beta", name: "new-label", sourceVersion: "2.0.0" },
      { source: "gamma", name: "new-label", sourceVersion: null },
    ],
  );
  assert.deepEqual(unrelated.origin, { repo, path: "skills/unrelated" });
  assert.deepEqual(
    unrelated.witnesses.map(({ name, sourceVersion }) => ({
      name,
      sourceVersion,
    })),
    [{ name: "original-name", sourceVersion: "9.0.0" }],
  );
  assert.equal(shared.witnesses.length, 4);
  assert.equal(
    shared.witnesses[0].listing,
    merged.find((x) => x.id === shared.id).listings[0],
  );
});

test("shuffling rows preserves each origin's correlation and merger selection", () => {
  const first = describe(input);
  const expected = first.correlation;
  const expectedSelections = first.merged.map(({ id, name, origin }) => ({
    id,
    name,
    origin,
  }));
  for (const rows of [
    [...input].reverse(),
    [input[2], input[4], input[0], input[3], input[1]],
    [input[3], input[1], input[4], input[2], input[0]],
  ]) {
    const actual = describe(rows);
    assert.deepEqual(actual.correlation, expected);
    assert.deepEqual(
      actual.merged.map(({ id, name, origin }) => ({ id, name, origin })),
      expectedSelections,
    );
  }
});
