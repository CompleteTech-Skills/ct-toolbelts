import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { reconcileMergedListingSelection } from "../packages/core/src/merge-selection-continuity.ts";

const listing = (source, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}.example/shared-skill`,
  ...overrides,
});

const select = (groups, source) => {
  const group = groups.find((item) => item.foundOn.includes(source));
  assert.ok(group, `missing group from ${source}`);
  return group;
};

test("reconciles two selected listings that converge on one folder", () => {
  const selected = select(
    mergeListings([
      listing("alpha", { contentHash: "same" }),
      listing("beta", { contentHash: "same" }),
    ]),
    "alpha",
  );
  const current = mergeListings([
    listing("alpha", {
      contentHash: "same",
      repo: "github.com/team/skills",
      path: "skills/shared",
    }),
    listing("beta", {
      contentHash: "same",
      repo: "github.com/team/skills",
      path: "skills/shared",
    }),
  ]);

  const result = reconcileMergedListingSelection(selected, current);
  assert.equal(result.status, "resolved");
  assert.equal(result.group, current[0]);
  assert.deepEqual(result.group.foundOn, ["alpha", "beta"]);
});

test("keeps an ambiguous content-only selection unresolved when it splits", () => {
  const selected = select(
    mergeListings([
      listing("catalog", { contentHash: "same" }),
      listing("catalog", {
        contentHash: "same",
        listingUrl: "https://catalog.example/second",
      }),
    ]),
    "catalog",
  );
  const current = mergeListings([
    listing("catalog", {
      contentHash: "same",
      listingUrl: "https://catalog.example/shared-skill",
    }),
    listing("catalog", {
      contentHash: "same",
      listingUrl: "https://catalog.example/second",
      repo: "github.com/team/skills",
      path: "skills/second",
    }),
    listing("origin-one", {
      repo: "github.com/team/skills",
      path: "skills/first",
      contentHash: "same",
    }),
  ]);

  const result = reconcileMergedListingSelection(selected, current);
  assert.equal(result.status, "unresolved");
  assert.equal(result.reason, "multiple-current-groups");
  assert.equal(result.candidates.length, 2);
});

test("follows a renamed listing by stable source URL", () => {
  const selected = select(
    mergeListings([
      listing("catalog", {
        listingUrl: "https://catalog.example/item/42",
        name: "old-name",
      }),
    ]),
    "catalog",
  );
  const current = mergeListings([
    listing("catalog", {
      listingUrl: "https://catalog.example/item/42",
      name: "new-name",
      repo: "github.com/team/skills",
      path: "skills/new-name",
    }),
  ]);

  const result = reconcileMergedListingSelection(selected, current);
  assert.equal(result.status, "resolved");
  assert.equal(result.group, current[0]);
});

test("is independent of page and group order", () => {
  const firstPages = [
    listing("alpha", { repo: "github.com/team/skills", path: "skills/a" }),
    listing("beta", { repo: "github.com/team/skills", path: "skills/a" }),
  ];
  const selected = select(mergeListings(firstPages), "alpha");
  const nextPages = [
    listing("alpha", { repo: "github.com/team/skills", path: "skills/a" }),
    listing("beta", { repo: "github.com/team/skills", path: "skills/a" }),
    listing("gamma", { repo: "github.com/team/skills", path: "skills/b" }),
  ];
  const groups = mergeListings(nextPages);
  const forward = reconcileMergedListingSelection(selected, groups);
  const reversed = reconcileMergedListingSelection(
    selected,
    mergeListings([...nextPages].reverse()),
  );
  assert.equal(forward.status, "resolved");
  assert.deepEqual(reversed, forward);
});

test("does not select an unrelated namesake and reports a disappeared selection", () => {
  const selected = select(
    mergeListings([
      listing("catalog", {
        repo: "github.com/team/skills",
        path: "skills/original",
      }),
    ]),
    "catalog",
  );
  const current = mergeListings([
    listing("other", {
      name: "shared-skill",
      repo: "github.com/elsewhere/skills",
      path: "skills/original",
    }),
  ]);

  const result = reconcileMergedListingSelection(selected, current);
  assert.equal(result.status, "unresolved");
  assert.equal(result.reason, "no-current-group");
  assert.deepEqual(result.candidates, []);
});

test("reports a changed exact origin as conflicting evidence", () => {
  const selected = select(
    mergeListings([
      listing("catalog", {
        listingUrl: "https://catalog.example/item/42",
        repo: "github.com/team/skills",
        path: "skills/old",
      }),
    ]),
    "catalog",
  );
  const current = mergeListings([
    listing("catalog", {
      listingUrl: "https://catalog.example/item/42",
      repo: "github.com/team/skills",
      path: "skills/new",
    }),
  ]);

  const result = reconcileMergedListingSelection(selected, current);
  assert.equal(result.status, "unresolved");
  assert.equal(result.reason, "conflicting-origin");
});

test("reports a changed repository as conflicting when the current path is unknown", () => {
  const selected = select(
    mergeListings([
      listing("catalog", {
        listingUrl: "https://catalog.example/item/42",
        repo: "github.com/old/skills",
        path: "skills/a",
      }),
    ]),
    "catalog",
  );
  const current = mergeListings([
    listing("catalog", {
      listingUrl: "https://catalog.example/item/42",
      repo: "github.com/new/skills",
    }),
  ]);

  const result = reconcileMergedListingSelection(selected, current);
  assert.equal(result.status, "unresolved");
  assert.equal(result.reason, "conflicting-origin");
});
