import assert from "node:assert/strict";
import test from "node:test";
import { compareMergedListingMetadata } from "../packages/core/src/merge-listing-metadata-refresh.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const TARGET_ORIGIN = {
  repo: "github.com/example-org/shared-skills",
  path: "skills/check-links",
};
const CONTROL_ORIGIN = {
  repo: "github.com/example-org/shared-skills",
  path: "skills/check-links-alt",
};
const TARGET_HASH = "a".repeat(64);
const CONTROL_HASH = "b".repeat(64);

function makeTargetFixtures() {
  return [
    {
      source: "alpha",
      name: "check-links",
      listingUrl: "https://alpha.example.test/skills/check-links",
      repo: TARGET_ORIGIN.repo,
      path: TARGET_ORIGIN.path,
      contentHash: TARGET_HASH,
      rank: 1,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
    {
      source: "beta",
      name: "check-links",
      listingUrl: "https://beta.example.test/skills/check-links",
      repo: TARGET_ORIGIN.repo,
      path: TARGET_ORIGIN.path,
      contentHash: TARGET_HASH,
      rank: 2,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 10 }],
    },
    {
      source: "gamma",
      name: "check-links",
      listingUrl: "https://gamma.example.test/skills/check-links",
      repo: TARGET_ORIGIN.repo,
      path: TARGET_ORIGIN.path,
      contentHash: TARGET_HASH,
      rank: 3,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
  ];
}

function makeControlFixture() {
  return {
    source: "delta",
    name: "check-links",
    listingUrl: "https://delta.example.test/skills/check-links-alt",
    repo: CONTROL_ORIGIN.repo,
    path: CONTROL_ORIGIN.path,
    contentHash: CONTROL_HASH,
    rank: 1,
    version: "1.2.0",
    scores: [{ label: "quality", value: 4, max: 5 }],
  };
}

function findByOriginPath(results, path) {
  return results.find(
    (item) =>
      item.origin?.repo === TARGET_ORIGIN.repo && item.origin?.path === path,
  );
}

function scoreTuples(merged) {
  return merged.listings.map((entry) => ({
    source: entry.source,
    listingUrl: entry.listingUrl,
    rank: entry.rank,
    version: entry.version,
    scores: entry.scores.map((score) =>
      Object.hasOwn(score, "max")
        ? { label: score.label, value: score.value, max: score.max }
        : { label: score.label, value: score.value },
    ),
  }));
}

function mergeWithSnapshotCheck(rows) {
  const cachedSnapshot = structuredClone(rows);
  const merged = mergeListings(rows);
  assert.deepEqual(rows, cachedSnapshot);
  return { merged, cachedSnapshot };
}

test("scale-only correction, scale withdrawal, and restore keep one merged origin and control separate", () => {
  const [alphaInitial, betaInitial, gammaInitial] = makeTargetFixtures();
  const control = makeControlFixture();

  // Step 0: three sites share the target folder with two scales under "quality",
  // alongside a same-name, same-score control in a separate folder.
  const step0Input = [alphaInitial, betaInitial, gammaInitial, control];
  const { merged: step0, cachedSnapshot: snap0 } =
    mergeWithSnapshotCheck(step0Input);

  assert.equal(step0.length, 2);
  const target0 = findByOriginPath(step0, TARGET_ORIGIN.path);
  const control0 = findByOriginPath(step0, CONTROL_ORIGIN.path);
  assert.ok(target0);
  assert.ok(control0);
  assert.notEqual(target0.id, control0.id);
  assert.deepEqual(target0.origin, TARGET_ORIGIN);
  assert.deepEqual(target0.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(control0.origin, CONTROL_ORIGIN);
  assert.deepEqual(control0.foundOn, ["delta"]);
  assert.deepEqual(scoreTuples(target0), [
    {
      source: "alpha",
      listingUrl: "https://alpha.example.test/skills/check-links",
      rank: 1,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
    {
      source: "beta",
      listingUrl: "https://beta.example.test/skills/check-links",
      rank: 2,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 10 }],
    },
    {
      source: "gamma",
      listingUrl: "https://gamma.example.test/skills/check-links",
      rank: 3,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
  ]);
  assert.deepEqual(scoreTuples(control0), [
    {
      source: "delta",
      listingUrl: "https://delta.example.test/skills/check-links-alt",
      rank: 1,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
  ]);

  // Step 1: refresh alpha so only score max changes (5 -> 10); value, rank,
  // listing URL, and version remain identical.
  const alphaRefreshed = {
    ...alphaInitial,
    scores: [{ label: "quality", value: 4, max: 10 }],
  };
  const step1Input = [alphaRefreshed, betaInitial, gammaInitial, control];
  const { merged: step1, cachedSnapshot: snap1 } =
    mergeWithSnapshotCheck(step1Input);

  assert.equal(step1.length, 2);
  const target1 = findByOriginPath(step1, TARGET_ORIGIN.path);
  const control1 = findByOriginPath(step1, CONTROL_ORIGIN.path);
  assert.equal(target1.id, target0.id);
  assert.deepEqual(target1.origin, TARGET_ORIGIN);
  assert.deepEqual(target1.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(control1, control0);
  assert.deepEqual(scoreTuples(target1), [
    {
      source: "alpha",
      listingUrl: "https://alpha.example.test/skills/check-links",
      rank: 1,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 10 }],
    },
    {
      source: "beta",
      listingUrl: "https://beta.example.test/skills/check-links",
      rank: 2,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 10 }],
    },
    {
      source: "gamma",
      listingUrl: "https://gamma.example.test/skills/check-links",
      rank: 3,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
  ]);

  const refreshes0to1 = compareMergedListingMetadata(step0, step1);
  assert.equal(refreshes0to1.length, 1);
  assert.equal(refreshes0to1[0].id, target0.id);
  assert.deepEqual(refreshes0to1[0].changedFields, ["scores"]);

  // Step 2: withdraw beta's scale information (omit max completely).
  const betaWithoutScale = {
    ...betaInitial,
    scores: [{ label: "quality", value: 4 }],
  };
  const step2Input = [alphaRefreshed, betaWithoutScale, gammaInitial, control];
  const { merged: step2, cachedSnapshot: snap2 } =
    mergeWithSnapshotCheck(step2Input);

  assert.equal(step2.length, 2);
  const target2 = findByOriginPath(step2, TARGET_ORIGIN.path);
  const control2 = findByOriginPath(step2, CONTROL_ORIGIN.path);
  assert.equal(target2.id, target0.id);
  assert.deepEqual(target2.origin, TARGET_ORIGIN);
  assert.deepEqual(target2.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(control2, control0);
  assert.deepEqual(scoreTuples(target2), [
    {
      source: "alpha",
      listingUrl: "https://alpha.example.test/skills/check-links",
      rank: 1,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 10 }],
    },
    {
      source: "beta",
      listingUrl: "https://beta.example.test/skills/check-links",
      rank: 2,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4 }],
    },
    {
      source: "gamma",
      listingUrl: "https://gamma.example.test/skills/check-links",
      rank: 3,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
  ]);
  const betaScore2 = target2.listings.find((entry) => entry.source === "beta")
    .scores[0];
  assert.equal(Object.hasOwn(betaScore2, "max"), false);

  const refreshes1to2 = compareMergedListingMetadata(step1, step2);
  assert.equal(refreshes1to2.length, 1);
  assert.equal(refreshes1to2[0].id, target0.id);
  assert.deepEqual(refreshes1to2[0].changedFields, ["scores"]);

  // Step 3: restore alpha's original page (max 10 -> 5) while beta stays
  // without scale information.
  const step3Input = [alphaInitial, betaWithoutScale, gammaInitial, control];
  const { merged: step3, cachedSnapshot: snap3 } =
    mergeWithSnapshotCheck(step3Input);

  assert.equal(step3.length, 2);
  const target3 = findByOriginPath(step3, TARGET_ORIGIN.path);
  const control3 = findByOriginPath(step3, CONTROL_ORIGIN.path);
  assert.equal(target3.id, target0.id);
  assert.deepEqual(target3.origin, TARGET_ORIGIN);
  assert.deepEqual(target3.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(control3, control0);
  assert.deepEqual(scoreTuples(target3), [
    {
      source: "alpha",
      listingUrl: "https://alpha.example.test/skills/check-links",
      rank: 1,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
    {
      source: "beta",
      listingUrl: "https://beta.example.test/skills/check-links",
      rank: 2,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4 }],
    },
    {
      source: "gamma",
      listingUrl: "https://gamma.example.test/skills/check-links",
      rank: 3,
      version: "1.2.0",
      scores: [{ label: "quality", value: 4, max: 5 }],
    },
  ]);

  const refreshes2to3 = compareMergedListingMetadata(step2, step3);
  assert.equal(refreshes2to3.length, 1);
  assert.equal(refreshes2to3[0].id, target0.id);
  assert.deepEqual(refreshes2to3[0].changedFields, ["scores"]);

  // Step 4: restoring beta's original scale as well reproduces the baseline.
  const { merged: restoredFull } = mergeWithSnapshotCheck([
    alphaInitial,
    betaInitial,
    gammaInitial,
    control,
  ]);
  assert.deepEqual(restoredFull, step0);

  // Earlier cached input snapshots remain untouched throughout the sequence.
  assert.deepEqual(step0Input, snap0);
  assert.deepEqual(step1Input, snap1);
  assert.deepEqual(step2Input, snap2);
  assert.deepEqual(step3Input, snap3);
});

test("merged output and score-scale attribution are independent of input order", () => {
  const [alpha, beta, gamma] = makeTargetFixtures();
  const control = makeControlFixture();
  const alphaRefreshed = {
    ...alpha,
    scores: [{ label: "quality", value: 4, max: 10 }],
  };
  const betaWithoutScale = {
    ...beta,
    scores: [{ label: "quality", value: 4 }],
  };

  const states = [
    [alpha, beta, gamma, control],
    [alphaRefreshed, beta, gamma, control],
    [alphaRefreshed, betaWithoutScale, gamma, control],
    [alpha, betaWithoutScale, gamma, control],
  ];

  for (const state of states) {
    const forwardInput = structuredClone(state);
    const reversedInput = structuredClone(state).reverse();
    const forwardSnapshot = structuredClone(forwardInput);
    const reversedSnapshot = structuredClone(reversedInput);

    const forwardMerged = mergeListings(forwardInput);
    const reversedMerged = mergeListings(reversedInput);

    assert.deepEqual(reversedMerged, forwardMerged);
    assert.deepEqual(forwardInput, forwardSnapshot);
    assert.deepEqual(reversedInput, reversedSnapshot);
  }
});

test("unchanged control fixture never mixes its score scale into the target group", () => {
  const [alpha, beta, gamma] = makeTargetFixtures();
  const control = makeControlFixture();
  const merged = mergeListings([
    { ...alpha, scores: [{ label: "quality", value: 4, max: 100 }] },
    { ...beta, scores: [{ label: "quality", value: 4 }] },
    { ...gamma, scores: [{ label: "quality", value: 4, max: 20 }] },
    control,
  ]);

  assert.equal(merged.length, 2);
  const target = findByOriginPath(merged, TARGET_ORIGIN.path);
  const controlGroup = findByOriginPath(merged, CONTROL_ORIGIN.path);
  assert.deepEqual(target.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(controlGroup.foundOn, ["delta"]);
  assert.deepEqual(
    target.listings.map((entry) => [entry.source, entry.scores]),
    [
      ["alpha", [{ label: "quality", value: 4, max: 100 }]],
      ["beta", [{ label: "quality", value: 4 }]],
      ["gamma", [{ label: "quality", value: 4, max: 20 }]],
    ],
  );
  assert.deepEqual(
    controlGroup.listings.map((entry) => [entry.source, entry.scores]),
    [["delta", [{ label: "quality", value: 4, max: 5 }]]],
  );
});
