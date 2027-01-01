import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { collectAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { reviewMergeAliasCollisions } from "../packages/core/src/merge-alias-collision-review.ts";

const REPO = "github.com/example-org/skills";

function listing(source, name, path, listingUrl) {
  return { source, name, path, repo: REPO, listingUrl };
}

function buildView(listings) {
  const merged = mergeListings(listings);
  return {
    merged,
    provenance: collectAlternateNameProvenance(merged),
    collisions: reviewMergeAliasCollisions(merged),
  };
}

function collisionByLabel(view, label) {
  return view.collisions.find((collision) => collision.label === label);
}

test("site loss and a changed alternate spelling rebuild collision provenance", () => {
  const stableListings = [
    listing(
      "catalog-a",
      "alpha-skill",
      "skills/alpha",
      "https://a.example/alpha",
    ),
    listing("catalog-b", "beta-skill", "skills/beta", "https://b.example/beta"),
    listing(
      "catalog-c",
      "common-label",
      "skills/third",
      "https://c.example/common-1",
    ),
    listing(
      "catalog-c",
      "common-label",
      "skills/third",
      "https://c.example/common-2",
    ),
  ];
  const bridgeListings = [
    listing(
      "zz-bridge",
      "common-label",
      "skills/alpha",
      "https://zz-bridge.example/alpha-common-1",
    ),
    listing(
      "zz-bridge",
      "common-label",
      "skills/alpha",
      "https://zz-bridge.example/alpha-common-2",
    ),
    listing(
      "zz-bridge",
      "common-label",
      "skills/beta",
      "https://zz-bridge.example/beta-common",
    ),
  ];

  const original = buildView([...stableListings, ...bridgeListings]);
  assert.equal(original.merged.length, 3);
  const originalCollision = collisionByLabel(original, "common-label");
  assert.ok(originalCollision);
  assert.equal(originalCollision.results.length, 3);

  const alphaId = original.merged.find(
    (item) => item.origin?.path === "skills/alpha",
  ).id;
  const betaId = original.merged.find(
    (item) => item.origin?.path === "skills/beta",
  ).id;
  const thirdId = original.merged.find(
    (item) => item.origin?.path === "skills/third",
  ).id;
  assert.equal(new Set([alphaId, betaId, thirdId]).size, 3);
  assert.deepEqual(
    originalCollision.results.map((item) => ({
      id: item.id,
      role: item.role,
      primaryName: item.primaryName,
      sources: item.sources,
      repeatedWithinSite: item.repeatedWithinSite,
      path: item.origin?.path,
    })),
    [
      {
        id: alphaId,
        role: "alternate",
        primaryName: "alpha-skill",
        sources: ["zz-bridge"],
        repeatedWithinSite: true,
        path: "skills/alpha",
      },
      {
        id: betaId,
        role: "alternate",
        primaryName: "beta-skill",
        sources: ["zz-bridge"],
        repeatedWithinSite: false,
        path: "skills/beta",
      },
      {
        id: thirdId,
        role: "primary",
        primaryName: "common-label",
        sources: ["catalog-c"],
        repeatedWithinSite: true,
        path: "skills/third",
      },
    ],
  );

  const originalAlpha = original.provenance.find((item) => item.id === alphaId);
  assert.deepEqual(originalAlpha.names, [
    {
      name: "alpha-skill",
      isCanonical: true,
      sources: ["catalog-a"],
      listingCount: 1,
      listingUrls: ["https://a.example/alpha"],
    },
    {
      name: "common-label",
      isCanonical: false,
      sources: ["zz-bridge"],
      listingCount: 2,
      listingUrls: [
        "https://zz-bridge.example/alpha-common-1",
        "https://zz-bridge.example/alpha-common-2",
      ],
    },
  ]);
  const originalBeta = original.provenance.find((item) => item.id === betaId);
  assert.deepEqual(
    originalBeta.names.find((item) => item.name === "common-label"),
    {
      name: "common-label",
      isCanonical: false,
      sources: ["zz-bridge"],
      listingCount: 1,
      listingUrls: ["https://zz-bridge.example/beta-common"],
    },
  );

  const withoutBridge = buildView(stableListings);
  assert.equal(withoutBridge.merged.length, 3);
  assert.deepEqual(withoutBridge.collisions, []);
  assert.deepEqual(
    withoutBridge.provenance.map((item) => [
      item.origin?.path,
      item.names.map((name) => name.name),
    ]),
    [
      ["skills/alpha", ["alpha-skill"]],
      ["skills/beta", ["beta-skill"]],
      ["skills/third", ["common-label"]],
    ],
  );

  const changedBridge = [
    bridgeListings[0],
    bridgeListings[1],
    listing(
      "zz-bridge",
      "renamed-label",
      "skills/beta",
      "https://zz-bridge.example/beta-renamed",
    ),
  ];
  const changed = buildView([...stableListings, ...changedBridge]);
  assert.deepEqual(
    changed.collisions.map((item) => item.label),
    ["common-label"],
  );
  const changedCollision = collisionByLabel(changed, "common-label");
  assert.deepEqual(
    changedCollision.results.map((item) => ({
      role: item.role,
      primaryName: item.primaryName,
      sources: item.sources,
      repeatedWithinSite: item.repeatedWithinSite,
      path: item.origin?.path,
    })),
    [
      {
        role: "alternate",
        primaryName: "alpha-skill",
        sources: ["zz-bridge"],
        repeatedWithinSite: true,
        path: "skills/alpha",
      },
      {
        role: "primary",
        primaryName: "common-label",
        sources: ["catalog-c"],
        repeatedWithinSite: true,
        path: "skills/third",
      },
    ],
  );
  assert.equal(collisionByLabel(changed, "renamed-label"), undefined);
  assert.equal(changed.merged.length, 3);
  assert.deepEqual(changed.merged.map((item) => item.origin?.path).sort(), [
    "skills/alpha",
    "skills/beta",
    "skills/third",
  ]);
});
