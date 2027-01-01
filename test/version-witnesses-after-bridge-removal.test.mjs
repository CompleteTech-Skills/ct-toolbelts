import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainMergeLabelVersionCorrelation } from "../packages/core/src/merge-label-version-correlation.ts";

const repo = "github.com/example/skills";
const sharedPath = "skills/shared";
const otherPath = "skills/other";
const sharedHash = "sha256:bridge-shared-content";

const makeFixtures = () => {
  const anchor = {
    source: "alpha",
    name: "shared-skill",
    sourceVersion: "1.0.0",
    listingUrl: "https://alpha.example/skills/shared",
    repo,
    path: sharedPath,
  };
  const bridge = {
    source: "beta",
    name: "shared-alias",
    sourceVersion: "2.0.0",
    listingUrl: "https://beta.example/skills/shared",
    repo: repo.toUpperCase(),
    path: sharedPath,
    contentHash: sharedHash,
  };
  const revisedBridge = {
    ...bridge,
    sourceVersion: "2.1.0",
  };
  const repoLess = {
    source: "gamma",
    name: "shared-copy",
    listingUrl: "https://gamma.example/skills/shared",
    contentHash: sharedHash,
  };
  const namesake = {
    source: "delta",
    name: "shared-skill",
    sourceVersion: "9.0.0",
    listingUrl: "https://delta.example/skills/other",
    repo,
    path: otherPath,
  };
  return { anchor, bridge, revisedBridge, repoLess, namesake };
};

const permutations = (items) => {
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
};

const runMergeAndExplain = (rows) => {
  const merged = mergeListings(rows);
  const correlation = explainMergeLabelVersionCorrelation(rows, merged);
  return { merged, correlation };
};

const witnessSummary = (group) =>
  group.witnesses.map((witness) => ({
    source: witness.source,
    listingUrl: witness.listingUrl,
    name: witness.name,
    sourceVersion: witness.sourceVersion,
    evidence: witness.evidence,
    connectedThrough: witness.connectedThrough,
  }));

const assertMergedMatchesCorrelation = (merged, correlation) => {
  assert.equal(correlation.length, merged.length);
  for (let index = 0; index < merged.length; index += 1) {
    const mergedGroup = merged[index];
    const explainedGroup = correlation[index];
    assert.equal(explainedGroup.id, mergedGroup.id);
    assert.equal(explainedGroup.primaryName, mergedGroup.name);
    assert.deepEqual(explainedGroup.origin, mergedGroup.origin);
    assert.deepEqual(explainedGroup.foundOn, mergedGroup.foundOn);
    assert.equal(explainedGroup.witnesses.length, mergedGroup.listings.length);
    for (
      let memberIndex = 0;
      memberIndex < mergedGroup.listings.length;
      memberIndex += 1
    ) {
      assert.equal(
        explainedGroup.witnesses[memberIndex].listing,
        mergedGroup.listings[memberIndex],
      );
    }
  }
};

const assertSameUnderPermutations = (rows, label) => {
  const baseline = runMergeAndExplain(rows);
  const baselineIds = baseline.merged.map(({ id, name, origin, foundOn }) => ({
    id,
    name,
    origin,
    foundOn,
  }));
  assertMergedMatchesCorrelation(baseline.merged, baseline.correlation);

  for (const ordered of permutations(rows)) {
    const actual = runMergeAndExplain(ordered);
    assertMergedMatchesCorrelation(actual.merged, actual.correlation);
    assert.deepEqual(
      actual.merged.map(({ id, name, origin, foundOn }) => ({
        id,
        name,
        origin,
        foundOn,
      })),
      baselineIds,
      `${label}: merged group metadata should not depend on input order`,
    );
    assert.deepEqual(
      actual.correlation,
      baseline.correlation,
      `${label}: correlation should not depend on input order`,
    );
  }
  return baseline;
};

test("tracks label, version, evidence, and source attribution when the bridge listing is removed and restored with a revised version", () => {
  const { anchor, bridge, revisedBridge, repoLess, namesake } = makeFixtures();

  // Stage 1: bridge connects the explicit repository folder to the repo-less content match.
  const initialRows = [anchor, bridge, repoLess, namesake];
  const initial = assertSameUnderPermutations(initialRows, "stage 1 (initial)");
  assert.equal(initial.merged.length, 2);

  const initialShared = initial.correlation.find(
    (group) => group.origin?.path === sharedPath,
  );
  const initialNamesake = initial.correlation.find(
    (group) => group.origin?.path === otherPath,
  );
  assert.ok(initialShared);
  assert.ok(initialNamesake);
  assert.notEqual(initialShared.id, initialNamesake.id);
  assert.equal(initialShared.primaryName, "shared-skill");
  assert.deepEqual(initialShared.origin, { repo, path: sharedPath });
  assert.deepEqual(initialShared.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(witnessSummary(initialShared), [
    {
      source: "alpha",
      listingUrl: anchor.listingUrl,
      name: "shared-skill",
      sourceVersion: "1.0.0",
      evidence: [{ listingUrl: bridge.listingUrl, kind: "repository-folder" }],
      connectedThrough: [],
    },
    {
      source: "beta",
      listingUrl: bridge.listingUrl,
      name: "shared-alias",
      sourceVersion: "2.0.0",
      evidence: [
        { listingUrl: anchor.listingUrl, kind: "repository-folder" },
        { listingUrl: repoLess.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [],
    },
    {
      source: "gamma",
      listingUrl: repoLess.listingUrl,
      name: "shared-copy",
      sourceVersion: null,
      evidence: [{ listingUrl: bridge.listingUrl, kind: "content-hash" }],
      connectedThrough: [bridge.listingUrl],
    },
  ]);
  assert.deepEqual(initialNamesake.origin, { repo, path: otherPath });
  assert.deepEqual(initialNamesake.foundOn, ["delta"]);
  assert.deepEqual(witnessSummary(initialNamesake), [
    {
      source: "delta",
      listingUrl: namesake.listingUrl,
      name: "shared-skill",
      sourceVersion: "9.0.0",
      evidence: [],
      connectedThrough: [],
    },
  ]);

  // Stage 2: removing the middle listing separates the folder listing from the repo-less copy.
  const withoutBridgeRows = [anchor, repoLess, namesake];
  const withoutBridge = assertSameUnderPermutations(
    withoutBridgeRows,
    "stage 2 (bridge removed)",
  );
  assert.equal(withoutBridge.merged.length, 3);

  const splitAnchor = withoutBridge.correlation.find(
    (group) => group.origin?.path === sharedPath,
  );
  const splitRepoLess = withoutBridge.correlation.find(
    (group) => group.origin === null,
  );
  const splitNamesake = withoutBridge.correlation.find(
    (group) => group.origin?.path === otherPath,
  );
  assert.ok(splitAnchor);
  assert.ok(splitRepoLess);
  assert.ok(splitNamesake);
  assert.equal(
    new Set([splitAnchor.id, splitRepoLess.id, splitNamesake.id]).size,
    3,
  );
  assert.equal(splitNamesake.id, initialNamesake.id);
  assert.deepEqual(splitAnchor.foundOn, ["alpha"]);
  assert.deepEqual(witnessSummary(splitAnchor), [
    {
      source: "alpha",
      listingUrl: anchor.listingUrl,
      name: "shared-skill",
      sourceVersion: "1.0.0",
      evidence: [],
      connectedThrough: [],
    },
  ]);
  assert.deepEqual(splitRepoLess.foundOn, ["gamma"]);
  assert.deepEqual(witnessSummary(splitRepoLess), [
    {
      source: "gamma",
      listingUrl: repoLess.listingUrl,
      name: "shared-copy",
      sourceVersion: null,
      evidence: [],
      connectedThrough: [],
    },
  ]);
  assert.deepEqual(splitNamesake.foundOn, ["delta"]);
  assert.deepEqual(witnessSummary(splitNamesake), [
    {
      source: "delta",
      listingUrl: namesake.listingUrl,
      name: "shared-skill",
      sourceVersion: "9.0.0",
      evidence: [],
      connectedThrough: [],
    },
  ]);

  // Stage 3: restoring the bridge with a revised source version reconnects the group
  // while updating only the bridge witness's version.
  const restoredRows = [anchor, revisedBridge, repoLess, namesake];
  const restored = assertSameUnderPermutations(
    restoredRows,
    "stage 3 (bridge restored with revised version)",
  );
  assert.equal(restored.merged.length, 2);

  const restoredShared = restored.correlation.find(
    (group) => group.origin?.path === sharedPath,
  );
  const restoredNamesake = restored.correlation.find(
    (group) => group.origin?.path === otherPath,
  );
  assert.ok(restoredShared);
  assert.ok(restoredNamesake);
  assert.equal(restoredShared.id, initialShared.id);
  assert.equal(restoredNamesake.id, initialNamesake.id);
  assert.notEqual(restoredShared.id, restoredNamesake.id);
  assert.equal(restoredShared.primaryName, "shared-skill");
  assert.deepEqual(restoredShared.origin, { repo, path: sharedPath });
  assert.deepEqual(restoredShared.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(witnessSummary(restoredShared), [
    {
      source: "alpha",
      listingUrl: anchor.listingUrl,
      name: "shared-skill",
      sourceVersion: "1.0.0",
      evidence: [
        { listingUrl: revisedBridge.listingUrl, kind: "repository-folder" },
      ],
      connectedThrough: [],
    },
    {
      source: "beta",
      listingUrl: revisedBridge.listingUrl,
      name: "shared-alias",
      sourceVersion: "2.1.0",
      evidence: [
        { listingUrl: anchor.listingUrl, kind: "repository-folder" },
        { listingUrl: repoLess.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [],
    },
    {
      source: "gamma",
      listingUrl: repoLess.listingUrl,
      name: "shared-copy",
      sourceVersion: null,
      evidence: [
        { listingUrl: revisedBridge.listingUrl, kind: "content-hash" },
      ],
      connectedThrough: [revisedBridge.listingUrl],
    },
  ]);
  assert.deepEqual(restoredNamesake.foundOn, ["delta"]);
  assert.deepEqual(witnessSummary(restoredNamesake), [
    {
      source: "delta",
      listingUrl: namesake.listingUrl,
      name: "shared-skill",
      sourceVersion: "9.0.0",
      evidence: [],
      connectedThrough: [],
    },
  ]);
  assert.equal(bridge.sourceVersion, "2.0.0");
});
