import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const listing = (source, sourceVersion, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}/shared-skill`,
  ...(sourceVersion === undefined ? {} : { sourceVersion }),
  ...overrides,
});

test("discloses agreement from three sites with the resolved origin", () => {
  const merged = mergeListings([
    listing("gamma", "v1", { repo: "github.com/acme/skills", path: "pdf" }),
    listing("alpha", "v1", { repo: "github.com/acme/skills", path: "pdf" }),
    listing("beta", "v1", { repo: "github.com/acme/skills", path: "pdf" }),
  ])[0];

  assert.deepEqual(describeMergedListingVersions(merged), {
    id: merged.id,
    name: "shared-skill",
    origin: { repo: "github.com/acme/skills", path: "pdf" },
    versions: [
      {
        sourceVersion: "v1",
        sources: ["alpha", "beta", "gamma"],
        siteCount: 3,
        listingCount: 3,
      },
    ],
    omittedSources: [],
  });
});

test("keeps conflicting exact versions and omitted sources separate", () => {
  const merged = mergeListings([
    listing("alpha", "1.0", { repo: "github.com/acme/skills", path: "pdf" }),
    listing("beta", " 1.0 ", { repo: "github.com/acme/skills", path: "pdf" }),
    listing("gamma", undefined, {
      repo: "github.com/acme/skills",
      path: "pdf",
    }),
  ])[0];

  const disclosure = describeMergedListingVersions(merged);
  assert.deepEqual(disclosure.versions, [
    {
      sourceVersion: " 1.0 ",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
    },
    { sourceVersion: "1.0", sources: ["alpha"], siteCount: 1, listingCount: 1 },
  ]);
  assert.deepEqual(disclosure.omittedSources, ["gamma"]);
  assert.deepEqual(disclosure.origin, merged.origin);
});

test("counts a site once per version while preserving its repeated reports", () => {
  const merged = mergeListings([
    listing("alpha", "v1", {
      repo: "github.com/acme/skills",
      path: "pdf",
      listingUrl: "https://alpha/one",
    }),
    listing("alpha", "v1", {
      repo: "github.com/acme/skills",
      path: "pdf",
      listingUrl: "https://alpha/two",
    }),
    listing("alpha", undefined, {
      repo: "github.com/acme/skills",
      path: "pdf",
      listingUrl: "https://alpha/three",
    }),
    listing("beta", undefined, { repo: "github.com/acme/skills", path: "pdf" }),
  ])[0];

  assert.deepEqual(describeMergedListingVersions(merged), {
    id: merged.id,
    name: "shared-skill",
    origin: { repo: "github.com/acme/skills", path: "pdf" },
    versions: [
      {
        sourceVersion: "v1",
        sources: ["alpha"],
        siteCount: 1,
        listingCount: 2,
      },
    ],
    omittedSources: ["alpha", "beta"],
  });
});

test("retains an origin established by evidence matching and separates same names at different paths", () => {
  const known = listing("known", "v3", {
    repo: "github.com/acme/skills",
    path: "one",
    contentHash: "same-content",
  });
  const hidden = listing("hidden", "v3", { contentHash: "same-content" });
  const otherPath = listing("other", "v4", {
    repo: "github.com/acme/skills",
    path: "two",
  });
  const merged = mergeListings([known, hidden, otherPath]);

  assert.equal(merged.length, 2);
  const evidenceMatched = merged.find((group) =>
    group.foundOn.includes("hidden"),
  );
  assert.deepEqual(describeMergedListingVersions(evidenceMatched), {
    id: evidenceMatched.id,
    name: "shared-skill",
    origin: { repo: "github.com/acme/skills", path: "one" },
    versions: [
      {
        sourceVersion: "v3",
        sources: ["hidden", "known"],
        siteCount: 2,
        listingCount: 2,
      },
    ],
    omittedSources: [],
  });
  assert.deepEqual(
    merged
      .map((group) => describeMergedListingVersions(group).origin.path)
      .sort(),
    ["one", "two"],
  );
});

test("input order cannot select or reorder a preferred revision", () => {
  const input = [
    listing("zeta", "v9", { repo: "github.com/acme/skills", path: "pdf" }),
    listing("alpha", "v1", { repo: "github.com/acme/skills", path: "pdf" }),
    listing("middle", undefined, {
      repo: "github.com/acme/skills",
      path: "pdf",
    }),
    listing("alpha", "v1", {
      repo: "github.com/acme/skills",
      path: "pdf",
      listingUrl: "https://alpha/again",
    }),
  ];
  const first = describeMergedListingVersions(mergeListings(input)[0]);
  const reversed = describeMergedListingVersions(
    mergeListings([...input].reverse())[0],
  );

  assert.deepEqual(first, reversed);
  assert.deepEqual(
    first.versions.map(({ sourceVersion }) => sourceVersion),
    ["v1", "v9"],
  );
  assert.deepEqual(first.omittedSources, ["middle"]);
});
