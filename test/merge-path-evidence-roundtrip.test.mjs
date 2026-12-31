import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const input = { text: "path evidence", limit: 20, page: 1 };
const policy = { saveToDisk: true, keepMs: 60_000 };
const repo = "github.com/example/skills";

function listing(source, slug, overrides = {}) {
  return {
    source,
    name: "shared-skill",
    listingUrl: `https://${source}.example/skills/${slug}`,
    scores: [{ label: "quality", value: 4 }],
    metadata: { slug, tags: [source, "synthetic"] },
    ...overrides,
  };
}

function serializableFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (text) => {
      contents = text;
    },
  };
}

async function compareRoundTrip(replies, expected) {
  const file = serializableFile();
  const now = () => 1_000;
  const cache = createSearchCache({ file, now });
  const uncachedListings = [];

  for (const [source, results] of replies) {
    assert.deepEqual(JSON.parse(JSON.stringify(results)), results);
    uncachedListings.push(...results);
    await cache.search(source, input, policy, async () => ({
      ok: true,
      results,
    }));
  }

  const uncached = mergeListings(uncachedListings);
  const reopened = createSearchCache({ file, now });
  const restoredListings = [];
  for (const [source] of replies) {
    const answer = await reopened.search(source, input, policy, async () => {
      throw new Error(`unexpected upstream request for ${source}`);
    });
    assert.equal(answer.fromCache, true);
    assert.equal(answer.fetchedAt, 1_000);
    restoredListings.push(...answer.results);
  }

  const restored = mergeListings(restoredListings);
  assert.deepEqual(restored, uncached);
  assert.deepEqual(
    restored.map(({ id, name, origin, foundOn, listings }) => ({
      id,
      name,
      origin,
      foundOn,
      listings,
    })),
    expected,
  );
}

test("path and unique content evidence survive a cache serialization round trip", async () => {
  const uniqueHash = "a".repeat(64);
  const alpha = listing("alpha", "alpha", {
    repo,
    path: "skills/alpha",
    contentHash: uniqueHash,
  });
  const beta = listing("beta", "beta", {
    repo,
    path: "skills/beta",
    contentHash: "b".repeat(64),
  });
  const mixedCaseAlpha = listing("gamma", "alpha-copy", {
    repo: "GitHub.com/Example/Skills",
    path: "skills/alpha",
    contentHash: uniqueHash,
  });
  const contentOnly = listing("delta", "content-only", {
    contentHash: uniqueHash,
  });

  await compareRoundTrip(
    [
      ["alpha", [alpha]],
      ["beta", [beta]],
      ["gamma", [mixedCaseAlpha]],
      ["delta", [contentOnly]],
    ],
    [
      {
        id: "listing-43ee96d0ef8fe5a4",
        name: "shared-skill",
        origin: { repo, path: "skills/alpha" },
        foundOn: ["alpha", "delta", "gamma"],
        listings: [alpha, contentOnly, mixedCaseAlpha],
      },
      {
        id: "listing-fdcee263116dbc4f",
        name: "shared-skill",
        origin: { repo, path: "skills/beta" },
        foundOn: ["beta"],
        listings: [beta],
      },
    ],
  );
});

test("ambiguous content evidence stays separate after cache serialization", async () => {
  const sharedHash = "c".repeat(64);
  const firstPath = listing("first", "first", {
    repo,
    path: "skills/first",
    contentHash: sharedHash,
  });
  const secondPath = listing("second", "second", {
    repo,
    path: "skills/second",
    contentHash: sharedHash,
  });
  const contentOnly = listing("third", "unlocated", {
    contentHash: sharedHash,
  });

  await compareRoundTrip(
    [
      ["first", [firstPath]],
      ["second", [secondPath]],
      ["third", [contentOnly]],
    ],
    [
      {
        id: "listing-f35a7275de9ce489",
        name: "shared-skill",
        origin: { repo, path: "skills/first" },
        foundOn: ["first"],
        listings: [firstPath],
      },
      {
        id: "listing-d880656316409ebf",
        name: "shared-skill",
        origin: { repo, path: "skills/second" },
        foundOn: ["second"],
        listings: [secondPath],
      },
      {
        id: "listing-58c0de2551a09af9",
        name: "shared-skill",
        origin: null,
        foundOn: ["third"],
        listings: [contentOnly],
      },
    ],
  );
});
