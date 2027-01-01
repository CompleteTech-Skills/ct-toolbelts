import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  collectAlternateNameProvenance,
  describeAlternateNameProvenance,
} from "../packages/core/src/merge-alternate-name-provenance.ts";
import {
  collectAliasListingPairs,
  describeAliasListingPairs,
} from "../packages/core/src/merge-alias-listing-pairs.ts";

const SHARED_REPO = "github.com/example-org/skills";
const SHARED_PATH = "skills/audit-check";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${encodeURIComponent(name)}`,
    ...overrides,
  };
}

function assertDeepFrozen(value, seen = new Set()) {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true);
  for (const child of Object.values(value)) {
    assertDeepFrozen(child, seen);
  }
}

/**
 * Reconstruct expected exact (name, source, listingUrl) multiplicities from
 * merged.listings and assert the companion output matches without inventing
 * combinations and while preserving describeAlternateNameProvenance fields.
 */
function assertReconstructsExactMultiplicities(mergedResults, breakdown) {
  const base = collectAlternateNameProvenance(mergedResults);
  assert.equal(breakdown.length, mergedResults.length);
  assert.equal(breakdown.length, base.length);

  for (let i = 0; i < mergedResults.length; i += 1) {
    const merged = mergedResults[i];
    const provenance = base[i];
    const entry = breakdown[i];

    assert.equal(entry.id, provenance.id);
    assert.equal(entry.name, provenance.name);
    assert.deepEqual(entry.origin, provenance.origin);
    assert.deepEqual(entry.foundOn, provenance.foundOn);
    assert.equal(entry.names.length, provenance.names.length);

    const expectedTotal = new Map();
    for (const row of merged.listings) {
      const k = JSON.stringify([row.name, row.source, row.listingUrl]);
      expectedTotal.set(k, (expectedTotal.get(k) ?? 0) + 1);
    }

    const actualTotal = new Map();
    for (let j = 0; j < entry.names.length; j += 1) {
      const nameEntry = entry.names[j];
      const baseEntry = provenance.names[j];

      assert.equal(nameEntry.name, baseEntry.name);
      assert.equal(nameEntry.isCanonical, baseEntry.isCanonical);
      assert.deepEqual(nameEntry.sources, baseEntry.sources);
      assert.equal(nameEntry.listingCount, baseEntry.listingCount);
      assert.deepEqual(nameEntry.listingUrls, baseEntry.listingUrls);

      const pairCountSum = nameEntry.listingPairs.reduce(
        (sum, pair) => sum + pair.count,
        0,
      );
      assert.equal(pairCountSum, nameEntry.listingCount);

      const pairSources = [
        ...new Set(nameEntry.listingPairs.map((pair) => pair.source)),
      ].sort(compare);
      const pairUrls = [
        ...new Set(nameEntry.listingPairs.map((pair) => pair.listingUrl)),
      ].sort(compare);
      assert.deepEqual(pairSources, nameEntry.sources);
      assert.deepEqual(pairUrls, nameEntry.listingUrls);

      for (const pair of nameEntry.listingPairs) {
        const k = JSON.stringify([
          nameEntry.name,
          pair.source,
          pair.listingUrl,
        ]);
        assert.ok(!actualTotal.has(k), `duplicate pair emitted for ${k}`);
        actualTotal.set(k, pair.count);
      }
    }

    assert.deepEqual(
      [...actualTotal.entries()].sort(([a], [b]) => compare(a, b)),
      [...expectedTotal.entries()].sort(([a], [b]) => compare(a, b)),
    );
  }
}

test("multiple sites using the same alias do not invent cross-product pairs", () => {
  const input = [
    listing("alpha", "Shared Alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://alpha.example/alias-a",
    }),
    listing("beta", "Shared Alias", {
      repo: SHARED_REPO.toUpperCase(),
      path: SHARED_PATH,
      listingUrl: "https://beta.example/alias-b",
    }),
    listing("gamma", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://gamma.example/audit-check",
    }),
  ];
  const merged = mergeListings(input);
  const snapshot = structuredClone(merged);
  const result = collectAliasListingPairs(merged);

  assert.equal(merged.length, 1);
  assert.deepEqual(merged, snapshot);
  assertDeepFrozen(result);
  assertReconstructsExactMultiplicities(merged, result);

  const sharedAlias = result[0].names.find(
    (item) => item.name === "Shared Alias",
  );
  assert.deepEqual(sharedAlias, {
    name: "Shared Alias",
    isCanonical: true,
    sources: ["alpha", "beta"],
    listingCount: 2,
    listingUrls: [
      "https://alpha.example/alias-a",
      "https://beta.example/alias-b",
    ],
    listingPairs: [
      {
        source: "alpha",
        listingUrl: "https://alpha.example/alias-a",
        count: 1,
      },
      {
        source: "beta",
        listingUrl: "https://beta.example/alias-b",
        count: 1,
      },
    ],
  });

  // Verify input reversal yields identical pairs and counts.
  const reversed = collectAliasListingPairs(
    mergeListings([...input].reverse()),
  );
  assert.deepEqual(reversed, result);

  assert.throws(() => {
    result[0].names[0].listingPairs.push({
      source: "alpha",
      listingUrl: "https://beta.example/alias-b",
      count: 1,
    });
  }, TypeError);
  assert.throws(() => {
    result[0].names[0].listingPairs[0].count = 99;
  }, TypeError);
});

test("one site contributing two addresses keeps both pairs under that source", () => {
  const input = [
    listing("catalog", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://catalog.example/v1/audit-check",
    }),
    listing("catalog", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://catalog.example/v2/audit-check",
    }),
    listing("mirror", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://mirror.example/audit-check",
    }),
  ];
  const merged = mergeListings(input);
  const result = collectAliasListingPairs(merged);

  assert.equal(merged.length, 1);
  assertReconstructsExactMultiplicities(merged, result);
  assert.deepEqual(result[0].names[0].listingPairs, [
    {
      source: "catalog",
      listingUrl: "https://catalog.example/v1/audit-check",
      count: 1,
    },
    {
      source: "catalog",
      listingUrl: "https://catalog.example/v2/audit-check",
      count: 1,
    },
    {
      source: "mirror",
      listingUrl: "https://mirror.example/audit-check",
      count: 1,
    },
  ]);

  assert.deepEqual(
    collectAliasListingPairs(mergeListings([...input].reverse())),
    result,
  );
});

test("two sites pointing at one address keep separate source pairs", () => {
  const sharedUrl = "https://registry.example/skills/audit-check";
  const input = [
    listing("alpha", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: sharedUrl,
    }),
    listing("beta", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: sharedUrl,
    }),
  ];
  const merged = mergeListings(input);
  const result = collectAliasListingPairs(merged);

  assert.equal(merged.length, 1);
  assertReconstructsExactMultiplicities(merged, result);
  assert.deepEqual(result[0].names[0].listingUrls, [sharedUrl]);
  assert.deepEqual(result[0].names[0].sources, ["alpha", "beta"]);
  assert.deepEqual(result[0].names[0].listingPairs, [
    { source: "alpha", listingUrl: sharedUrl, count: 1 },
    { source: "beta", listingUrl: sharedUrl, count: 1 },
  ]);

  assert.deepEqual(
    collectAliasListingPairs(mergeListings([...input].reverse())),
    result,
  );
});

test("repeated pages increment only the matching source and URL pair counts", () => {
  const alphaPage1 = listing("alpha", "audit-check", {
    repo: SHARED_REPO,
    path: SHARED_PATH,
    listingUrl: "https://alpha.example/page-1/audit-check",
  });
  const betaPage = listing("beta", "audit-check", {
    repo: SHARED_REPO,
    path: SHARED_PATH,
    listingUrl: "https://beta.example/audit-check",
  });
  const input = [
    alphaPage1,
    { ...alphaPage1 },
    listing("alpha", "audit-check", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "https://alpha.example/page-2/audit-check",
    }),
    betaPage,
    { ...betaPage },
    { ...betaPage },
  ];
  const merged = mergeListings(input);
  const result = collectAliasListingPairs(merged);

  assert.equal(merged.length, 1);
  assertReconstructsExactMultiplicities(merged, result);
  assert.deepEqual(result[0].names[0].listingPairs, [
    {
      source: "alpha",
      listingUrl: "https://alpha.example/page-1/audit-check",
      count: 2,
    },
    {
      source: "alpha",
      listingUrl: "https://alpha.example/page-2/audit-check",
      count: 1,
    },
    {
      source: "beta",
      listingUrl: "https://beta.example/audit-check",
      count: 3,
    },
  ]);

  assert.deepEqual(
    collectAliasListingPairs(mergeListings([...input].reverse())),
    result,
  );
});

test("alternate spellings attached to different folders stay separate", () => {
  const input = [
    listing("alpha", "common-alias", {
      repo: "github.com/org-a/skills",
      path: "skills/one",
      listingUrl: "https://alpha.example/org-a",
    }),
    listing("beta", "common-alias", {
      repo: "github.com/org-a/skills",
      path: "skills/one",
      listingUrl: "https://beta.example/org-a",
    }),
    listing("gamma", "common-alias", {
      repo: "github.com/org-b/skills",
      path: "skills/two",
      listingUrl: "https://gamma.example/org-b",
    }),
    listing("delta", "common-alias", {
      repo: "github.com/org-b/skills",
      path: "skills/two",
      listingUrl: "https://delta.example/org-b",
    }),
  ];
  const merged = mergeListings(input);
  const result = collectAliasListingPairs(merged);

  assert.equal(merged.length, 2);
  assertReconstructsExactMultiplicities(merged, result);

  const first = result.find(
    (item) => item.origin?.repo === "github.com/org-a/skills",
  );
  const second = result.find(
    (item) => item.origin?.repo === "github.com/org-b/skills",
  );
  assert.ok(first);
  assert.ok(second);
  assert.deepEqual(first.names[0].listingPairs, [
    { source: "alpha", listingUrl: "https://alpha.example/org-a", count: 1 },
    { source: "beta", listingUrl: "https://beta.example/org-a", count: 1 },
  ]);
  assert.deepEqual(second.names[0].listingPairs, [
    { source: "delta", listingUrl: "https://delta.example/org-b", count: 1 },
    { source: "gamma", listingUrl: "https://gamma.example/org-b", count: 1 },
  ]);

  assert.deepEqual(
    collectAliasListingPairs(mergeListings([...input].reverse())),
    result,
  );
});

test("preserves unresolved null origins and canonical selection", () => {
  const input = [
    listing("site-b", "Beta Name", {
      contentHash: "sha256:0123456789abcdef",
      listingUrl: "https://site-b.example/beta",
    }),
    listing("site-a", "alpha-name", {
      contentHash: "sha256:0123456789abcdef",
      listingUrl: "https://site-a.example/alpha",
    }),
    listing("site-c", "Beta Name", {
      contentHash: "sha256:0123456789abcdef",
      listingUrl: "https://site-c.example/beta",
    }),
  ];
  const merged = mergeListings(input);
  const result = collectAliasListingPairs(merged);
  const base = describeAlternateNameProvenance(merged[0]);

  assert.equal(result[0].origin, null);
  assert.equal(result[0].name, base.name);
  assert.equal(result[0].id, base.id);
  assertDeepFrozen(result);
  assertReconstructsExactMultiplicities(merged, result);
  assert.deepEqual(
    collectAliasListingPairs(mergeListings([...input].reverse())),
    result,
  );
});

test("describeAliasListingPairs handles unsorted manual input and empty collections", () => {
  assert.deepEqual(collectAliasListingPairs([]), []);

  const manual = {
    id: "listing-manual",
    name: "primary",
    origin: { repo: SHARED_REPO },
    foundOn: ["zeta", "alpha", "alpha"],
    listings: [
      listing("zeta", "alias", { listingUrl: "https://zeta.example/2" }),
      listing("alpha", "alias", { listingUrl: "https://alpha.example/2" }),
      listing("alpha", "alias", { listingUrl: "https://alpha.example/1" }),
      listing("alpha", "alias", { listingUrl: "https://alpha.example/1" }),
      listing("zeta", "primary", { listingUrl: "https://zeta.example/p" }),
    ],
  };
  const result = describeAliasListingPairs(manual);

  assertDeepFrozen(result);
  assertReconstructsExactMultiplicities([manual], [result]);
  assert.deepEqual(result.names[0].listingPairs, [
    { source: "alpha", listingUrl: "https://alpha.example/1", count: 2 },
    { source: "alpha", listingUrl: "https://alpha.example/2", count: 1 },
    { source: "zeta", listingUrl: "https://zeta.example/2", count: 1 },
  ]);
});

test("delimiter characters in source or listingUrl never collide as pair keys", () => {
  const input = [
    listing("a:b", "alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "c",
    }),
    listing("a", "alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "b:c",
    }),
    listing("a\0b", "alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "c",
    }),
    listing("a", "alias", {
      repo: SHARED_REPO,
      path: SHARED_PATH,
      listingUrl: "b\0c",
    }),
  ];
  const merged = mergeListings(input);
  const result = collectAliasListingPairs(merged);

  assert.equal(merged.length, 1);
  assertReconstructsExactMultiplicities(merged, result);
  assert.equal(result[0].names[0].listingPairs.length, 4);
});
