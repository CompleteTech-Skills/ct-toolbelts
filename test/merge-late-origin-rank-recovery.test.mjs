import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainLateOriginRankRecovery } from "../packages/core/src/merge-late-origin-rank-recovery.ts";

function listing(source, listingUrl, overrides = {}) {
  return { source, name: "shared", listingUrl, ...overrides };
}

function compare(previous, current) {
  const previousBefore = structuredClone(previous);
  const currentBefore = structuredClone(current);
  const previousMerged = mergeListings(previous);
  const currentMerged = mergeListings(current);
  const result = explainLateOriginRankRecovery(
    previousMerged,
    previous,
    currentMerged,
    current,
  );
  assert.deepEqual(previous, previousBefore);
  assert.deepEqual(current, currentBefore);
  return { result, previousMerged, currentMerged };
}

const origin = { repo: "github.com/example/skills", path: "skills/shared" };

test("tracks three repo-less sites collapsing into one row at its actual ranks", () => {
  const previous = [
    listing("alpha", "https://alpha.test/shared"),
    listing("beta", "https://beta.test/shared"),
    listing("gamma", "https://gamma.test/shared"),
  ];
  const current = [
    listing("alpha", "https://alpha.test/shared", origin),
    listing("beta", "https://beta.test/shared", origin),
    listing("gamma", "https://gamma.test/shared", origin),
  ];
  const { result, previousMerged, currentMerged } = compare(previous, current);
  assert.equal(previousMerged.length, 3);
  assert.equal(currentMerged.length, 1);
  assert.deepEqual(result, [
    {
      previousPosition: 1,
      currentPosition: 1,
      status: "resolved",
      origin,
      candidates: [{ currentPosition: 1, origin }],
      witnesses: [{ source: "alpha", listingUrl: "https://alpha.test/shared" }],
    },
    {
      previousPosition: 2,
      currentPosition: 1,
      status: "resolved",
      origin,
      candidates: [{ currentPosition: 1, origin }],
      witnesses: [{ source: "beta", listingUrl: "https://beta.test/shared" }],
    },
    {
      previousPosition: 3,
      currentPosition: 1,
      status: "resolved",
      origin,
      candidates: [{ currentPosition: 1, origin }],
      witnesses: [{ source: "gamma", listingUrl: "https://gamma.test/shared" }],
    },
  ]);
});

test("does not follow a same-name unrelated folder that moves above the row", () => {
  const previous = [
    listing("catalog", "https://catalog.test/target"),
    listing("catalog", "https://catalog.test/other", {
      name: "shared",
      repo: "github.com/unrelated/skills",
      path: "skills/shared",
    }),
  ];
  const current = [
    listing("catalog", "https://catalog.test/other", {
      name: "shared",
      repo: "github.com/unrelated/skills",
      path: "skills/shared",
    }),
    listing("catalog", "https://catalog.test/target", origin),
  ];
  const { result, previousMerged, currentMerged } = compare(previous, current);
  assert.equal(currentMerged.length, 2);
  assert.equal(result.length, 1);
  assert.deepEqual(
    [result[0].previousPosition, result[0].currentPosition, result[0].origin],
    [
      previousMerged.findIndex((group) =>
        group.listings.some((item) => item.listingUrl.endsWith("/target")),
      ) + 1,
      currentMerged.findIndex((group) =>
        group.listings.some((item) => item.listingUrl.endsWith("/target")),
      ) + 1,
      origin,
    ],
  );
  assert.ok(
    currentMerged.findIndex((group) =>
      group.listings.some((item) => item.listingUrl.endsWith("/other")),
    ) <
      result[0].currentPosition - 1,
    "the unrelated same-name folder is above the recovered row",
  );
});

test("reports all current candidates when a source and listing URL is reused", () => {
  const previous = [listing("catalog", "https://catalog.test/reused")];
  const current = [
    listing("catalog", "https://catalog.test/reused", {
      repo: "github.com/one/skills",
      path: "skills/one",
    }),
    listing("catalog", "https://catalog.test/reused", {
      repo: "github.com/two/skills",
      path: "skills/two",
    }),
  ];
  const { result } = compare(previous, current);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], {
    previousPosition: 1,
    currentPosition: null,
    status: "ambiguous",
    origin: null,
    candidates: [
      {
        currentPosition: 1,
        origin: { repo: "github.com/one/skills", path: "skills/one" },
      },
      {
        currentPosition: 2,
        origin: { repo: "github.com/two/skills", path: "skills/two" },
      },
    ],
    witnesses: [
      { source: "catalog", listingUrl: "https://catalog.test/reused" },
    ],
  });
});

test("reports a previously shared row split by conflicting current origins", () => {
  const previous = [
    listing("alpha", "https://alpha.test/shared", { contentHash: "shared" }),
    listing("beta", "https://beta.test/shared", { contentHash: "shared" }),
  ];
  const current = [
    listing("alpha", "https://alpha.test/shared", {
      contentHash: "one",
      repo: "github.com/one/skills",
      path: "skills/shared",
    }),
    listing("beta", "https://beta.test/shared", {
      contentHash: "two",
      repo: "github.com/two/skills",
      path: "skills/shared",
    }),
  ];
  const { result, previousMerged, currentMerged } = compare(previous, current);
  assert.equal(previousMerged.length, 1);
  assert.equal(currentMerged.length, 2);
  assert.deepEqual(
    result.map((entry) => entry.status),
    ["ambiguous"],
  );
  assert.deepEqual(result[0].candidates, [
    {
      currentPosition: 1,
      origin: { repo: "github.com/one/skills", path: "skills/shared" },
    },
    {
      currentPosition: 2,
      origin: { repo: "github.com/two/skills", path: "skills/shared" },
    },
  ]);
});
