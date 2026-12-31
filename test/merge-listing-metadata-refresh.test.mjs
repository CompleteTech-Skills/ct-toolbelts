import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareMergedListingMetadata } from "../packages/core/src/merge-listing-metadata-refresh.ts";

const listing = (source, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}.example/shared-skill`,
  description: "Initial description",
  provider: "Initial provider",
  tags: ["one"],
  scores: [{ label: "stars", value: 1 }],
  ...overrides,
});

test("reports refreshed descriptive metadata with unchanged listing identity", () => {
  const oldRows = [
    listing("alpha", { repo: "github.com/acme/skills", path: "shared" }),
    listing("beta", { repo: "github.com/acme/skills", path: "shared" }),
  ];
  const newRows = [
    listing("alpha", {
      repo: "github.com/acme/skills",
      path: "shared",
      description: "Updated description",
      provider: "Updated provider",
      tags: ["two", "three"],
      scores: [{ label: "stars", value: 9, max: 10 }],
    }),
    oldRows[1],
  ];
  const [refresh] = compareMergedListingMetadata(
    mergeListings(oldRows),
    mergeListings(newRows),
  );
  assert.deepEqual(refresh.changedFields, [
    "description",
    "provider",
    "tags",
    "scores",
  ]);
  assert.equal(refresh.before.listings[0].description, "Initial description");
  assert.equal(
    refresh.after.listings.find((item) => item.source === "alpha").description,
    "Updated description",
  );
});

test("ignores input and listing order, including duplicate contributions", () => {
  const a = listing("alpha", {
    repo: "github.com/acme/skills",
    path: "shared",
    description: "A",
  });
  const b = listing("alpha", {
    repo: "github.com/acme/skills",
    path: "shared",
    listingUrl: "https://alpha.example/second",
    description: "B",
  });
  const c = listing("beta", {
    repo: "github.com/acme/skills",
    path: "shared",
    description: "C",
  });
  const baseline = mergeListings([a, b, c]);
  const reordered = mergeListings([
    { ...c, tags: ["reordered"] },
    { ...b },
    { ...a, tags: ["reordered"] },
  ]);
  const [refresh] = compareMergedListingMetadata(baseline, reordered);
  assert.deepEqual(refresh.changedFields, ["tags"]);
  assert.equal(
    refresh.after.listings.filter((item) => item.source === "alpha").length,
    2,
  );
});

test("does not call a withdrawn contribution a metadata refresh", () => {
  const shared = { repo: "github.com/acme/skills", path: "shared" };
  const before = mergeListings([
    listing("alpha", shared),
    listing("beta", shared),
  ]);
  const after = mergeListings([
    listing("alpha", { ...shared, description: "Changed" }),
  ]);
  assert.deepEqual(compareMergedListingMetadata(before, after), []);
});

test("does not treat a same-name origin replacement as metadata refresh", () => {
  const before = mergeListings([
    listing("alpha", { repo: "github.com/first/skills", path: "shared" }),
  ]);
  const after = mergeListings([
    listing("alpha", {
      repo: "github.com/second/skills",
      path: "shared",
      description: "Changed",
    }),
  ]);
  assert.deepEqual(compareMergedListingMetadata(before, after), []);
});

test("does not treat an unresolved listing gaining an origin as metadata refresh", () => {
  const before = mergeListings([listing("alpha")]);
  const after = mergeListings([
    listing("alpha", {
      repo: "github.com/acme/skills",
      path: "shared",
      description: "Changed",
    }),
  ]);
  assert.deepEqual(compareMergedListingMetadata(before, after), []);
});
