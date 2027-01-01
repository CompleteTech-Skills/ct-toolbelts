import assert from "node:assert/strict";
import test from "node:test";
import { explainMergeLabelVersionCorrelation } from "../packages/core/src/merge-label-version-correlation.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";

const REPO = "github.com/example-org/tool-skills";
const TARGET_PATH = "skills/target-skill";
const SIBLING_PATH = "skills/sibling-skill";
const SHARED_LABEL = "shared-skill";
const COMMIT = "a".repeat(40);

function row(source, name, sourceVersion, listingUrl, path = TARGET_PATH) {
  return {
    source,
    name,
    sourceVersion,
    listingUrl,
    repo: REPO,
    path,
  };
}

function project(rows) {
  const merged = mergeListings(rows);
  const correlation = explainMergeLabelVersionCorrelation(rows, merged);
  const discovery = merged.map((entry) =>
    mergeOriginToBeltDiscovery(entry, COMMIT),
  );
  return { merged, correlation, discovery };
}

function pairKey(source, name, sourceVersion) {
  return JSON.stringify([source, name, sourceVersion]);
}

function witnessPairs(group) {
  return group.witnesses.map(({ source, name, sourceVersion, listingUrl }) => ({
    source,
    name,
    sourceVersion,
    listingUrl,
  }));
}

function witnessPairSet(group) {
  return new Set(
    group.witnesses.map(({ source, name, sourceVersion }) =>
      pairKey(source, name, sourceVersion),
    ),
  );
}

test("follows a merged skill through independent label and version corrections without cross-pairing witnesses", () => {
  const initialRows = [
    row("site-a.example", "alpha-old", "1.0.0", "https://site-a.example/one"),
    row(
      "site-a.example",
      SHARED_LABEL,
      "1.0.0",
      "https://site-a.example/alias",
    ),
    row("site-b.example", "beta-old", "2.0.0", "https://site-b.example/one"),
    row("site-c.example", "gamma-stable", "3.0.0", "https://site-c.example/s"),
    row(
      "site-d.example",
      SHARED_LABEL,
      "9.0.0",
      "https://site-d.example/sibling",
      SIBLING_PATH,
    ),
  ];

  // Site A and Site B correct labels and versions independently.
  // Site C changes its reported version without changing its listingUrl.
  // Site A keeps a repeated row at the exact same folder.
  // Site D keeps another folder with the same label (SHARED_LABEL).
  const correctedRows = [
    row("site-a.example", "alpha-new", "1.1.0", "https://site-a.example/one"),
    row(
      "site-a.example",
      SHARED_LABEL,
      "1.1.0",
      "https://site-a.example/alias",
    ),
    row("site-b.example", "beta-new", "2.5.0", "https://site-b.example/one"),
    row("site-c.example", "gamma-stable", "3.1.0", "https://site-c.example/s"),
    row(
      "site-d.example",
      SHARED_LABEL,
      "9.0.0",
      "https://site-d.example/sibling",
      SIBLING_PATH,
    ),
  ];

  const snapshot = structuredClone(correctedRows);
  const initial = project(initialRows);
  const after = project(correctedRows);

  assert.deepEqual(correctedRows, snapshot);
  assert.equal(initial.merged.length, 2);
  assert.equal(after.merged.length, 2);

  const initialTarget = initial.correlation.find(
    (group) => group.origin?.path === TARGET_PATH,
  );
  const afterTarget = after.correlation.find(
    (group) => group.origin?.path === TARGET_PATH,
  );
  const afterSibling = after.correlation.find(
    (group) => group.origin?.path === SIBLING_PATH,
  );

  assert.ok(initialTarget);
  assert.ok(afterTarget);
  assert.ok(afterSibling);

  // Target group keeps all three discovery sites (deduplicated) and exact folder.
  assert.deepEqual(afterTarget.origin, { repo: REPO, path: TARGET_PATH });
  assert.deepEqual(afterTarget.foundOn, [
    "site-a.example",
    "site-b.example",
    "site-c.example",
  ]);

  // Every witness maps back to its exact original listing and (name, sourceVersion) pair.
  const targetMerged = after.merged.find(
    (entry) => entry.id === afterTarget.id,
  );
  assert.ok(targetMerged);
  assert.equal(afterTarget.witnesses.length, 4);
  for (const witness of afterTarget.witnesses) {
    assert.ok(targetMerged.listings.includes(witness.listing));
    assert.equal(witness.source, witness.listing.source);
    assert.equal(witness.name, witness.listing.name);
    assert.equal(witness.sourceVersion, witness.listing.sourceVersion ?? null);
    assert.equal(witness.listingUrl, witness.listing.listingUrl);
  }

  assert.deepEqual(witnessPairs(initialTarget), [
    {
      source: "site-a.example",
      name: "alpha-old",
      sourceVersion: "1.0.0",
      listingUrl: "https://site-a.example/one",
    },
    {
      source: "site-a.example",
      name: SHARED_LABEL,
      sourceVersion: "1.0.0",
      listingUrl: "https://site-a.example/alias",
    },
    {
      source: "site-b.example",
      name: "beta-old",
      sourceVersion: "2.0.0",
      listingUrl: "https://site-b.example/one",
    },
    {
      source: "site-c.example",
      name: "gamma-stable",
      sourceVersion: "3.0.0",
      listingUrl: "https://site-c.example/s",
    },
  ]);

  assert.deepEqual(witnessPairs(afterTarget), [
    {
      source: "site-a.example",
      name: "alpha-new",
      sourceVersion: "1.1.0",
      listingUrl: "https://site-a.example/one",
    },
    {
      source: "site-a.example",
      name: SHARED_LABEL,
      sourceVersion: "1.1.0",
      listingUrl: "https://site-a.example/alias",
    },
    {
      source: "site-b.example",
      name: "beta-new",
      sourceVersion: "2.5.0",
      listingUrl: "https://site-b.example/one",
    },
    {
      source: "site-c.example",
      name: "gamma-stable",
      sourceVersion: "3.1.0",
      listingUrl: "https://site-c.example/s",
    },
  ]);

  // Sibling folder sharing the same label stays isolated.
  assert.deepEqual(afterSibling.origin, { repo: REPO, path: SIBLING_PATH });
  assert.deepEqual(afterSibling.foundOn, ["site-d.example"]);
  assert.deepEqual(witnessPairs(afterSibling), [
    {
      source: "site-d.example",
      name: SHARED_LABEL,
      sourceVersion: "9.0.0",
      listingUrl: "https://site-d.example/sibling",
    },
  ]);

  // Unsupported cross-site, stale, and sibling combinations never become witnesses.
  const targetPairs = witnessPairSet(afterTarget);
  const unsupported = [
    ["site-a.example", "alpha-new", "2.5.0"],
    ["site-a.example", "alpha-old", "1.1.0"],
    ["site-a.example", "alpha-new", "1.0.0"],
    ["site-a.example", SHARED_LABEL, "9.0.0"],
    ["site-b.example", "beta-new", "1.1.0"],
    ["site-b.example", "beta-old", "2.5.0"],
    ["site-b.example", "beta-new", "2.0.0"],
    ["site-c.example", "gamma-stable", "3.0.0"],
    ["site-d.example", SHARED_LABEL, "1.1.0"],
  ];
  for (const [source, name, sourceVersion] of unsupported) {
    assert.equal(
      targetPairs.has(pairKey(source, name, sourceVersion)),
      false,
      `unexpected witness pair ${source} / ${name} / ${sourceVersion}`,
    );
  }

  // Convert the merged results into belt discovery items using the explicit commit.
  const targetDiscovery = after.discovery.find(
    (result) =>
      result.status === "converted" && result.item.path === TARGET_PATH,
  );
  const siblingDiscovery = after.discovery.find(
    (result) =>
      result.status === "converted" && result.item.path === SIBLING_PATH,
  );

  assert.deepEqual(targetDiscovery, {
    status: "converted",
    item: {
      kind: "skill",
      name: afterTarget.primaryName,
      repo: REPO,
      path: TARGET_PATH,
      commit: COMMIT,
      found_on: ["site-a.example", "site-b.example", "site-c.example"],
    },
  });
  assert.equal(Object.hasOwn(targetDiscovery.item, "version"), false);
  assert.equal(Object.hasOwn(targetDiscovery.item, "sourceVersion"), false);

  assert.deepEqual(siblingDiscovery, {
    status: "converted",
    item: {
      kind: "skill",
      name: SHARED_LABEL,
      repo: REPO,
      path: SIBLING_PATH,
      commit: COMMIT,
      found_on: ["site-d.example"],
    },
  });
});

test("remains stable when only one site has corrected and when input rows are shuffled", () => {
  const partialRows = [
    row("site-a.example", "alpha-new", "1.1.0", "https://site-a.example/one"),
    row(
      "site-a.example",
      SHARED_LABEL,
      "1.1.0",
      "https://site-a.example/alias",
    ),
    row("site-b.example", "beta-old", "2.0.0", "https://site-b.example/one"),
    row("site-c.example", "gamma-stable", "3.1.0", "https://site-c.example/s"),
    row(
      "site-d.example",
      SHARED_LABEL,
      "9.0.0",
      "https://site-d.example/sibling",
      SIBLING_PATH,
    ),
  ];

  const baseline = project(partialRows);
  const target = baseline.correlation.find(
    (group) => group.origin?.path === TARGET_PATH,
  );
  assert.ok(target);
  const targetPairs = witnessPairSet(target);
  assert.equal(
    targetPairs.has(pairKey("site-a.example", "alpha-new", "1.1.0")),
    true,
  );
  assert.equal(
    targetPairs.has(pairKey("site-b.example", "beta-old", "2.0.0")),
    true,
  );
  assert.equal(
    targetPairs.has(pairKey("site-b.example", "beta-old", "1.1.0")),
    false,
  );
  assert.equal(
    targetPairs.has(pairKey("site-a.example", "alpha-new", "2.0.0")),
    false,
  );

  for (const shuffled of [
    [...partialRows].reverse(),
    [
      partialRows[3],
      partialRows[4],
      partialRows[1],
      partialRows[0],
      partialRows[2],
    ],
  ]) {
    const current = project(shuffled);
    assert.deepEqual(current.correlation, baseline.correlation);
    assert.deepEqual(current.discovery, baseline.discovery);
  }
});
