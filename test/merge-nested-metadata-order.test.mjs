import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const listing = (source, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}/shared-skill`,
  ...overrides,
});

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([items[index], ...tail]);
    }
  }
  return result;
}

function buildNestedScore(depth, leafScore, attribution) {
  let node = {
    note: `quote "q" and slash \\s at leaf`,
    score: leafScore,
    attribution,
  };
  for (let level = depth; level >= 1; level -= 1) {
    node = {
      level,
      label: `tier-"${level}"`,
      detail: node,
    };
  }
  return node;
}

function buildReversedKeyNestedScore(depth, leafScore, attribution) {
  let node = {
    attribution,
    score: leafScore,
    note: `quote "q" and slash \\s at leaf`,
  };
  for (let level = depth; level >= 1; level -= 1) {
    node = {
      detail: node,
      label: `tier-"${level}"`,
      level,
    };
  }
  return node;
}

function buildDiamondDag(depth, leafValue) {
  let node = {
    value: leafValue,
    updated: new Date("2025-01-01T00:00:00.000Z"),
  };
  for (let level = 0; level < depth; level += 1) {
    node = { left: node, right: node, level };
  }
  return node;
}

test("shallow tie ordering matches established type and value ordering", () => {
  const orderedValues = [
    [],
    1n,
    false,
    true,
    new Date("2020-01-01T00:00:00.000Z"),
    new Date("2021-01-01T00:00:00.000Z"),
    new Date(NaN),
    Object.create(null),
    -0,
    0,
    NaN,
    {},
    "alpha",
    undefined,
    null,
  ];
  const input = orderedValues.map((extra) =>
    listing("site", { repo: "github.com/a/b", path: "skill", extra }),
  );
  const forward = mergeListings(input);
  assert.equal(forward.length, 1);
  assert.deepEqual(
    forward[0].listings.map((item) => item.extra),
    orderedValues,
  );
  const reversed = mergeListings([...input].reverse());
  assert.deepEqual(reversed, forward);
});

test("shallow object tie ordering sorts by sorted key names regardless of insertion order", () => {
  const first = listing("site", {
    repo: "github.com/a/b",
    path: "skill",
    extra: { z: 1, a: 2 },
  });
  const second = listing("site", {
    repo: "github.com/a/b",
    path: "skill",
    extra: { a: 3 },
  });
  const third = listing("site", {
    repo: "github.com/a/b",
    path: "skill",
    extra: { a: 2, z: 0 },
  });
  for (const order of permutations([first, second, third])) {
    const merged = mergeListings(order);
    assert.equal(merged.length, 1);
    assert.deepEqual(
      merged[0].listings.map((item) => item.extra),
      [third.extra, first.extra, second.extra],
    );
  }
});

test("deep nested score and attribution metadata stays practical and deterministic", () => {
  const depth = 40;
  const dateA = new Date("2024-03-01T00:00:00.000Z");
  const dateB = new Date("2024-06-01T00:00:00.000Z");
  const dateC = new Date(NaN);
  const items = [
    listing("site", {
      repo: "github.com/org/skills",
      path: "skills/deep",
      metadata: buildNestedScore(depth, 0.9, {
        sources: ["registry-b", "registry-a"],
        verifiedAt: dateB,
      }),
    }),
    listing("site", {
      repo: "github.com/org/skills",
      path: "skills/deep",
      metadata: buildReversedKeyNestedScore(depth, 0.5, {
        verifiedAt: dateA,
        sources: ["registry-a"],
      }),
    }),
    listing("site", {
      repo: "github.com/org/skills",
      path: "skills/deep",
      metadata: buildNestedScore(depth, 0.9, {
        sources: ["registry-b", "registry-a"],
        verifiedAt: dateC,
      }),
    }),
  ];
  const snapshot = structuredClone(items);
  const baseline = mergeListings(items);
  assert.equal(baseline.length, 1);
  assert.deepEqual(
    baseline[0].listings.map((item) => item.metadata.detail !== undefined),
    [true, true, true],
  );
  // 0.5 sorts before 0.9, and Date(2024-06-01) sorts before Date(NaN).
  assert.deepEqual(
    baseline[0].listings.map((item) => {
      let cursor = item.metadata;
      while (cursor.detail) cursor = cursor.detail;
      return [
        cursor.score,
        Number.isNaN(cursor.attribution.verifiedAt.getTime()),
      ];
    }),
    [
      [0.5, false],
      [0.9, false],
      [0.9, true],
    ],
  );
  for (const order of permutations(items)) {
    assert.deepEqual(mergeListings(order), baseline);
  }
  assert.deepEqual(items, snapshot);
});

test("equal primary fields across unmerged groups order and assign IDs stably", () => {
  const depth = 30;
  const items = [
    listing("site", {
      metadata: buildNestedScore(depth, 2, { authors: ["b", "a"] }),
    }),
    listing("site", {
      metadata: buildReversedKeyNestedScore(depth, 1, { authors: ["a"] }),
    }),
    listing("site", {
      metadata: buildNestedScore(depth, 1, { authors: ["a", "b"] }),
    }),
  ];
  const baseline = mergeListings(items);
  assert.equal(baseline.length, 3);
  assert.equal(new Set(baseline.map((group) => group.id)).size, 3);
  for (const order of permutations(items)) {
    assert.deepEqual(mergeListings(order), baseline);
  }
});

test("reordered object keys inside nested metadata produce identical ordering", () => {
  const a = listing("site", {
    repo: "github.com/org/skills",
    path: "skills/keys",
    metadata: {
      scores: { quality: 1, popularity: 2, freshness: 3 },
      attribution: { author: "alice", updated: new Date("2025-01-02") },
      tags: [
        { name: "a", weight: 1 },
        { name: "b", weight: 2 },
      ],
    },
  });
  const b = listing("site", {
    repo: "github.com/org/skills",
    path: "skills/keys",
    metadata: {
      tags: [
        { weight: 1, name: "a" },
        { weight: 2, name: "b" },
      ],
      attribution: { updated: new Date("2025-01-02"), author: "alice" },
      scores: { freshness: 3, quality: 1, popularity: 2 },
    },
  });
  const c = listing("site", {
    repo: "github.com/org/skills",
    path: "skills/keys",
    metadata: {
      scores: { popularity: 2, freshness: 3, quality: 0 },
      attribution: { author: "alice", updated: new Date("2025-01-02") },
      tags: [
        { name: "a", weight: 1 },
        { name: "b", weight: 2 },
      ],
    },
  });
  const baseline = mergeListings([a, b, c]);
  assert.equal(baseline.length, 1);
  assert.equal(baseline[0].listings[0], c);
  for (const order of permutations([a, b, c])) {
    assert.deepEqual(mergeListings(order), baseline);
  }
});

test("shared subobjects and diamond DAGs finish without exponential traversal", () => {
  const sharedLeaf = {
    source: "registry-x",
    verified: new Date("2025-02-03T00:00:00.000Z"),
    notes: ['line "1"', "line \\2"],
  };
  const sharedA = buildDiamondDag(28, 1);
  const sharedB = buildDiamondDag(28, 2);
  const items = [
    listing("site", {
      repo: "github.com/org/skills",
      path: "skills/dag",
      metadata: { primary: sharedB, secondary: sharedB, shared: sharedLeaf },
    }),
    listing("site", {
      repo: "github.com/org/skills",
      path: "skills/dag",
      metadata: { primary: sharedA, secondary: sharedA, shared: sharedLeaf },
    }),
    listing("site", {
      repo: "github.com/org/skills",
      path: "skills/dag",
      metadata: {
        primary: buildDiamondDag(28, 1),
        secondary: buildDiamondDag(28, 1),
        shared: sharedLeaf,
      },
    }),
  ];
  const baseline = mergeListings(items);
  assert.equal(baseline.length, 1);
  assert.equal(baseline[0].listings[2], items[0]);
  for (const order of permutations(items)) {
    const actual = mergeListings(order);
    assert.equal(actual.length, 1);
    assert.equal(actual[0].id, baseline[0].id);
    assert.equal(actual[0].name, baseline[0].name);
    assert.deepEqual(actual[0].origin, baseline[0].origin);
    assert.deepEqual(actual[0].foundOn, baseline[0].foundOn);
    assert.equal(actual[0].listings.length, 3);
    assert.equal(actual[0].listings[2], items[0]);
    assert.deepEqual(
      new Set(actual[0].listings.slice(0, 2)),
      new Set(baseline[0].listings.slice(0, 2)),
    );
  }
});

test("preserves repo and path precedence, content fallback, and separate namesakes across permutations", () => {
  const deepAttribution = (rank) =>
    buildNestedScore(25, rank, { verified: true, tags: ["x", "y"] });
  const repoA = listing("alpha", {
    name: "helper",
    repo: "github.com/Org/One",
    path: "skills/helper",
    contentHash: "sha256:shared-content",
    metadata: deepAttribution(1),
  });
  const hiddenMatch = listing("beta", {
    name: "helper",
    contentHash: "sha256:shared-content",
    metadata: deepAttribution(2),
  });
  const namesake = listing("gamma", {
    name: "helper",
    repo: "github.com/org/two",
    path: "skills/helper",
    contentHash: "sha256:other-content",
    metadata: deepAttribution(3),
  });
  const baseline = mergeListings([repoA, hiddenMatch, namesake]);
  assert.equal(baseline.length, 2);
  assert.deepEqual(
    baseline.map((group) => [group.origin, group.foundOn]),
    [
      [
        { repo: "github.com/org/one", path: "skills/helper" },
        ["alpha", "beta"],
      ],
      [{ repo: "github.com/org/two", path: "skills/helper" }, ["gamma"]],
    ],
  );
  for (const order of permutations([repoA, hiddenMatch, namesake])) {
    assert.deepEqual(mergeListings(order), baseline);
  }
});

test("rejects nested unsupported values even in a single listing without invoking getters", () => {
  const cyclic = { level: 1 };
  cyclic.nested = { child: cyclic };
  const sparse = [];
  sparse[2] = "hole";
  const getter = Object.defineProperty({}, "score", {
    enumerable: true,
    get() {
      throw new Error("getter must not run");
    },
  });
  const dated = new Date("2025-01-01");
  dated.extra = true;
  for (const invalid of [
    cyclic,
    { outer: { sparse } },
    { outer: { getter } },
    { outer: { [Symbol("s")]: 1 } },
    { outer: { map: new Map() } },
    { outer: { set: new Set() } },
    { outer: { re: /abc/ } },
    { outer: { fn: () => 1 } },
    { outer: { dated } },
  ]) {
    assert.throws(
      () => mergeListings([listing("site", { metadata: invalid })]),
      TypeError,
    );
  }
});
