import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const PRIMARY_FIELDS = {
  source: "catalog-a",
  name: "shared-audit-skill",
  listingUrl: "https://catalog-a.example/skills/shared-audit-skill",
  repo: "github.com/Example-Org/Shared-Skills",
  path: "skills/shared-audit-skill",
  refAndPath: "main/skills/shared-audit-skill",
  contentHash: "sha256:0123456789abcdef",
};

const TIED_COUNT = 128;

function makeSeededShuffle(items, seed) {
  const copy = items.slice();
  let state = seed >>> 0;
  for (let index = copy.length - 1; index > 0; index -= 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const swapIndex = state % (index + 1);
    const temp = copy[index];
    copy[index] = copy[swapIndex];
    copy[swapIndex] = temp;
  }
  return copy;
}

function makeTiedListing(
  rank,
  { reverseKeys = false, trackReads = false } = {},
) {
  const category = `cat-${String(rank % 8).padStart(2, "0")}`;
  const label = `score-${String(rank).padStart(3, "0")}`;
  const scoreValue = (rank * 37) % 1000;
  const rawScore = reverseKeys
    ? { max: 1000, value: scoreValue, label }
    : { label, value: scoreValue, max: 1000 };

  let ownKeysCount = 0;
  const scoreTarget = trackReads
    ? new Proxy(rawScore, {
        ownKeys(target) {
          ownKeysCount += 1;
          return Reflect.ownKeys(target);
        },
      })
    : rawScore;

  const categories = [category, "quality"];
  const metadata = reverseKeys
    ? { scores: [scoreTarget], categories, rankTag: label }
    : { rankTag: label, categories, scores: [scoreTarget] };

  const listing = reverseKeys
    ? {
        ...PRIMARY_FIELDS,
        metadata,
        note: `variant-${String(rank).padStart(3, "0")}`,
      }
    : {
        ...PRIMARY_FIELDS,
        note: `variant-${String(rank).padStart(3, "0")}`,
        metadata,
      };

  return {
    listing,
    rawScore,
    getOwnKeysCount: () => ownKeysCount,
    resetOwnKeysCount: () => {
      ownKeysCount = 0;
    },
  };
}

function expectedOrderForRanks(count) {
  // Expected ascending tie order is determined by canonical metadata JSON:
  // top-level properties sort alphabetically, so `metadata` precedes `note`.
  // Inside `metadata`, `categories` precedes `rankTag` precedes `scores`.
  // Therefore records order by category (rank % 8), then rankTag (zero-padded rank).
  return Array.from({ length: count }, (_, rank) => rank).sort(
    (left, right) => {
      const leftCat = `cat-${String(left % 8).padStart(2, "0")}`;
      const rightCat = `cat-${String(right % 8).padStart(2, "0")}`;
      if (leftCat < rightCat) return -1;
      if (leftCat > rightCat) return 1;
      const leftTag = `score-${String(left).padStart(3, "0")}`;
      const rightTag = `score-${String(right).padStart(3, "0")}`;
      return leftTag < rightTag ? -1 : leftTag > rightTag ? 1 : 0;
    },
  );
}

test("inspects preserved metadata at most once per tied listing per merge", () => {
  const entries = Array.from({ length: TIED_COUNT }, (_, rank) =>
    makeTiedListing(rank, {
      reverseKeys: rank % 2 === 1,
      trackReads: true,
    }),
  );
  const input = makeSeededShuffle(entries, 0x13579bdf);

  const merged = mergeListings(input.map((entry) => entry.listing));
  const countsAfterMerge = entries.map((entry) => entry.getOwnKeysCount());

  for (let rank = 0; rank < TIED_COUNT; rank += 1) {
    assert.equal(
      countsAfterMerge[rank],
      1,
      `listing rank ${rank} nested score ownKeys count should be 1, got ${countsAfterMerge[rank]}`,
    );
  }

  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].origin, {
    repo: "github.com/example-org/shared-skills",
    path: "skills/shared-audit-skill",
  });
  assert.deepEqual(merged[0].foundOn, ["catalog-a"]);
  assert.equal(merged[0].listings.length, TIED_COUNT);

  const expectedNotes = expectedOrderForRanks(TIED_COUNT).map(
    (rank) => `variant-${String(rank).padStart(3, "0")}`,
  );
  assert.deepEqual(
    merged[0].listings.map((item) => item.note),
    expectedNotes,
  );
});

test("matches fixed expected order across permutations and differing property order", () => {
  const forwardEntries = Array.from({ length: TIED_COUNT }, (_, rank) =>
    makeTiedListing(rank, { reverseKeys: false }),
  );
  const mixedKeyEntries = Array.from({ length: TIED_COUNT }, (_, rank) =>
    makeTiedListing(rank, { reverseKeys: rank % 2 === 1 }),
  );
  const reversedKeyEntries = Array.from({ length: TIED_COUNT }, (_, rank) =>
    makeTiedListing(rank, { reverseKeys: true }),
  );

  const expectedNotes = expectedOrderForRanks(TIED_COUNT).map(
    (rank) => `variant-${String(rank).padStart(3, "0")}`,
  );

  const permutations = [
    forwardEntries,
    forwardEntries.slice().reverse(),
    makeSeededShuffle(mixedKeyEntries, 42),
    makeSeededShuffle(reversedKeyEntries, 2026),
  ];

  let baselineId = null;
  for (const entries of permutations) {
    const merged = mergeListings(entries.map((entry) => entry.listing));
    assert.equal(merged.length, 1);
    if (baselineId === null) {
      baselineId = merged[0].id;
    } else {
      assert.equal(merged[0].id, baselineId);
    }
    assert.deepEqual(merged[0].origin, {
      repo: "github.com/example-org/shared-skills",
      path: "skills/shared-audit-skill",
    });
    assert.deepEqual(merged[0].foundOn, ["catalog-a"]);
    assert.deepEqual(
      merged[0].listings.map((item) => item.note),
      expectedNotes,
    );
  }
});

test("does not retain ordering keys between calls after a metadata change", () => {
  const entries = Array.from({ length: 16 }, (_, rank) =>
    makeTiedListing(rank, {
      reverseKeys: rank % 2 === 0,
      trackReads: true,
    }),
  );
  const listings = entries.map((entry) => entry.listing);

  const first = mergeListings(listings);
  const firstCounts = entries.map((entry) => entry.getOwnKeysCount());
  for (const count of firstCounts) {
    assert.equal(count, 1);
  }

  // Mutate a nested score and category on rank 15 so it moves to the front.
  entries[15].listing.metadata.categories[0] = "aaa-priority";
  entries[15].listing.metadata.rankTag = "score-000";
  entries[15].rawScore.label = "score-000";
  entries[15].rawScore.value = -1;

  for (const entry of entries) {
    entry.resetOwnKeysCount();
  }

  const second = mergeListings(listings);
  const secondCounts = entries.map((entry) => entry.getOwnKeysCount());
  for (const count of secondCounts) {
    assert.equal(count, 1);
  }

  assert.equal(first[0].id, second[0].id);
  assert.equal(second[0].listings[0].note, "variant-015");
  assert.equal(second[0].listings[1].note, "variant-000");
  assert.equal(second[0].listings.length, 16);
});

test("keeps matching policy unchanged and still rejects unsupported preserved data", () => {
  const tiedEntries = [
    makeTiedListing(0, { trackReads: true }),
    makeTiedListing(1, { reverseKeys: true, trackReads: true }),
  ];
  const otherRepoListing = {
    source: "catalog-b",
    name: PRIMARY_FIELDS.name,
    listingUrl: "https://catalog-b.example/skills/shared-audit-skill",
    repo: "github.com/other-org/other-skills",
    path: "skills/shared-audit-skill",
    metadata: { categories: ["other"], scores: [{ label: "stars", value: 3 }] },
  };

  const merged = mergeListings([
    ...tiedEntries.map((entry) => entry.listing),
    otherRepoListing,
  ]);
  assert.equal(merged.length, 2);
  assert.deepEqual(
    merged.map((group) => [group.origin.repo, group.foundOn]),
    [
      ["github.com/example-org/shared-skills", ["catalog-a"]],
      ["github.com/other-org/other-skills", ["catalog-b"]],
    ],
  );

  // Unsupported values must still throw even in a single listing.
  const cyclic = {};
  cyclic.self = cyclic;
  const getter = Object.defineProperty({}, "secret", {
    enumerable: true,
    get() {
      throw new Error("getter must not run");
    },
  });
  for (const bad of [
    new Map(),
    new Set(),
    /pattern/,
    Symbol("unsupported"),
    cyclic,
    Array(2),
    getter,
    { [Symbol("key")]: 1 },
  ]) {
    assert.throws(
      () => mergeListings([{ ...PRIMARY_FIELDS, metadata: bad }]),
      TypeError,
    );
  }
});
