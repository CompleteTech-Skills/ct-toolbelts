import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  listingOriginSourceKey,
  listingOriginToSourceLookup,
} from "../packages/core/src/listing-origin-to-source-lookup.ts";

const listing = (source, listingUrl, name, overrides = {}) => ({
  source,
  listingUrl,
  name,
  ...overrides,
});

test("reverse lookup preserves shared skills, unrelated names, and page candidates", () => {
  const sharedUrl = "https://catalog.example/one-page";
  const shared = [
    listing("alpha", "https://alpha.example/shared", "shared", {
      repo: "github.com/team/skills",
      path: "skills/shared",
    }),
    listing("beta", "https://beta.example/shared", "shared", {
      repo: "github.com/team/skills",
      path: "skills/shared",
    }),
    listing("gamma", "https://gamma.example/shared", "shared", {
      repo: "github.com/team/skills",
      path: "skills/shared",
    }),
  ];
  const sameNameElsewhere = listing(
    "delta",
    "https://delta.example/shared",
    "shared",
    { repo: "github.com/other/skills", path: "skills/shared" },
  );
  const multiPath = [
    listing("catalog", sharedUrl, "shared", {
      repo: "github.com/team/catalog-skills",
      path: "first/shared",
    }),
    listing("catalog", sharedUrl, "shared", {
      repo: "github.com/team/catalog-skills",
      path: "second/shared",
    }),
  ];

  const merged = mergeListings([...shared, sameNameElsewhere, ...multiPath]);
  const lookup = listingOriginToSourceLookup(merged);
  const sharedEntry = lookup.get(
    listingOriginSourceKey("alpha", shared[0].listingUrl),
  );
  assert.ok(sharedEntry);
  assert.deepEqual(sharedEntry.candidates[0].origin, {
    status: "resolved",
    repo: "github.com/team/skills",
    path: "skills/shared",
    foundOn: ["alpha", "beta", "gamma"],
  });
  assert.deepEqual(sharedEntry.candidates[0].otherSources, ["beta", "gamma"]);

  const pageEntry = lookup.get(listingOriginSourceKey("catalog", sharedUrl));
  assert.ok(pageEntry);
  assert.equal(pageEntry.candidates.length, 2);
  assert.deepEqual(
    pageEntry.candidates.map((candidate) => candidate.origin.path),
    ["first/shared", "second/shared"],
  );
  assert.equal(
    new Set(pageEntry.candidates.map((candidate) => candidate.id)).size,
    2,
  );
  assert.equal(
    lookup.get(listingOriginSourceKey("delta", sameNameElsewhere.listingUrl))
      .candidates[0].origin.repo,
    "github.com/other/skills",
  );
});

test("content-only ambiguity stays explicitly unresolved in the reverse lookup", () => {
  const hash = "same-content";
  const hidden = listing("catalog", "https://catalog.example/hidden", "copy", {
    contentHash: hash,
  });
  const merged = mergeListings([
    listing("known-a", "https://a.example/copy", "copy", {
      repo: "github.com/a/skills",
      path: "copy",
      contentHash: hash,
    }),
    listing("known-b", "https://b.example/copy", "copy", {
      repo: "github.com/b/skills",
      path: "copy",
      contentHash: hash,
    }),
    hidden,
  ]);
  const lookup = listingOriginToSourceLookup(merged);
  const entry = lookup.get(
    listingOriginSourceKey("catalog", hidden.listingUrl),
  );
  assert.ok(entry);
  assert.equal(entry.candidates.length, 1);
  assert.deepEqual(entry.candidates[0].origin, {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog"],
  });
});

test("reverse links are complete, deduplicated, and stable for shuffled repeated rows", () => {
  const rows = [
    listing("alpha", "https://alpha.example/s", "s", {
      repo: "github.com/team/skills",
      path: "s",
    }),
    listing("beta", "https://beta.example/s", "s", {
      repo: "github.com/team/skills",
      path: "s",
    }),
    listing("catalog", "https://catalog.example/page", "s", {
      repo: "github.com/team/catalog",
      path: "one/s",
    }),
    listing("catalog", "https://catalog.example/page", "s", {
      repo: "github.com/team/catalog",
      path: "two/s",
    }),
  ];
  const input = [...rows, structuredClone(rows[0]), structuredClone(rows[3])];
  const baseline = listingOriginToSourceLookup(mergeListings(input));

  for (const order of [
    input,
    [...input].reverse(),
    [...input.slice(2), ...input.slice(0, 2)],
  ]) {
    const merged = mergeListings(order);
    const lookup = listingOriginToSourceLookup(merged);
    assert.deepEqual([...lookup], [...baseline]);
    for (const group of merged) {
      for (const row of group.listings) {
        const entry = lookup.get(
          listingOriginSourceKey(row.source, row.listingUrl),
        );
        assert.ok(
          entry,
          `reverse link exists for ${row.source} ${row.listingUrl}`,
        );
        assert.ok(
          entry.candidates.some((candidate) => candidate.id === group.id),
        );
      }
    }
    for (const entry of lookup.values()) {
      assert.equal(
        new Set(entry.candidates.map((candidate) => candidate.id)).size,
        entry.candidates.length,
      );
    }
  }
});
