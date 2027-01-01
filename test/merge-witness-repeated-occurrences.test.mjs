import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";
import { explainMergeLabelVersionCorrelation } from "../packages/core/src/merge-label-version-correlation.ts";

const repo = "github.com/example/skills";
const anchor = {
  source: "alpha",
  name: "audit",
  listingUrl: "https://alpha.example/audit",
  sourceVersion: "1.0",
  repo,
  path: "skills/audit",
};
const bridge = {
  source: "beta",
  name: "audit",
  listingUrl: "https://beta.example/audit",
  sourceVersion: "2.0",
  repo: repo.toUpperCase(),
  refAndPath: "release/stable/skills/audit",
  contentHash: "shared",
};
const mirror = {
  source: "gamma",
  name: "review",
  listingUrl: "https://gamma.example/review",
  contentHash: "shared",
};

function explain(input) {
  const merged = mergeListings(input);
  const groups = explainListingMergeWitnesses(input, merged);
  const correlations = explainMergeLabelVersionCorrelation(input, merged);
  assert.equal(groups.length, merged.length);
  assert.equal(correlations.length, merged.length);
  for (const [index, group] of merged.entries()) {
    const { witnesses } = groups[index];
    const correlation = correlations[index];
    assert.equal(groups[index].id, group.id);
    assert.equal(correlation.id, group.id);
    assert.deepEqual(correlation.foundOn, group.foundOn);
    assert.equal(witnesses.length, group.listings.length);
    assert.equal(correlation.witnesses.length, group.listings.length);
    for (const field of ["evidence", "connectedThrough"]) {
      const arrays = witnesses.map((witness) => witness[field]);
      assert.equal(new Set(arrays).size, witnesses.length, `shared ${field}`);
    }
    for (const [position, listing] of group.listings.entries()) {
      assert.equal(witnesses[position].listing, listing);
      const row = correlation.witnesses[position];
      assert.equal(row.listing, listing);
      assert.deepEqual(row, {
        ...witnesses[position],
        source: listing.source,
        listingUrl: listing.listingUrl,
        name: listing.name,
        sourceVersion: listing.sourceVersion ?? null,
      });
    }
  }
  return { groups, correlations };
}

function replay(input) {
  // Copy each occurrence separately so repeated references become distinct.
  const copies = input.map((listing) => ({ ...listing }));
  const expected = explain(copies);
  const result = explain(input);
  assert.deepEqual(result, expected);
  assert.deepEqual(explain(input.toReversed()), expected);
  assert.deepEqual(explain(copies.toReversed()), expected);
  return result.correlations;
}

const edge = (listing, kind) => ({ listingUrl: listing.listingUrl, kind });

test("each repeated anchor sees the other folder occurrence and each site once", () => {
  const origin = { ...anchor, contentHash: mirror.contentHash };
  const pathless = {
    source: "beta",
    name: "audit",
    listingUrl: bridge.listingUrl,
    repo,
  };
  const [group] = replay([origin, mirror, origin, pathless]);
  assert.deepEqual(group.foundOn, ["alpha", "beta", "gamma"]);
  const [first, second, named, hidden] = group.witnesses;
  for (const witness of [first, second]) {
    assert.equal(witness.listing, origin);
    assert.deepEqual(witness.evidence, [
      edge(origin, "repository-folder"),
      edge(pathless, "repository-name"),
      edge(mirror, "content-hash"),
    ]);
    assert.deepEqual(witness.connectedThrough, []);
  }
  assert.deepEqual(named.evidence, [
    edge(origin, "repository-name"),
    edge(origin, "repository-name"),
  ]);
  assert.deepEqual(hidden.evidence, [
    edge(origin, "content-hash"),
    edge(origin, "content-hash"),
  ]);
  assert.deepEqual(hidden.connectedThrough, [origin.listingUrl]);
});

test("a repeated ref keeps both hops even when its address matches the anchor", () => {
  const ref = { ...bridge, listingUrl: anchor.listingUrl };
  const [group] = replay([ref, mirror, anchor, ref]);
  const [root, first, second, hidden] = group.witnesses;
  assert.deepEqual(root.evidence, [
    edge(ref, "repository-ref"),
    edge(ref, "repository-ref"),
  ]);
  for (const witness of [first, second]) {
    assert.equal(witness.listing, ref);
    assert.deepEqual(witness.evidence, [
      edge(anchor, "repository-ref"),
      edge(ref, "repository-ref"),
      edge(mirror, "content-hash"),
    ]);
    assert.deepEqual(witness.connectedThrough, [anchor.listingUrl]);
  }
  assert.deepEqual(hidden.evidence, [
    edge(ref, "content-hash"),
    edge(ref, "content-hash"),
  ]);
  assert.deepEqual(hidden.connectedThrough, [
    anchor.listingUrl,
    ref.listingUrl,
  ]);
});

test("withdrawing the ref leaves repeated content separate from both same-name folders", () => {
  const namesake = { ...anchor, source: "delta", path: "examples/audit" };
  const input = [mirror, anchor, bridge, namesake, mirror];
  const before = replay(input);
  assert.equal(before.length, 2);
  const [primary, other] = before;
  assert.deepEqual(primary.origin, { repo, path: anchor.path });
  assert.deepEqual(primary.foundOn, ["alpha", "beta", "gamma"]);
  assert.equal(primary.witnesses.length, 4);
  assert.deepEqual(other.origin, { repo, path: namesake.path });
  assert.deepEqual(other.foundOn, ["delta"]);
  assert.deepEqual(other.witnesses[0].evidence, []);
  for (const witness of primary.witnesses.slice(2)) {
    assert.deepEqual(witness.connectedThrough, [
      anchor.listingUrl,
      bridge.listingUrl,
    ]);
  }

  const after = replay(
    input.filter((listing) => listing.source !== bridge.source),
  );
  assert.equal(after.length, 3);
  assert.deepEqual(after[1], other);
  assert.deepEqual(after[0].foundOn, ["alpha"]);
  assert.deepEqual(after[0].witnesses[0].evidence, []);
  const content = after[2];
  assert.equal(content.origin, null);
  assert.deepEqual(content.foundOn, ["gamma"]);
  assert.equal(content.witnesses.length, 2);
  for (const witness of content.witnesses) {
    assert.deepEqual(witness.evidence, [edge(mirror, "content-hash")]);
    assert.deepEqual(witness.connectedThrough, []);
  }
});
