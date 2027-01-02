import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { collectAliasListingPairs } from "../packages/core/src/merge-alias-listing-pairs.ts";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";
import { collectMergedAliasSourceRanks } from "../packages/core/src/merged-alias-source-ranks.ts";

const repo = "github.com/example/skills";

function listing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, ...overrides };
}

function build(ordered) {
  const merged = mergeListings(ordered);
  return collectMergedAliasSourceRanks(
    collectAliasListingPairs(merged),
    buildMergeSourceRankCrosswalk(merged, ordered),
  );
}

test("joins spelling pairs to positions across three sites sharing a folder", () => {
  const url = "https://shared.example/audit";
  const ordered = [
    listing("alpha", "audit", url, { repo, path: "skills/audit" }),
    listing("beta", "audit", url, { repo, path: "skills/audit" }),
    listing("gamma", "Audit Helper", url, {
      repo,
      path: "skills/audit",
    }),
  ];
  const result = build(ordered);

  assert.equal(result.length, 1);
  assert.deepEqual(result[0].attribution, {
    status: "resolved",
    repo,
    path: "skills/audit",
  });
  const canonical = result[0].names.find((entry) => entry.name === "audit");
  assert.deepEqual(canonical.listingPairs, [
    {
      source: "alpha",
      listingUrl: url,
      count: 1,
      positions: [1],
      occurrences: [
        {
          source: "alpha",
          position: 1,
          inputIndex: 0,
          listingUrl: url,
          name: "audit",
          evidence: "explicit-origin",
        },
      ],
    },
    {
      source: "beta",
      listingUrl: url,
      count: 1,
      positions: [1],
      occurrences: [
        {
          source: "beta",
          position: 1,
          inputIndex: 1,
          listingUrl: url,
          name: "audit",
          evidence: "explicit-origin",
        },
      ],
    },
  ]);
  assert.deepEqual(
    result[0].names.find((entry) => entry.name === "Audit Helper")
      .listingPairs[0].positions,
    [1],
  );
});

test("keeps repeated rows in one pair and reconciles counts without source multiplication", () => {
  const repeatedUrl = "https://alpha.example/audit";
  const ordered = [
    listing("alpha", "audit", repeatedUrl, { repo, path: "skills/audit" }),
    listing("alpha", "audit", repeatedUrl, { repo, path: "skills/audit" }),
    listing("beta", "audit", repeatedUrl, { repo, path: "skills/audit" }),
  ];
  const result = build(ordered);
  const pairs = result[0].names[0].listingPairs;

  assert.equal(pairs.length, 2);
  assert.deepEqual(
    pairs.map((pair) => [pair.source, pair.count, pair.positions]),
    [
      ["alpha", 2, [1, 2]],
      ["beta", 1, [1]],
    ],
  );
  assert.equal(
    pairs.reduce((sum, pair) => sum + pair.count, 0),
    result[0].names[0].listingCount,
  );
  assert.equal(
    pairs.reduce((sum, pair) => sum + pair.positions.length, 0),
    result[0].names[0].listingCount,
  );
});

test("keeps identical spellings at unrelated origins in separate merged results", () => {
  const ordered = [
    listing("alpha", "shared", "https://alpha.example/shared", {
      repo: "github.com/one/repo",
      path: "skills/shared",
    }),
    listing("beta", "shared", "https://beta.example/shared", {
      repo: "github.com/two/repo",
      path: "skills/shared",
    }),
  ];
  const result = build(ordered);

  assert.equal(result.length, 2);
  assert.deepEqual(
    result.map((entry) => entry.attribution),
    [
      {
        status: "resolved",
        repo: "github.com/one/repo",
        path: "skills/shared",
      },
      {
        status: "resolved",
        repo: "github.com/two/repo",
        path: "skills/shared",
      },
    ],
  );
  assert.deepEqual(
    result.map((entry) => entry.names[0].listingPairs[0].source),
    ["alpha", "beta"],
  );
});

test("preserves ambiguous attribution for a content-only listing", () => {
  const ordered = [
    listing("alpha", "shared", "https://alpha.example/shared", {
      repo: "github.com/one/repo",
      path: "skills/shared",
      contentHash: "same-content",
    }),
    listing("beta", "shared", "https://beta.example/shared", {
      repo: "github.com/two/repo",
      path: "skills/shared",
      contentHash: "same-content",
    }),
    listing("catalog", "shared", "https://catalog.example/shared", {
      contentHash: "same-content",
    }),
  ];
  const result = build(ordered);
  const contentOnlyResult = result.find((entry) =>
    entry.names[0].listingPairs.some((pair) => pair.source === "catalog"),
  );
  const contentOnlyPair = contentOnlyResult.names[0].listingPairs.find(
    (pair) => pair.source === "catalog",
  );

  assert.deepEqual(contentOnlyResult.attribution, {
    status: "absent",
    reason: "no-original-repository",
  });
  assert.deepEqual(contentOnlyPair.positions, [1]);
  assert.equal(
    contentOnlyPair.occurrences[0].evidence,
    "ambiguous-content-hash",
  );
});
