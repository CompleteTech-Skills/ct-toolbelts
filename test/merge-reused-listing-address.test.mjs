import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeReusedListingAddresses,
  reusedListingAddressKey,
} from "../packages/core/src/merge-reused-listing-address.ts";

const listing = (source, listingUrl, name, overrides = {}) => ({
  source,
  listingUrl,
  name,
  ...overrides,
});

test("finds one source address reused for two known folders", () => {
  const source = "catalog";
  const listingUrl = "https://catalog.example/skills/shared";
  const results = mergeReusedListingAddresses([
    listing(source, listingUrl, "first", {
      repo: "github.com/team/toolbox",
      path: "skills/first",
    }),
    listing(source, listingUrl, "second", {
      repo: "github.com/team/toolbox",
      path: "skills/second",
    }),
  ]);

  const address = results.get(reusedListingAddressKey(source, listingUrl));
  assert.ok(address);
  assert.equal(address.status, "confirmed-differences");
  assert.equal(address.results.length, 2);
  assert.deepEqual(
    address.results.map((result) => result.folders),
    [
      [{ repo: "github.com/team/toolbox", path: "skills/first" }],
      [{ repo: "github.com/team/toolbox", path: "skills/second" }],
    ],
  );
});

test("keys identical URLs by exact source as well as URL", () => {
  const url = "https://catalog.example/item";
  const results = mergeReusedListingAddresses([
    listing("alpha", url, "alpha", {
      repo: "github.com/team/skills",
      path: "alpha",
    }),
    listing("beta", url, "beta", {
      repo: "github.com/team/skills",
      path: "beta",
    }),
  ]);

  assert.equal(results.size, 0);
  assert.notEqual(
    reusedListingAddressKey("alpha", url),
    reusedListingAddressKey("beta", url),
  );
});

test("keeps names and folder observations for aliases within one merged result", () => {
  const url = "https://catalog.example/page";
  const results = mergeReusedListingAddresses([
    listing("catalog", url, "short-name", {
      repo: "github.com/team/skills",
      path: "skills/shared",
    }),
    listing("catalog", url, "display alias", {
      repo: "github.com/team/skills",
      path: "skills/shared",
    }),
    listing("catalog", url, "second result", {
      repo: "github.com/team/skills",
      path: "skills/second",
    }),
  ]);

  const address = results.get(reusedListingAddressKey("catalog", url));
  assert.ok(address);
  assert.equal(address.results.length, 2);
  assert.deepEqual(address.results[0].names, ["display alias", "short-name"]);
  assert.deepEqual(address.results[0].folders, [
    { repo: "github.com/team/skills", path: "skills/shared" },
  ]);
});

test("reports unresolved reuse without inventing a difference", () => {
  const url = "https://catalog.example/ambiguous";
  const results = mergeReusedListingAddresses([
    listing("catalog", url, "first", {
      repo: "github.com/team/skills",
    }),
    listing("catalog", url, "second"),
  ]);

  const address = results.get(reusedListingAddressKey("catalog", url));
  assert.ok(address);
  assert.equal(address.status, "unresolved");
  assert.equal(address.results.length, 2);
});

test("compares resolved folders from every listing in each merged result", () => {
  const shared = "https://catalog.example/shared";
  const rows = [
    listing("catalog", shared, "a", { repo: "github.com/team/skills" }),
    listing("catalog", shared, "b", { repo: "github.com/team/skills" }),
    listing("secondary", "https://secondary.example/a", "a", {
      repo: "github.com/team/skills",
      path: "a",
    }),
    listing("secondary", "https://secondary.example/b", "b", {
      repo: "github.com/team/skills",
      path: "b",
    }),
  ];

  const address = mergeReusedListingAddresses(rows).get(
    reusedListingAddressKey("catalog", shared),
  );
  assert.ok(address);
  assert.equal(address.status, "confirmed-differences");
  assert.deepEqual(
    address.results.map((result) => result.folders),
    [
      [{ repo: "github.com/team/skills", path: "a" }],
      [{ repo: "github.com/team/skills", path: "b" }],
    ],
  );
});

test("deduplicates a repeated page and is deterministic after input reversal", () => {
  const rows = [
    listing("catalog", "https://catalog.example/reused", "one", {
      repo: "github.com/team/skills",
      path: "skills/one",
    }),
    listing("catalog", "https://catalog.example/reused", "two", {
      repo: "github.com/team/skills",
      path: "skills/two",
    }),
    listing("catalog", "https://catalog.example/ordinary", "ordinary", {
      repo: "github.com/team/skills",
      path: "skills/ordinary",
    }),
  ];
  const repeatedPage = [...rows, structuredClone(rows[0])];
  const baseline = [...mergeReusedListingAddresses(repeatedPage)];
  const reversed = [
    ...mergeReusedListingAddresses([...repeatedPage].reverse()),
  ];

  assert.deepEqual(reversed, baseline);
  const reused = baseline.find(([, entry]) => entry.results.length === 2);
  assert.ok(reused);
  assert.equal(reused[1].status, "confirmed-differences");
  assert.deepEqual(reused[1].results[0].names, ["one"]);
  assert.equal(reused[1].results[0].folders.length, 1);
});
