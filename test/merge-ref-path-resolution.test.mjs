import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const repo = "github.com/example/skills";
const one = {
  source: "alpha",
  name: "shared-skill",
  listingUrl: "https://alpha.example/one",
  repo,
  path: "tools/shared-skill",
  contentHash: "same-content",
};
const two = {
  source: "beta",
  name: "shared-skill",
  listingUrl: "https://beta.example/two",
  repo,
  path: "shared-skill",
  contentHash: "different-content",
};
const unresolved = {
  source: "gamma",
  name: "shared-skill",
  listingUrl: "https://gamma.example/combined",
  repo,
  refAndPath: "release/2026/tools/shared-skill",
  contentHash: "same-content",
};
const unrelated = {
  source: "delta",
  name: "shared-skill",
  listingUrl: "https://delta.example/unmatched",
};

function expectGroups(records, expected) {
  for (const input of [records, [...records].reverse()]) {
    const result = mergeListings(input);
    assert.deepEqual(
      result.map(({ foundOn, origin }) => ({ foundOn, origin })),
      expected,
    );
    assert.deepEqual(
      result
        .flatMap(({ listings }) => listings)
        .sort((a, b) => a.source.localeCompare(b.source)),
      [...records].sort((a, b) => a.source.localeCompare(b.source)),
    );
    assert.deepEqual(mergeListings([...input].reverse()), result);
  }
}

test("resolves refAndPath only when evidence identifies one folder", () => {
  const initial = [one, two, unresolved, unrelated];
  expectGroups(initial, [
    { foundOn: ["alpha"], origin: { repo, path: "tools/shared-skill" } },
    { foundOn: ["beta"], origin: { repo, path: "shared-skill" } },
    { foundOn: ["delta"], origin: null },
    { foundOn: ["gamma"], origin: { repo } },
  ]);

  // The revision contains slashes, so its boundary with the folder is unknown.
  // Matching either suffix would guess: both folders are plausible.
  const explicitFolder = {
    ...unresolved,
    path: "tools/shared-skill",
  };
  const resolved = [one, two, explicitFolder, unrelated];
  expectGroups(resolved, [
    {
      foundOn: ["alpha", "gamma"],
      origin: { repo, path: "tools/shared-skill" },
    },
    { foundOn: ["beta"], origin: { repo, path: "shared-skill" } },
    { foundOn: ["delta"], origin: null },
  ]);
});
