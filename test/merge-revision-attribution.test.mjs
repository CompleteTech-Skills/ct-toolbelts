import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const repo = "github.com/example/skills";
const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: "revision-skill",
  listingUrl,
  ...overrides,
});

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (rest) => [value, ...rest],
    ),
  );
}

function summarize(groups) {
  return groups.map(({ origin, foundOn, listings }) => ({
    origin,
    foundOn,
    listings: listings.map(({ source, listingUrl, contentHash }) => ({
      source,
      listingUrl,
      contentHash,
    })),
  }));
}

test("attributes repo-free revision evidence across arrival permutations", () => {
  const listings = [
    listing("origin-old", "https://origin.example/old", {
      repo,
      path: "skills/revision-skill",
      contentHash: "revision-a",
    }),
    listing("origin-new", "https://origin.example/new", {
      repo,
      path: "skills/revision-skill",
      contentHash: "revision-b",
    }),
    listing("observed-a", "https://catalog.example/a", {
      contentHash: "revision-a",
    }),
    listing("observed-b", "https://catalog.example/b", {
      contentHash: "revision-b",
    }),
    listing("other-folder", "https://other.example/revision-skill", {
      repo,
      path: "skills/other-skill",
      contentHash: "revision-a",
    }),
  ];

  const expected = summarize(mergeListings(listings));
  assert.deepEqual(expected, [
    {
      origin: null,
      foundOn: ["observed-a"],
      listings: [
        {
          source: "observed-a",
          listingUrl: "https://catalog.example/a",
          contentHash: "revision-a",
        },
      ],
    },
    {
      origin: { repo, path: "skills/revision-skill" },
      foundOn: ["observed-b", "origin-new", "origin-old"],
      listings: [
        {
          source: "observed-b",
          listingUrl: "https://catalog.example/b",
          contentHash: "revision-b",
        },
        {
          source: "origin-new",
          listingUrl: "https://origin.example/new",
          contentHash: "revision-b",
        },
        {
          source: "origin-old",
          listingUrl: "https://origin.example/old",
          contentHash: "revision-a",
        },
      ],
    },
    {
      origin: { repo, path: "skills/other-skill" },
      foundOn: ["other-folder"],
      listings: [
        {
          source: "other-folder",
          listingUrl: "https://other.example/revision-skill",
          contentHash: "revision-a",
        },
      ],
    },
  ]);

  for (const permutation of permutations(listings)) {
    assert.deepEqual(summarize(mergeListings(permutation)), expected);
  }
});
