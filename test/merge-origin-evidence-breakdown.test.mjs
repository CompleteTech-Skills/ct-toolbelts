import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { breakDownMergedListingOrigin } from "../packages/core/src/merge-origin-evidence-breakdown.ts";

const repo = "github.com/example/skills";

function listing(source, overrides = {}) {
  return {
    source,
    name: "shared-skill",
    listingUrl: `https://${source}.example/shared-skill`,
    ...overrides,
  };
}

function groupFor(groups, source) {
  const group = groups.find((candidate) => candidate.foundOn.includes(source));
  assert.ok(group, `expected a group for ${source}`);
  return group;
}

test("separates explicit origins from a third site's content match", () => {
  const groups = mergeListings([
    listing("alpha", { repo, path: "tools/shared", contentHash: "same" }),
    listing("beta", { repo: repo.toUpperCase() }),
    listing("gamma", { contentHash: "same" }),
  ]);
  const result = breakDownMergedListingOrigin(
    groupFor(groups, "gamma"),
    groups,
  );

  assert.deepEqual(result, {
    status: "resolved",
    origin: { repo, path: "tools/shared" },
    explicitOriginSites: ["alpha"],
    explicitRepositorySites: ["beta"],
    contentMatchedSites: ["gamma"],
    ambiguousContentSites: [],
    unassociatedSites: [],
  });
});

test("uses a pathless repository row's hash for its resolved group origin", () => {
  const groups = mergeListings([
    listing("alpha", { repo, path: "tools/shared" }),
    listing("beta", { repo, contentHash: "same" }),
    listing("gamma", { contentHash: "same" }),
  ]);
  assert.equal(groups.length, 1);

  const result = breakDownMergedListingOrigin(
    groupFor(groups, "gamma"),
    groups,
  );

  assert.deepEqual(result, {
    status: "resolved",
    origin: { repo, path: "tools/shared" },
    explicitOriginSites: ["alpha"],
    explicitRepositorySites: ["beta"],
    contentMatchedSites: ["gamma"],
    ambiguousContentSites: [],
    unassociatedSites: [],
  });
});

test("counts duplicate rows from a source once in each evidence category", () => {
  const groups = mergeListings([
    listing("alpha", { repo, path: "tools/shared", contentHash: "same" }),
    listing("alpha", {
      listingUrl: "https://alpha.example/duplicate",
      repo,
      path: "tools/shared",
      contentHash: "same",
    }),
    listing("beta", { contentHash: "same" }),
  ]);
  const result = breakDownMergedListingOrigin(
    groupFor(groups, "alpha"),
    groups,
  );

  assert.deepEqual(result.explicitOriginSites, ["alpha"]);
  assert.deepEqual(result.contentMatchedSites, ["beta"]);
});

test("keeps equal names in different folders as separate explicit origins", () => {
  const groups = mergeListings([
    listing("alpha", { repo, path: "one/shared" }),
    listing("beta", { repo, path: "two/shared" }),
  ]);
  assert.equal(groups.length, 2);

  assert.deepEqual(
    breakDownMergedListingOrigin(groupFor(groups, "alpha"), groups).origin,
    { repo, path: "one/shared" },
  );
  assert.deepEqual(
    breakDownMergedListingOrigin(groupFor(groups, "beta"), groups).origin,
    { repo, path: "two/shared" },
  );
});

test("marks content evidence ambiguous when a second origin shares its hash", () => {
  const groups = mergeListings([
    listing("alpha", { repo, path: "one/shared", contentHash: "same" }),
    listing("beta", {
      repo: "github.com/other/skills",
      path: "two/shared",
      contentHash: "same",
    }),
    listing("catalog", { contentHash: "same" }),
  ]);
  const result = breakDownMergedListingOrigin(
    groupFor(groups, "catalog"),
    groups,
  );

  assert.deepEqual(result, {
    status: "absent",
    reason: "no-original-repository",
    origin: null,
    explicitOriginSites: [],
    explicitRepositorySites: [],
    contentMatchedSites: [],
    ambiguousContentSites: ["catalog"],
    unassociatedSites: [],
  });
});

test("keeps the breakdown stable when merged input order is reversed", () => {
  const input = [
    listing("alpha", { repo, path: "tools/shared", contentHash: "same" }),
    listing("beta", { contentHash: "same" }),
    listing("other", {
      repo: "github.com/other/skills",
      path: "other/shared",
    }),
  ];
  const forward = mergeListings(input);
  const reversed = mergeListings([...input].reverse());
  const from = (groups) =>
    breakDownMergedListingOrigin(groupFor(groups, "alpha"), groups);

  assert.deepEqual(from(forward), from(reversed));
});
