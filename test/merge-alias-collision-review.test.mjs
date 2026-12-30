import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { reviewMergeAliasCollisions } from "../packages/core/src/merge-alias-collision-review.ts";

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) result.push([items[index], ...tail]);
  }
  return result;
}

test("reverse indexes labels shared across distinct results with explicit roles and origins", () => {
  const sharedRepo = "github.com/example/skills";
  const input = [
    listing("alpha", "first", { repo: sharedRepo, path: "skills/first" }),
    listing("beta", "common-label", {
      repo: sharedRepo,
      path: "skills/first",
      listingUrl: "https://beta.example/common-1",
    }),
    listing("beta", "common-label", {
      repo: sharedRepo,
      path: "skills/first",
      listingUrl: "https://beta.example/common-2",
    }),
    listing("gamma", "second", { contentHash: "sha256:second" }),
    listing("gamma", "common-label", { contentHash: "sha256:second" }),
    listing("delta", "common-label", {
      repo: "github.com/example/skills",
      path: "skills/third",
    }),
    listing("epsilon", "third-alt", {
      repo: "github.com/example/skills",
      path: "skills/third",
    }),
  ];

  const merged = mergeListings(input);
  const review = reviewMergeAliasCollisions(merged);
  const common = review.find((entry) => entry.label === "common-label");

  assert.ok(common);
  assert.equal(common.results.length, 3);
  const byOrigin = new Map(
    common.results.map((result) => [
      result.origin?.path ?? "unresolved",
      result,
    ]),
  );
  assert.deepEqual(
    {
      first: {
        role: byOrigin.get("skills/first").role,
        sources: byOrigin.get("skills/first").sources,
        repeatedWithinSite: byOrigin.get("skills/first").repeatedWithinSite,
      },
      unresolved: {
        role: byOrigin.get("unresolved").role,
        sources: byOrigin.get("unresolved").sources,
      },
      third: {
        role: byOrigin.get("skills/third").role,
        sources: byOrigin.get("skills/third").sources,
      },
    },
    {
      first: { role: "alternate", sources: ["beta"], repeatedWithinSite: true },
      unresolved: { role: "primary", sources: ["gamma"] },
      third: { role: "primary", sources: ["delta"] },
    },
  );
  assert.deepEqual(
    common.results.map(({ id }) => id),
    merged.map(({ id }) => id),
  );
  assert.deepEqual(
    review.map(({ label }) => label),
    ["common-label"],
  );
});

test("keeps unresolved result identity explicit and output stable under reordered inputs", () => {
  const input = [
    listing("alpha", "primary-a", {
      repo: "github.com/org/a",
      path: "skills/a",
    }),
    listing("beta", "shared", {
      repo: "github.com/org/a",
      path: "skills/a",
    }),
    listing("gamma", "primary-b", { contentHash: "sha256:b" }),
    listing("delta", "shared", { contentHash: "sha256:b" }),
  ];
  const expected = reviewMergeAliasCollisions(mergeListings(input));

  assert.equal(expected.length, 1);
  const byOrigin = new Map(
    expected[0].results.map((result) => [
      result.origin?.path ?? "unresolved",
      result,
    ]),
  );
  assert.equal(byOrigin.get("skills/a").role, "alternate");
  assert.equal(byOrigin.get("unresolved").role, "primary");
  for (const order of permutations(input)) {
    assert.deepEqual(
      reviewMergeAliasCollisions(mergeListings(order)),
      expected,
    );
  }
});

test("reports repeated primary labels within a site", () => {
  const sharedRepo = "github.com/example/skills";
  const input = [
    listing("alpha", "common", {
      repo: sharedRepo,
      path: "skills/common",
      listingUrl: "https://alpha.example/common-1",
    }),
    listing("alpha", "common", {
      repo: sharedRepo,
      path: "skills/common",
      listingUrl: "https://alpha.example/common-2",
    }),
    listing("beta", "common-alias", {
      repo: sharedRepo,
      path: "skills/common",
    }),
    listing("gamma", "common", { contentHash: "sha256:common" }),
  ];

  const common = reviewMergeAliasCollisions(mergeListings(input)).find(
    (entry) => entry.label === "common",
  );

  assert.ok(common);
  assert.equal(common.results.length, 2);
  const alphaResult = common.results.find((result) =>
    result.sources.includes("alpha"),
  );
  assert.ok(alphaResult);
  assert.equal(alphaResult.role, "primary");
  assert.equal(alphaResult.repeatedWithinSite, true);
  assert.deepEqual(alphaResult.sources, ["alpha"]);
});
