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

const countIndexReads = (listings) => {
  let reads = 0;
  const proxy = new Proxy(listings, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        reads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, getReads: () => reads };
};

test("traverses supplied listings once for many singleton groups", () => {
  const count = 300;
  const listings = Array.from({ length: count }, (_, index) =>
    item("catalog", `item-${String(index).padStart(4, "0")}`, {
      repo: `github.com/org-${index}/skills`,
      path: `skills/s-${index}`,
    }),
  );
  const merged = mergeListings(listings);
  assert.equal(merged.length, count);

  const { proxy, getReads } = countIndexReads(listings);
  const witnessed = explainListingMergeWitnesses(proxy, merged);

  assert.equal(witnessed.length, count);
  assert.equal(getReads(), count);
  for (const group of witnessed) {
    assert.equal(group.witnesses.length, 1);
    assert.deepEqual(group.witnesses[0].evidence, []);
    assert.deepEqual(group.witnesses[0].connectedThrough, []);
  }
});

test("matches hand-worked witnesses for independent folders and a shared content match", () => {
  const independents = Array.from({ length: 20 }, (_, index) =>
    item("dir", `solo-${String(index).padStart(2, "0")}`, {
      repo: `github.com/solo-${index}/repo`,
      path: `p/${index}`,
    }),
  );
  const origin = item("alpha", "origin", {
    repo: "github.com/example/skills",
    path: "skills/one",
  });
  const bridge = item("beta", "bridge", {
    repo: "github.com/example/skills",
    path: "skills/one",
    contentHash: "shared-hash",
  });
  const tail = item("gamma", "tail", {
    contentHash: "shared-hash",
  });

  const listings = [...independents, origin, bridge, tail];
  const merged = mergeListings(listings);
  const witnessed = explainListingMergeWitnesses(listings, merged);

  assert.equal(witnessed.length, independents.length + 1);

  const sharedGroup = witnessed.find((group) => group.witnesses.length === 3);
  assert.ok(sharedGroup);
  assert.deepEqual(sharedGroup.origin, {
    repo: "github.com/example/skills",
    path: "skills/one",
  });
  assert.deepEqual(sharedGroup.witnesses, [
    {
      listing: origin,
      evidence: [{ listingUrl: bridge.listingUrl, kind: "repository-folder" }],
      connectedThrough: [],
    },
    {
      listing: bridge,
      evidence: [
        { listingUrl: origin.listingUrl, kind: "repository-folder" },
        { listingUrl: tail.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [],
    },
    {
      listing: tail,
      evidence: [{ listingUrl: bridge.listingUrl, kind: "content-hash" }],
      connectedThrough: [bridge.listingUrl],
    },
  ]);

  for (const solo of independents) {
    const group = witnessed.find(
      (entry) =>
        entry.witnesses.length === 1 && entry.witnesses[0].listing === solo,
    );
    assert.ok(group);
    assert.deepEqual(group.witnesses[0].evidence, []);
    assert.deepEqual(group.witnesses[0].connectedThrough, []);
  }
});

test("preserves ambiguity and identity distinction between original and copy", () => {
  const repoA = item("alpha", "a", {
    repo: "github.com/a/skills",
    path: "skills/one",
    contentHash: "same",
  });
  const repoB = item("beta", "b", {
    repo: "github.com/b/skills",
    path: "skills/two",
    contentHash: "same",
  });
  const repoBCopy = { ...repoB };
  const repoLess = item("gamma", "c", { contentHash: "same" });

  const syntheticGroup = {
    id: "group-multi-origin",
    name: "skill",
    origin: { repo: "github.com/a/skills", path: "skills/one" },
    foundOn: ["alpha", "beta", "gamma"],
    listings: [repoA, repoBCopy, repoLess],
  };

  // repoBCopy is an equal-looking copy not present in listings: only repoA's
  // root counts toward repoRoots, so repoLess still links via content-hash.
  const [withCopyExcluded] = explainListingMergeWitnesses(
    [repoA, repoB, repoLess],
    [syntheticGroup],
  );
  assert.deepEqual(withCopyExcluded.witnesses, [
    {
      listing: repoA,
      evidence: [{ listingUrl: repoLess.listingUrl, kind: "content-hash" }],
      connectedThrough: [],
    },
    {
      listing: repoBCopy,
      evidence: [{ listingUrl: repoLess.listingUrl, kind: "content-hash" }],
      connectedThrough: [repoA.listingUrl, repoLess.listingUrl],
    },
    {
      listing: repoLess,
      evidence: [
        { listingUrl: repoA.listingUrl, kind: "content-hash" },
        { listingUrl: repoBCopy.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [repoA.listingUrl],
    },
  ]);

  // When repoBCopy itself is supplied in listings, both repo roots count, so
  // content-hash links involving the repo-less listing are withheld.
  const [withCopyIncluded] = explainListingMergeWitnesses(
    [repoA, repoBCopy, repoLess],
    [syntheticGroup],
  );
  assert.deepEqual(withCopyIncluded.witnesses, [
    {
      listing: repoA,
      evidence: [],
      connectedThrough: [],
    },
    {
      listing: repoBCopy,
      evidence: [],
      connectedThrough: [],
    },
    {
      listing: repoLess,
      evidence: [],
      connectedThrough: [],
    },
  ]);
});

test("handles repeated references without self-evidence or duplicate roots", () => {
  const shared = item("alpha", "shared", {
    repo: "github.com/example/skills",
    path: "skills/one",
    contentHash: "hash-r",
  });
  const repoLess = item("gamma", "repoless", {
    contentHash: "hash-r",
  });

  const listings = [shared, shared, repoLess];
  const merged = mergeListings(listings);
  const [group] = explainListingMergeWitnesses(listings, merged);

  assert.equal(group.witnesses.length, 3);
  assert.deepEqual(group.witnesses, [
    {
      listing: shared,
      evidence: [
        { listingUrl: repoLess.listingUrl, kind: "content-hash" },
        { listingUrl: repoLess.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [],
    },
    {
      listing: shared,
      evidence: [
        { listingUrl: repoLess.listingUrl, kind: "content-hash" },
        { listingUrl: repoLess.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [],
    },
    {
      listing: repoLess,
      evidence: [
        { listingUrl: shared.listingUrl, kind: "content-hash" },
        { listingUrl: shared.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [shared.listingUrl],
    },
  ]);
});

test("handles repo-less groups and preserves route order with multiple origins", () => {
  const soloA = item("alpha", "a", { contentHash: "h-solo" });
  const soloB = item("beta", "b", { contentHash: "h-solo" });
  const [repoLessGroup] = explainListingMergeWitnesses(
    [soloA, soloB],
    mergeListings([soloA, soloB]),
  );
  assert.equal(repoLessGroup.origin, null);
  assert.deepEqual(repoLessGroup.witnesses, [
    {
      listing: soloA,
      evidence: [{ listingUrl: soloB.listingUrl, kind: "content-hash" }],
      connectedThrough: [],
    },
    {
      listing: soloB,
      evidence: [{ listingUrl: soloA.listingUrl, kind: "content-hash" }],
      connectedThrough: [],
    },
  ]);

  const anchorFirst = item("alpha", "anchor-1", {
    repo: "github.com/example/skills",
    path: "skills/one",
    contentHash: "h-multi",
  });
  const anchorSecond = item("beta", "anchor-2", {
    repo: "github.com/EXAMPLE/skills",
    path: "skills/two",
    contentHash: "h-multi",
  });
  const leaf = item("gamma", "leaf", {
    contentHash: "h-multi",
  });

  const multiAnchorGroup = {
    id: "group-two-anchors",
    name: "skill",
    origin: { repo: "github.com/example/skills" },
    foundOn: ["alpha", "beta", "gamma"],
    listings: [anchorFirst, anchorSecond, leaf],
  };

  const [witnessed] = explainListingMergeWitnesses(
    [anchorFirst, anchorSecond, leaf],
    [multiAnchorGroup],
  );
  assert.deepEqual(witnessed.witnesses, [
    {
      listing: anchorFirst,
      evidence: [{ listingUrl: leaf.listingUrl, kind: "content-hash" }],
      connectedThrough: [],
    },
    {
      listing: anchorSecond,
      evidence: [{ listingUrl: leaf.listingUrl, kind: "content-hash" }],
      connectedThrough: [],
    },
    {
      listing: leaf,
      evidence: [
        { listingUrl: anchorFirst.listingUrl, kind: "content-hash" },
        { listingUrl: anchorSecond.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [anchorFirst.listingUrl],
    },
  ]);
});
