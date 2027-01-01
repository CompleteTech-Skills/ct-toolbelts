import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/release-skills";
const REPO_MIXED_CASE = "github.com/Example-Org/Release-Skills";
const PATH_ALPHA = "skills/alpha-release";
const PATH_BETA = "skills/beta-release";
const SHARED_HASH = "sha256:synthetic-identical-content-001";

function baseListings() {
  const folderAlpha = {
    source: "site-alpha",
    name: "alpha-release",
    listingUrl: "https://site-alpha.example/skills/alpha-release",
    repo: REPO,
    path: PATH_ALPHA,
    contentHash: SHARED_HASH,
    scores: [{ label: "quality", value: 90 }],
    tags: ["alpha", "release"],
  };

  const folderBeta = {
    source: "site-beta",
    name: "beta-release",
    listingUrl: "https://site-beta.example/skills/beta-release",
    repo: REPO,
    path: PATH_BETA,
    contentHash: SHARED_HASH,
    scores: [{ label: "quality", value: 84 }],
    tags: ["beta", "release"],
  };

  const thirdContentOnly = {
    source: "site-gamma",
    name: "gamma-catalog-alias",
    listingUrl: "https://site-gamma.example/catalog/gamma-catalog-alias",
    contentHash: SHARED_HASH,
    scores: [{ label: "relevance", value: 97 }],
    tags: ["gamma", "featured"],
  };

  return { folderAlpha, folderBeta, thirdContentOnly };
}

function withOrigin(listing, repo, path) {
  return {
    ...structuredClone(listing),
    repo,
    path,
  };
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const current = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([current, ...tail]);
    }
  }
  return result;
}

function findGroupByUrl(groups, listingUrl) {
  const matches = groups.filter((group) =>
    group.listings.some((entry) => entry.listingUrl === listingUrl),
  );
  assert.equal(matches.length, 1, `expected one group for ${listingUrl}`);
  return matches[0];
}

function assertAllOrdersMatch(snapshot, expected) {
  for (const ordered of permutations(snapshot)) {
    assert.deepEqual(mergeListings(ordered), expected);
  }
}

function assertContribution(group, expectedListings) {
  assert.deepEqual(group.listings, expectedListings);
  assert.deepEqual(
    group.listings.map((entry) => entry.name),
    expectedListings.map((entry) => entry.name),
  );
  assert.deepEqual(
    group.listings.map((entry) => entry.scores),
    expectedListings.map((entry) => entry.scores),
  );
  assert.deepEqual(
    group.listings.map((entry) => entry.tags),
    expectedListings.map((entry) => entry.tags),
  );
}

function replaySnapshots(snapshots) {
  return snapshots.map((snapshot) => mergeListings(structuredClone(snapshot)));
}

test("replaying snapshots keeps identical-content origins distinct until the third site reveals alpha", () => {
  const { folderAlpha, folderBeta, thirdContentOnly } = baseListings();
  const thirdAtAlpha = withOrigin(thirdContentOnly, REPO, PATH_ALPHA);

  const initialSnapshot = [folderAlpha, folderBeta, thirdContentOnly];
  const revealedSnapshot = [folderAlpha, folderBeta, thirdAtAlpha];
  const initialCopy = structuredClone(initialSnapshot);

  const [before, after] = replaySnapshots([initialSnapshot, revealedSnapshot]);
  const cleanFinal = mergeListings(revealedSnapshot);

  // Earlier snapshot keeps all three separate and unresolved for site-gamma.
  assert.equal(before.length, 3);
  const beforeAlpha = findGroupByUrl(before, folderAlpha.listingUrl);
  const beforeBeta = findGroupByUrl(before, folderBeta.listingUrl);
  const beforeGamma = findGroupByUrl(before, thirdContentOnly.listingUrl);
  assert.equal(
    new Set([beforeAlpha.id, beforeBeta.id, beforeGamma.id]).size,
    3,
  );
  assert.deepEqual(beforeAlpha.origin, { repo: REPO, path: PATH_ALPHA });
  assert.deepEqual(beforeBeta.origin, { repo: REPO, path: PATH_BETA });
  assert.equal(beforeGamma.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(beforeGamma), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["site-gamma"],
  });
  assertContribution(beforeAlpha, [folderAlpha]);
  assertContribution(beforeBeta, [folderBeta]);
  assertContribution(beforeGamma, [thirdContentOnly]);
  assertAllOrdersMatch(initialSnapshot, before);

  // Once site-gamma supplies alpha's origin, it contributes only to alpha.
  assert.deepEqual(after, cleanFinal);
  assert.equal(after.length, 2);
  const afterAlpha = findGroupByUrl(after, folderAlpha.listingUrl);
  const afterBeta = findGroupByUrl(after, folderBeta.listingUrl);
  assert.notEqual(afterAlpha.id, afterBeta.id);
  assert.equal(afterAlpha, findGroupByUrl(after, thirdAtAlpha.listingUrl));

  assert.deepEqual(afterAlpha.foundOn, ["site-alpha", "site-gamma"]);
  assert.deepEqual(afterAlpha.origin, { repo: REPO, path: PATH_ALPHA });
  assert.deepEqual(resolveMergedSkillOrigin(afterAlpha), {
    status: "resolved",
    repo: REPO,
    path: PATH_ALPHA,
    foundOn: ["site-alpha", "site-gamma"],
  });
  assertContribution(afterAlpha, [folderAlpha, thirdAtAlpha]);

  assert.deepEqual(afterBeta.foundOn, ["site-beta"]);
  assert.deepEqual(afterBeta.origin, { repo: REPO, path: PATH_BETA });
  assert.deepEqual(resolveMergedSkillOrigin(afterBeta), {
    status: "resolved",
    repo: REPO,
    path: PATH_BETA,
    foundOn: ["site-beta"],
  });
  assertContribution(afterBeta, [folderBeta]);

  // Order independence and immutability of earlier snapshot data.
  assertAllOrdersMatch(revealedSnapshot, cleanFinal);
  assert.deepEqual(initialSnapshot, initialCopy);
});

test("revealing the other origin attaches the third site only to beta across input orders", () => {
  const { folderAlpha, folderBeta, thirdContentOnly } = baseListings();
  const thirdAtBeta = withOrigin(thirdContentOnly, REPO_MIXED_CASE, PATH_BETA);

  const initialSnapshot = [folderBeta, thirdContentOnly, folderAlpha];
  const revealedSnapshot = [folderBeta, thirdAtBeta, folderAlpha];

  const [before, after] = replaySnapshots([initialSnapshot, revealedSnapshot]);
  const cleanFinal = mergeListings(revealedSnapshot);

  assert.equal(before.length, 3);
  assert.equal(
    findGroupByUrl(before, thirdContentOnly.listingUrl).origin,
    null,
  );

  assert.deepEqual(after, cleanFinal);
  assert.equal(after.length, 2);

  const afterAlpha = findGroupByUrl(after, folderAlpha.listingUrl);
  const afterBeta = findGroupByUrl(after, folderBeta.listingUrl);
  assert.notEqual(afterAlpha.id, afterBeta.id);
  assert.equal(afterBeta, findGroupByUrl(after, thirdAtBeta.listingUrl));

  assert.deepEqual(afterAlpha.foundOn, ["site-alpha"]);
  assert.deepEqual(afterAlpha.origin, { repo: REPO, path: PATH_ALPHA });
  assert.deepEqual(resolveMergedSkillOrigin(afterAlpha), {
    status: "resolved",
    repo: REPO,
    path: PATH_ALPHA,
    foundOn: ["site-alpha"],
  });
  assertContribution(afterAlpha, [folderAlpha]);

  assert.deepEqual(afterBeta.foundOn, ["site-beta", "site-gamma"]);
  assert.deepEqual(afterBeta.origin, { repo: REPO, path: PATH_BETA });
  assert.deepEqual(resolveMergedSkillOrigin(afterBeta), {
    status: "resolved",
    repo: REPO,
    path: PATH_BETA,
    foundOn: ["site-beta", "site-gamma"],
  });
  assertContribution(afterBeta, [folderBeta, thirdAtBeta]);

  assertAllOrdersMatch(revealedSnapshot, cleanFinal);
});

test("replaying unresolved then alpha then beta matches each clean snapshot merge", () => {
  const { folderAlpha, folderBeta, thirdContentOnly } = baseListings();
  const thirdAtAlpha = withOrigin(thirdContentOnly, REPO, PATH_ALPHA);
  const thirdAtBeta = withOrigin(thirdContentOnly, REPO, PATH_BETA);

  const snapshots = [
    [folderAlpha, folderBeta, thirdContentOnly],
    [folderAlpha, folderBeta, thirdAtAlpha],
    [folderAlpha, folderBeta, thirdAtBeta],
    [folderAlpha, folderBeta, thirdContentOnly],
  ];
  const frozenSnapshots = structuredClone(snapshots);

  const replayed = replaySnapshots(snapshots);
  assert.equal(replayed.length, 4);

  for (let index = 0; index < snapshots.length; index += 1) {
    assert.deepEqual(replayed[index], mergeListings(snapshots[index]));
    assert.deepEqual(snapshots[index], frozenSnapshots[index]);
  }

  assert.equal(replayed[0].length, 3);
  assert.equal(replayed[1].length, 2);
  assert.deepEqual(
    findGroupByUrl(replayed[1], folderAlpha.listingUrl).foundOn,
    ["site-alpha", "site-gamma"],
  );
  assert.deepEqual(findGroupByUrl(replayed[1], folderBeta.listingUrl).foundOn, [
    "site-beta",
  ]);

  assert.equal(replayed[2].length, 2);
  assert.deepEqual(
    findGroupByUrl(replayed[2], folderAlpha.listingUrl).foundOn,
    ["site-alpha"],
  );
  assert.deepEqual(findGroupByUrl(replayed[2], folderBeta.listingUrl).foundOn, [
    "site-beta",
    "site-gamma",
  ]);

  assert.equal(replayed[3].length, 3);
  assert.equal(
    findGroupByUrl(replayed[3], thirdContentOnly.listingUrl).origin,
    null,
  );
});

test("duplicate occurrences on the third site stay accurate through revelation and match a clean merge", () => {
  const { folderAlpha, folderBeta, thirdContentOnly } = baseListings();
  const secondGammaOccurrence = {
    source: "site-gamma",
    name: "gamma-secondary-alias",
    listingUrl: "https://site-gamma.example/catalog/gamma-secondary-alias",
    contentHash: SHARED_HASH,
    scores: [{ label: "relevance", value: 91 }],
    tags: ["gamma", "duplicate"],
  };

  const initialSnapshot = [
    folderAlpha,
    folderBeta,
    thirdContentOnly,
    secondGammaOccurrence,
  ];
  const revealedBothSnapshot = [
    folderAlpha,
    folderBeta,
    withOrigin(thirdContentOnly, REPO, PATH_ALPHA),
    withOrigin(secondGammaOccurrence, REPO, PATH_ALPHA),
  ];
  const revealedOneSnapshot = [
    folderAlpha,
    folderBeta,
    withOrigin(thirdContentOnly, REPO, PATH_BETA),
    secondGammaOccurrence,
  ];

  const [before, afterBoth, afterOne] = replaySnapshots([
    initialSnapshot,
    revealedBothSnapshot,
    revealedOneSnapshot,
  ]);

  // Initial ambiguous snapshot keeps both explicit origins and both site-gamma records separate.
  assert.equal(before.length, 4);
  assert.deepEqual(findGroupByUrl(before, folderAlpha.listingUrl).foundOn, [
    "site-alpha",
  ]);
  assert.deepEqual(findGroupByUrl(before, folderBeta.listingUrl).foundOn, [
    "site-beta",
  ]);
  assert.equal(
    findGroupByUrl(before, thirdContentOnly.listingUrl).origin,
    null,
  );
  assert.equal(
    findGroupByUrl(before, secondGammaOccurrence.listingUrl).origin,
    null,
  );
  assertAllOrdersMatch(initialSnapshot, before);

  // Revealing both occurrences for alpha deduplicates foundOn while preserving both listings.
  const cleanBoth = mergeListings(revealedBothSnapshot);
  assert.deepEqual(afterBoth, cleanBoth);
  assert.equal(afterBoth.length, 2);
  const bothAlpha = findGroupByUrl(afterBoth, folderAlpha.listingUrl);
  const bothBeta = findGroupByUrl(afterBoth, folderBeta.listingUrl);
  assert.deepEqual(bothAlpha.foundOn, ["site-alpha", "site-gamma"]);
  assert.deepEqual(bothAlpha.origin, { repo: REPO, path: PATH_ALPHA });
  assertContribution(bothAlpha, [
    folderAlpha,
    withOrigin(thirdContentOnly, REPO, PATH_ALPHA),
    withOrigin(secondGammaOccurrence, REPO, PATH_ALPHA),
  ]);
  assert.deepEqual(bothBeta.foundOn, ["site-beta"]);
  assertContribution(bothBeta, [folderBeta]);
  assertAllOrdersMatch(revealedBothSnapshot, cleanBoth);

  // Revealing only one occurrence attaches just that occurrence to beta and leaves the other unresolved.
  const cleanOne = mergeListings(revealedOneSnapshot);
  assert.deepEqual(afterOne, cleanOne);
  assert.equal(afterOne.length, 3);
  const oneAlpha = findGroupByUrl(afterOne, folderAlpha.listingUrl);
  const oneBeta = findGroupByUrl(afterOne, folderBeta.listingUrl);
  const oneUnresolved = findGroupByUrl(
    afterOne,
    secondGammaOccurrence.listingUrl,
  );
  assert.deepEqual(oneAlpha.foundOn, ["site-alpha"]);
  assertContribution(oneAlpha, [folderAlpha]);
  assert.deepEqual(oneBeta.foundOn, ["site-beta", "site-gamma"]);
  assertContribution(oneBeta, [
    folderBeta,
    withOrigin(thirdContentOnly, REPO, PATH_BETA),
  ]);
  assert.equal(oneUnresolved.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(oneUnresolved), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["site-gamma"],
  });
  assertContribution(oneUnresolved, [secondGammaOccurrence]);
  assertAllOrdersMatch(revealedOneSnapshot, cleanOne);
});
