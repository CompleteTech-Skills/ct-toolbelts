import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";
import { lookupMergedResultsByOriginFolder } from "../packages/core/src/merge-origin-evidence-index.ts";

const repo = "github.com/example/skills";
const item = (source, id, extra = {}) => ({
  source,
  name: "same-name",
  listingUrl: `https://${source}.example/${id}`,
  ...extra,
});

function lookup(input, folder) {
  const merged = mergeListings(input);
  const witnesses = explainListingMergeWitnesses(input, merged);
  return lookupMergedResultsByOriginFolder(merged, witnesses, folder);
}

test("indexes a three-site skill and keeps foundOn aligned with the merge", () => {
  const input = [
    item("alpha", "one", { repo, path: "skills/one" }),
    item("beta", "two", { repo, path: "skills/one" }),
    item("gamma", "three", { repo, path: "skills/one" }),
  ];
  const [result] = lookup(input, { repo, path: "skills/one" });
  assert.deepEqual(
    result.direct.map((entry) => entry.source),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(result.merged.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(result.origin.foundOn, result.merged.foundOn);
});

test("keeps same-name sibling folders in separate lookup results", () => {
  const input = [
    item("alpha", "one", { repo, path: "skills/one" }),
    item("beta", "two", { repo, path: "skills/two" }),
  ];
  const one = lookup(input, { repo, path: "skills/one" });
  const two = lookup(input, { repo, path: "skills/two" });
  assert.equal(one.length, 1);
  assert.equal(two.length, 1);
  assert.equal(one[0].merged.listings[0].path, "skills/one");
  assert.equal(two[0].merged.listings[0].path, "skills/two");
});

test("shows a content-only listing as indirect evidence of a known folder", () => {
  const input = [
    item("alpha", "origin", {
      repo,
      path: "skills/one",
      contentHash: "hash-one",
    }),
    item("beta", "hidden-origin", { contentHash: "hash-one" }),
  ];
  const [result] = lookup(input, { repo, path: "skills/one" });
  assert.deepEqual(
    result.indirect.map((entry) => entry.source),
    ["beta"],
  );
  assert.equal(result.indirect[0].evidence[0].kind, "content-hash");
  assert.equal(result.indirect[0].connectedThrough.length, 1);
  assert.equal(result.origin.status, "resolved");
});

test("shows shared-content candidates without assigning either candidate as origin", () => {
  const input = [
    item("alpha", "one", { repo, path: "skills/one", contentHash: "shared" }),
    item("beta", "two", { repo, path: "skills/two", contentHash: "shared" }),
    item("catalog", "hidden", { contentHash: "shared" }),
  ];
  const result = lookup(input, { repo, path: "skills/one" }).find(
    (entry) => entry.ambiguous.length > 0,
  );
  assert.ok(result);
  assert.equal(result.origin.status, "unresolved");
  assert.deepEqual(
    result.ambiguous.map((entry) => [entry.source, entry.listingUrl]),
    [["catalog", "https://catalog.example/hidden"]],
  );
});

test("retains source identity when listings reuse a URL and is permutation stable", () => {
  const input = [
    item("alpha", "shared", {
      listingUrl: "https://shared.example/item",
      repo,
      path: "skills/one",
    }),
    item("beta", "shared", {
      listingUrl: "https://shared.example/item",
      repo,
      path: "skills/one",
    }),
    item("gamma", "elsewhere", { repo, path: "skills/two" }),
  ];
  const expected = lookup(input, { repo, path: "skills/one" });
  const permuted = lookup([input[2], input[1], input[0]], {
    repo,
    path: "skills/one",
  });
  assert.deepEqual(permuted, expected);
  assert.deepEqual(
    expected[0].direct.map((entry) => [entry.source, entry.listingUrl]),
    [
      ["alpha", "https://shared.example/item"],
      ["beta", "https://shared.example/item"],
    ],
  );
  assert.deepEqual(expected[0].merged.foundOn, ["alpha", "beta"]);
});
