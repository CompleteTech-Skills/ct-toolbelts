import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";

const item = (source, id, extra = {}) => ({
  source,
  name: "skill",
  listingUrl: `https://${source}.example/listings/${id}`,
  ...extra,
});

const explain = (input) =>
  explainListingMergeWitnesses(input, mergeListings(input));

test("reports a three-site chain and the indirect route to the displayed origin", () => {
  const input = [
    item("alpha", "origin", {
      repo: "github.com/example/skills",
      path: "skills/one",
    }),
    item("beta", "bridge", {
      repo: "github.com/example/skills",
      path: "skills/one",
      contentHash: "hash-a",
    }),
    item("gamma", "chain-end", { contentHash: "hash-a" }),
  ];
  const [group] = explain(input);
  assert.equal(group.witnesses.length, 3);
  assert.deepEqual(group.witnesses[2].connectedThrough, [input[1].listingUrl]);
  assert.equal(group.witnesses[2].evidence[0].kind, "content-hash");
});

test("keeps content-only groups without a known repository unresolved", () => {
  const input = [
    item("alpha", "a", { contentHash: "same" }),
    item("beta", "b", { contentHash: "same" }),
  ];
  const [group] = explain(input);
  assert.equal(group.origin, null);
  assert.equal(group.witnesses[0].evidence[0].kind, "content-hash");
  assert.deepEqual(group.witnesses[0].connectedThrough, []);
});

test("does not connect equal content that is ambiguous across repositories", () => {
  const input = [
    item("alpha", "a", {
      repo: "github.com/a/skills",
      path: "skill",
      contentHash: "same",
    }),
    item("beta", "b", {
      repo: "github.com/b/skills",
      path: "skill",
      contentHash: "same",
    }),
    item("gamma", "c", { contentHash: "same" }),
  ];
  const groups = explain(input);
  const contentOnly = groups.find((group) =>
    group.witnesses.some((w) => w.listing === input[2]),
  );
  assert.ok(contentOnly);
  assert.equal(contentOnly.witnesses.length, 1);
  assert.deepEqual(contentOnly.witnesses[0].evidence, []);
});

test("keeps same-name folders distinct and preserves separate URLs from one source", () => {
  const input = [
    item("catalog", "one-a", {
      repo: "github.com/example/skills",
      path: "one/skill",
    }),
    item("catalog", "one-b", {
      repo: "github.com/EXAMPLE/skills",
      path: "one/skill",
    }),
    item("other", "two", {
      repo: "github.com/example/skills",
      path: "two/skill",
    }),
  ];
  const groups = explain(input);
  assert.equal(groups.length, 2);
  const first = groups.find((group) => group.witnesses.length === 2);
  assert.ok(first);
  assert.deepEqual(
    first.witnesses.map((w) => w.listing.listingUrl),
    [input[0].listingUrl, input[1].listingUrl],
  );
  assert.equal(first.witnesses[0].evidence[0].kind, "repository-folder");
});

test("counts duplicate records of one folder once for pathless ref evidence", () => {
  const input = [
    item("alpha", "one", {
      repo: "github.com/example/skills",
      path: "skills/one",
    }),
    item("beta", "duplicate", {
      repo: "github.com/example/skills",
      path: "skills/one",
    }),
    item("gamma", "ref", {
      repo: "github.com/example/skills",
      refAndPath: "main/skills/one",
    }),
  ];
  const [group] = explain(input);
  const refWitness = group.witnesses.find(
    (witness) => witness.listing === input[2],
  );
  assert.ok(refWitness);
  assert.deepEqual(
    refWitness.evidence.map((evidence) => evidence.kind),
    ["repository-ref", "repository-ref"],
  );
});

test("matches a pathless ref to a root skill", () => {
  const input = [
    item("alpha", "root", {
      repo: "github.com/example/skills",
      path: ".",
    }),
    item("beta", "ref", {
      repo: "github.com/example/skills",
      refAndPath: "main",
    }),
  ];
  const [group] = explain(input);
  assert.equal(group.witnesses[1].evidence[0].kind, "repository-ref");
});
