import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const REPO = "github.com/example-org/shared-skills";
const PRIMARY_PATH = "skills/shared-skill";
const SIBLING_PATH = "skills/sibling-shared-skill";
const SKILL_NAME = "shared-skill";
const COMMIT = "b".repeat(40);

function listing(source, path, sourceVersion, overrides = {}) {
  return {
    source,
    name: SKILL_NAME,
    listingUrl: `https://${source}/${path}`,
    repo: REPO,
    path,
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
    ...overrides,
  };
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const head = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([head, ...tail]);
    }
  }
  return result;
}

function roundtrip(listings) {
  const merged = mergeListings(listings);
  const disclosed = merged.map((entry) => describeMergedListingVersions(entry));
  const projected = merged.map((entry) =>
    mergeOriginToBeltDiscovery(entry, COMMIT),
  );
  return { merged, disclosed, projected };
}

test("merges three listings with distinct version claims and one omitted without cross-attribution", () => {
  const listings = [
    listing("site-c.example", PRIMARY_PATH, undefined),
    listing("site-b.example", PRIMARY_PATH, "2.1.0"),
    listing("site-a.example", PRIMARY_PATH, "1.4.0"),
  ];
  const snapshot = structuredClone(listings);

  const { merged, disclosed, projected } = roundtrip(listings);

  assert.deepEqual(listings, snapshot);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].foundOn, [
    "site-a.example",
    "site-b.example",
    "site-c.example",
  ]);
  assert.deepEqual(merged[0].origin, { repo: REPO, path: PRIMARY_PATH });

  const disclosure = disclosed[0];
  assert.equal(Object.isFrozen(disclosure), true);
  assert.equal(Object.isFrozen(disclosure.versions), true);
  assert.equal(Object.isFrozen(disclosure.omittedSources), true);
  assert.deepEqual(disclosure, {
    id: merged[0].id,
    name: SKILL_NAME,
    origin: { repo: REPO, path: PRIMARY_PATH },
    versions: [
      {
        sourceVersion: "1.4.0",
        sources: ["site-a.example"],
        siteCount: 1,
        listingCount: 1,
      },
      {
        sourceVersion: "2.1.0",
        sources: ["site-b.example"],
        siteCount: 1,
        listingCount: 1,
      },
    ],
    omittedSources: ["site-c.example"],
  });

  const discovery = projected[0];
  assert.deepEqual(discovery, {
    status: "converted",
    item: {
      kind: "skill",
      name: SKILL_NAME,
      repo: REPO,
      path: PRIMARY_PATH,
      commit: COMMIT,
      found_on: ["site-a.example", "site-b.example", "site-c.example"],
    },
  });
  assert.equal(Object.hasOwn(discovery.item, "version"), false);
  assert.equal(Object.hasOwn(discovery.item, "sourceVersion"), false);
  assert.equal(Object.hasOwn(disclosure, "winningVersion"), false);
});

test("reflects a corrected version claim while keeping a same-name sibling folder separate", () => {
  const correctedListings = [
    listing("site-a.example", PRIMARY_PATH, "1.4.0"),
    listing("site-b.example", PRIMARY_PATH, "1.4.0"),
    listing("site-c.example", PRIMARY_PATH, undefined),
    listing("site-d.example", SIBLING_PATH, "9.0.0"),
  ];

  const { merged, disclosed, projected } = roundtrip(correctedListings);

  assert.equal(merged.length, 2);

  const primaryIndex = merged.findIndex(
    (entry) => entry.origin?.path === PRIMARY_PATH,
  );
  const siblingIndex = merged.findIndex(
    (entry) => entry.origin?.path === SIBLING_PATH,
  );
  assert.notEqual(primaryIndex, -1);
  assert.notEqual(siblingIndex, -1);
  assert.notEqual(primaryIndex, siblingIndex);

  assert.deepEqual(merged[primaryIndex].foundOn, [
    "site-a.example",
    "site-b.example",
    "site-c.example",
  ]);
  assert.deepEqual(disclosed[primaryIndex], {
    id: merged[primaryIndex].id,
    name: SKILL_NAME,
    origin: { repo: REPO, path: PRIMARY_PATH },
    versions: [
      {
        sourceVersion: "1.4.0",
        sources: ["site-a.example", "site-b.example"],
        siteCount: 2,
        listingCount: 2,
      },
    ],
    omittedSources: ["site-c.example"],
  });
  assert.deepEqual(projected[primaryIndex], {
    status: "converted",
    item: {
      kind: "skill",
      name: SKILL_NAME,
      repo: REPO,
      path: PRIMARY_PATH,
      commit: COMMIT,
      found_on: ["site-a.example", "site-b.example", "site-c.example"],
    },
  });

  assert.deepEqual(merged[siblingIndex].foundOn, ["site-d.example"]);
  assert.deepEqual(disclosed[siblingIndex], {
    id: merged[siblingIndex].id,
    name: SKILL_NAME,
    origin: { repo: REPO, path: SIBLING_PATH },
    versions: [
      {
        sourceVersion: "9.0.0",
        sources: ["site-d.example"],
        siteCount: 1,
        listingCount: 1,
      },
    ],
    omittedSources: [],
  });
  assert.deepEqual(projected[siblingIndex], {
    status: "converted",
    item: {
      kind: "skill",
      name: SKILL_NAME,
      repo: REPO,
      path: SIBLING_PATH,
      commit: COMMIT,
      found_on: ["site-d.example"],
    },
  });
});

test("keeps provenance, version disclosure, and discovery metadata stable across all input permutations", () => {
  const mixedListings = [
    listing("site-a.example", PRIMARY_PATH, "1.4.0"),
    listing("site-b.example", PRIMARY_PATH, "2.1.0"),
    listing("site-c.example", PRIMARY_PATH, undefined),
    listing("site-d.example", SIBLING_PATH, "9.0.0"),
  ];
  const allOrders = permutations(mixedListings);
  assert.equal(allOrders.length, 24);

  const baseline = roundtrip(allOrders[0]);

  for (const order of allOrders.slice(1)) {
    const current = roundtrip(order);
    assert.deepEqual(current, baseline);
  }

  const primaryDisclosure = baseline.disclosed.find(
    (entry) => entry.origin?.path === PRIMARY_PATH,
  );
  assert.ok(primaryDisclosure);
  assert.deepEqual(
    primaryDisclosure.versions.map((group) => ({
      sourceVersion: group.sourceVersion,
      sources: group.sources,
    })),
    [
      { sourceVersion: "1.4.0", sources: ["site-a.example"] },
      { sourceVersion: "2.1.0", sources: ["site-b.example"] },
    ],
  );
  assert.deepEqual(primaryDisclosure.omittedSources, ["site-c.example"]);

  const primaryDiscovery = baseline.projected.find(
    (entry) => entry.status === "converted" && entry.item.path === PRIMARY_PATH,
  );
  assert.ok(primaryDiscovery);
  assert.equal(Object.hasOwn(primaryDiscovery.item, "version"), false);
  assert.equal(Object.hasOwn(primaryDiscovery.item, "sourceVersion"), false);
});
