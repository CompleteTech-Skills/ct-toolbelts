import test from "node:test";
import assert from "node:assert/strict";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const HEX_LOWER =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const HEX_UPPER = HEX_LOWER.toUpperCase();
const HEX_MIXED =
  "0123456789AbCdEf0123456789aBcDeF0123456789AbCdEf0123456789aBcDeF";
const HEX_NEAR_LAST =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdee";
const HEX_NEAR_FIRST =
  "1123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF";

function normalize(raw) {
  const normalized = checkListing({
    scores: [],
    ...raw,
  });
  assert.ok(normalized, `expected valid listing for ${raw.source}`);
  return normalized;
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    for (const perm of permutations(rest)) {
      out.push([items[i], ...perm]);
    }
  }
  return out;
}

function sameMembership(group) {
  return group.listings.map((item) => item.source);
}

test("merges equivalent hex content hashes across three sites in all orders and case assignments", () => {
  const caseOrders = [
    [HEX_LOWER, HEX_UPPER, HEX_MIXED],
    [HEX_UPPER, HEX_MIXED, HEX_LOWER],
    [HEX_MIXED, HEX_LOWER, HEX_UPPER],
  ];

  for (const [knownHash, hiddenHashA, hiddenHashB] of caseOrders) {
    const known = normalize({
      source: "gamma",
      name: "zeta-name",
      listingUrl: "https://gamma.example/skills/a",
      repo: "github.com/example-org/skills",
      path: "skills/a",
      contentHash: knownHash,
    });
    const hiddenA = normalize({
      source: "alpha",
      name: "alpha-name",
      listingUrl: "https://alpha.example/skills/a",
      contentHash: hiddenHashA,
    });
    const hiddenB = normalize({
      source: "beta",
      name: "beta-name",
      listingUrl: "https://beta.example/skills/a",
      contentHash: hiddenHashB,
    });

    assert.equal(known.contentHash, knownHash);
    assert.equal(hiddenA.contentHash, hiddenHashA);
    assert.equal(hiddenB.contentHash, hiddenHashB);

    const baseInput = [known, hiddenA, hiddenB];
    const baseline = mergeListings(baseInput);
    assert.equal(baseline.length, 1);
    assert.deepEqual(baseline[0].foundOn, ["alpha", "beta", "gamma"]);
    assert.deepEqual(baseline[0].origin, {
      repo: "github.com/example-org/skills",
      path: "skills/a",
    });
    assert.equal(baseline[0].name, "alpha-name");
    assert.deepEqual(sameMembership(baseline[0]), ["alpha", "beta", "gamma"]);

    const expectedBySource = new Map([
      ["alpha", hiddenA],
      ["beta", hiddenB],
      ["gamma", known],
    ]);
    for (const item of baseline[0].listings) {
      const original = expectedBySource.get(item.source);
      assert.equal(item, original);
      assert.equal(item.contentHash, original.contentHash);
    }

    for (const perm of permutations(baseInput)) {
      const snapshot = structuredClone(perm);
      const result = mergeListings(perm);
      assert.deepEqual(perm, snapshot);
      assert.deepEqual(result, baseline);
      assert.equal(result[0].id, baseline[0].id);
      assert.equal(result[0].name, baseline[0].name);
      for (let i = 0; i < result[0].listings.length; i += 1) {
        assert.equal(
          result[0].listings[i],
          expectedBySource.get(result[0].listings[i].source),
        );
      }
    }
  }
});

test("merges two repo-less copies with equivalent hex hashes across cases and orders", () => {
  const first = normalize({
    source: "site-b",
    name: "copy-b",
    listingUrl: "https://site-b.example/skill",
    contentHash: HEX_UPPER,
  });
  const second = normalize({
    source: "site-a",
    name: "copy-a",
    listingUrl: "https://site-a.example/skill",
    contentHash: HEX_LOWER,
  });
  assert.equal(first.contentHash, HEX_UPPER);
  assert.equal(second.contentHash, HEX_LOWER);

  const forward = mergeListings([first, second]);
  const reverse = mergeListings([second, first]);
  assert.equal(forward.length, 1);
  assert.equal(forward[0].origin, null);
  assert.deepEqual(forward[0].foundOn, ["site-a", "site-b"]);
  assert.equal(forward[0].name, "copy-a");
  assert.deepEqual(forward, reverse);
  assert.equal(forward[0].listings[0], second);
  assert.equal(forward[0].listings[1], first);
  assert.equal(forward[0].listings[0].contentHash, HEX_LOWER);
  assert.equal(forward[0].listings[1].contentHash, HEX_UPPER);
});

test("keeps repo-less listing separate when two folders share equivalent hex content", () => {
  const folderOne = normalize({
    source: "site-a",
    name: "same-skill",
    listingUrl: "https://site-a.example/one",
    repo: "github.com/example-org/skills",
    path: "skills/one",
    contentHash: HEX_LOWER,
  });
  const folderTwo = normalize({
    source: "site-b",
    name: "same-skill",
    listingUrl: "https://site-b.example/two",
    repo: "github.com/example-org/skills",
    path: "skills/two",
    contentHash: HEX_UPPER,
  });
  const hidden = normalize({
    source: "site-c",
    name: "same-skill",
    listingUrl: "https://site-c.example/hidden",
    contentHash: HEX_MIXED,
  });

  const input = [folderOne, folderTwo, hidden];
  const baseline = mergeListings(input);
  assert.equal(baseline.length, 3);
  assert.deepEqual(
    baseline.map((group) => [group.foundOn, group.origin]),
    [
      [
        ["site-a"],
        { repo: "github.com/example-org/skills", path: "skills/one" },
      ],
      [
        ["site-b"],
        { repo: "github.com/example-org/skills", path: "skills/two" },
      ],
      [["site-c"], null],
    ],
  );
  assert.equal(baseline[0].listings[0], folderOne);
  assert.equal(baseline[1].listings[0], folderTwo);
  assert.equal(baseline[2].listings[0], hidden);

  for (const perm of permutations(input)) {
    assert.deepEqual(mergeListings(perm), baseline);
  }
});

test("keeps near matches differing by one hex digit separate even with same name", () => {
  const known = normalize({
    source: "known",
    name: "shared-name",
    listingUrl: "https://known.example/skill",
    repo: "github.com/example-org/skills",
    path: "skills/a",
    contentHash: HEX_LOWER,
  });
  const nearLast = normalize({
    source: "near-last",
    name: "shared-name",
    listingUrl: "https://near-last.example/skill",
    contentHash: HEX_NEAR_LAST.toUpperCase(),
  });
  const nearFirst = normalize({
    source: "near-first",
    name: "shared-name",
    listingUrl: "https://near-first.example/skill",
    contentHash: HEX_NEAR_FIRST,
  });
  const exactMixed = normalize({
    source: "exact-mixed",
    name: "shared-name",
    listingUrl: "https://exact-mixed.example/skill",
    contentHash: HEX_MIXED,
  });

  const input = [known, nearLast, nearFirst, exactMixed];
  const baseline = mergeListings(input);
  assert.equal(baseline.length, 3);
  assert.deepEqual(
    baseline.map((group) => [group.foundOn, group.origin]),
    [
      [
        ["exact-mixed", "known"],
        { repo: "github.com/example-org/skills", path: "skills/a" },
      ],
      [["near-first"], null],
      [["near-last"], null],
    ],
  );
  for (const perm of permutations(input)) {
    assert.deepEqual(mergeListings(perm), baseline);
  }
});

test("preserves case sensitivity for opaque non-hex labels and drops invalid hashes in connector", () => {
  // Connector contract drops non-64-hex contentHash values, so they never merge.
  const droppedA = normalize({
    source: "site-a",
    name: "same-name",
    listingUrl: "https://site-a.example/skill",
    contentHash: "opaque-abc",
  });
  const droppedB = normalize({
    source: "site-b",
    name: "same-name",
    listingUrl: "https://site-b.example/skill",
    contentHash: "opaque-ABC",
  });
  assert.equal(droppedA.contentHash, undefined);
  assert.equal(droppedB.contentHash, undefined);
  assert.equal(mergeListings([droppedA, droppedB]).length, 2);

  // Direct mergeListings calls treat opaque labels and non-64-char hex as case-sensitive.
  const shortHexLower = HEX_LOWER.slice(0, 63);
  const shortHexUpper = shortHexLower.toUpperCase();
  const opaqueInput = [
    {
      source: "known-opaque",
      name: "shared",
      listingUrl: "https://known-opaque.example/skill",
      repo: "github.com/example-org/skills",
      path: "skills/opaque",
      contentHash: "OpaqueLabel-a",
    },
    {
      source: "hidden-opaque-diff-case",
      name: "shared",
      listingUrl: "https://hidden-opaque.example/skill",
      contentHash: "opaquelabel-A",
    },
    {
      source: "hidden-short-lower",
      name: "shared",
      listingUrl: "https://short-lower.example/skill",
      contentHash: shortHexLower,
    },
    {
      source: "hidden-short-upper",
      name: "shared",
      listingUrl: "https://short-upper.example/skill",
      contentHash: shortHexUpper,
    },
  ];
  const opaqueResult = mergeListings(opaqueInput);
  assert.equal(opaqueResult.length, 4);
  assert.deepEqual(opaqueResult, mergeListings([...opaqueInput].reverse()));

  // Identical-case opaque labels still match.
  const exactOpaque = mergeListings([
    opaqueInput[0],
    {
      source: "hidden-opaque-same-case",
      name: "shared",
      listingUrl: "https://same-opaque.example/skill",
      contentHash: "OpaqueLabel-a",
    },
  ]);
  assert.equal(exactOpaque.length, 1);
});

test("keeps provenance from the known repo even when a repo-less hex match carries its own path", () => {
  const known = normalize({
    source: "origin-site",
    name: "skill",
    listingUrl: "https://origin-site.example/skill",
    repo: "github.com/example-org/skills",
    path: "skills/real",
    contentHash: HEX_LOWER,
  });
  const hidden = normalize({
    source: "mirror-site",
    name: "skill",
    listingUrl: "https://mirror-site.example/skill",
    path: "bundled/copy",
    contentHash: HEX_UPPER,
  });
  const result = mergeListings([hidden, known]);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].origin, {
    repo: "github.com/example-org/skills",
    path: "skills/real",
  });
  const mirrorRecord = result[0].listings.find(
    (item) => item.source === "mirror-site",
  );
  assert.equal(mirrorRecord, hidden);
  assert.equal(mirrorRecord.path, "bundled/copy");
  assert.equal(mirrorRecord.contentHash, HEX_UPPER);
});
