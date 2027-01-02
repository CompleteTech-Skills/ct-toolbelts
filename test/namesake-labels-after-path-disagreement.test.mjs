import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { disambiguateMergedListingNames } from "../packages/core/src/merge-name-disambiguation.ts";
import { compareSourcePathsAcrossSnapshots } from "../packages/core/src/merge-source-path-disagreement.ts";

const mainRepo = "github.com/example/mono";
const unrelatedRepo = "github.com/other/skills";
const skillName = "shared-skill";
const alphaPath = "teams/alpha/shared-skill";
const betaPath = "teams/beta/shared-skill";
const unrelatedPath = "teams/alpha/shared-skill";

function makeListing(source, path, overrides = {}) {
  return {
    source,
    name: skillName,
    listingUrl: `https://${source}.example/${skillName}`,
    repo: mainRepo,
    path,
    ...overrides,
  };
}

function unrelatedListing() {
  return makeListing("site-other", unrelatedPath, {
    repo: unrelatedRepo,
  });
}

function originKey(repo, path) {
  return `${repo}\0${path}`;
}

function indexByOrigin(results) {
  const byOrigin = new Map();
  for (const item of results) {
    assert.ok(item.origin, `expected resolved origin for ${item.id}`);
    assert.ok(
      item.origin.path !== undefined,
      `expected resolved path for ${item.id}`,
    );
    const key = originKey(item.origin.repo, item.origin.path);
    assert.equal(byOrigin.has(key), false, `duplicate origin ${key}`);
    byOrigin.set(key, item);
  }
  return byOrigin;
}

function indexComparisons(explanation) {
  const byKey = new Map();
  for (const entry of explanation.comparisons) {
    const key = `${entry.repo}\0${entry.name}`;
    assert.equal(byKey.has(key), false, `duplicate comparison ${key}`);
    byKey.set(key, entry);
  }
  return byKey;
}

function snapshot(listings) {
  const merged = mergeListings(listings);
  const labeled = disambiguateMergedListingNames(merged);
  return { merged, labeled, byOrigin: indexByOrigin(labeled) };
}

function assertAttribution(item, expectedSources) {
  assert.deepEqual(item.foundOn, expectedSources);
  assert.deepEqual(
    item.listings.map((entry) => entry.source).sort(),
    [...expectedSources].sort(),
  );
}

function assertDistinctLabels(results) {
  const labels = results.map((item) => item.label);
  assert.equal(new Set(labels).size, labels.length);
}

test("labels split on folder disagreement and drop obsolete distinction on reunion", () => {
  const agreed = [
    makeListing("site-a", alphaPath),
    makeListing("site-b", alphaPath),
    unrelatedListing(),
  ];
  const split = [
    makeListing("site-a", alphaPath),
    makeListing("site-b", betaPath),
    unrelatedListing(),
  ];
  const reunited = [
    makeListing("site-a", alphaPath),
    makeListing("site-b", alphaPath),
    unrelatedListing(),
  ];

  const first = snapshot(agreed);
  const second = snapshot(split);
  const third = snapshot(reunited);

  // Initial agreement: main repo and unrelated repo stay separate with repo suffixes.
  assert.equal(first.labeled.length, 2);
  assertDistinctLabels(first.labeled);
  const firstMain = first.byOrigin.get(originKey(mainRepo, alphaPath));
  const firstOther = first.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.ok(firstMain);
  assert.ok(firstOther);
  assert.notEqual(firstMain.id, firstOther.id);
  assertAttribution(firstMain, ["site-a", "site-b"]);
  assertAttribution(firstOther, ["site-other"]);
  assert.equal(firstMain.label, `${skillName} — ${skillName} (${mainRepo})`);
  assert.equal(
    firstOther.label,
    `${skillName} — ${skillName} (${unrelatedRepo})`,
  );

  // Split: compareSourcePathsAcrossSnapshots flags disagreement only on mainRepo.
  const toSplit = indexComparisons(
    compareSourcePathsAcrossSnapshots(first.merged, second.merged),
  );
  const mainSplitCmp = toSplit.get(`${mainRepo}\0${skillName}`);
  const otherSplitCmp = toSplit.get(`${unrelatedRepo}\0${skillName}`);
  assert.equal(mainSplitCmp.previous.disagrees, false);
  assert.equal(mainSplitCmp.refreshed.disagrees, true);
  assert.deepEqual(mainSplitCmp.refreshed.disagreeingSources, [
    "site-a",
    "site-b",
  ]);
  assert.deepEqual(mainSplitCmp.refreshed.paths, [
    { path: alphaPath, sources: ["site-a"] },
    { path: betaPath, sources: ["site-b"] },
  ]);
  assert.equal(otherSplitCmp.refreshed.disagrees, false);
  assert.deepEqual(otherSplitCmp.refreshed.paths, [
    { path: unrelatedPath, sources: ["site-other"] },
  ]);

  // Split labels distinguish alpha vs beta and retain the unrelated repo.
  assert.equal(second.labeled.length, 3);
  assertDistinctLabels(second.labeled);
  const splitAlpha = second.byOrigin.get(originKey(mainRepo, alphaPath));
  const splitBeta = second.byOrigin.get(originKey(mainRepo, betaPath));
  const splitOther = second.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.ok(splitAlpha);
  assert.ok(splitBeta);
  assert.ok(splitOther);
  assert.equal(new Set([splitAlpha.id, splitBeta.id, splitOther.id]).size, 3);
  assertAttribution(splitAlpha, ["site-a"]);
  assertAttribution(splitBeta, ["site-b"]);
  assertAttribution(splitOther, ["site-other"]);
  assert.equal(
    splitAlpha.label,
    `${skillName} — alpha/${skillName} (${mainRepo})`,
  );
  assert.equal(splitBeta.label, `${skillName} — beta/shared-skill`);
  assert.equal(
    splitOther.label,
    `${skillName} — alpha/${skillName} (${unrelatedRepo})`,
  );
  assert.equal(splitOther.id, firstOther.id);

  // Reunion: disagreement clears and obsolete beta distinction disappears.
  const toReunion = indexComparisons(
    compareSourcePathsAcrossSnapshots(second.merged, third.merged),
  );
  const mainReunionCmp = toReunion.get(`${mainRepo}\0${skillName}`);
  const otherReunionCmp = toReunion.get(`${unrelatedRepo}\0${skillName}`);
  assert.equal(mainReunionCmp.previous.disagrees, true);
  assert.equal(mainReunionCmp.refreshed.disagrees, false);
  assert.deepEqual(mainReunionCmp.refreshed.disagreeingSources, []);
  assert.deepEqual(mainReunionCmp.refreshed.paths, [
    { path: alphaPath, sources: ["site-a", "site-b"] },
  ]);
  assert.equal(otherReunionCmp.refreshed.disagrees, false);

  assert.equal(third.labeled.length, 2);
  assertDistinctLabels(third.labeled);
  assert.equal(third.byOrigin.has(originKey(mainRepo, betaPath)), false);
  const reunitedMain = third.byOrigin.get(originKey(mainRepo, alphaPath));
  const reunitedOther = third.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.equal(reunitedMain.id, firstMain.id);
  assert.equal(reunitedOther.id, firstOther.id);
  assertAttribution(reunitedMain, ["site-a", "site-b"]);
  assertAttribution(reunitedOther, ["site-other"]);
  assert.equal(reunitedMain.label, firstMain.label);
  assert.equal(reunitedOther.label, firstOther.label);

  // Identity, attribution, and labels do not depend on input order or output rank.
  const reversedSplit = snapshot([...split].reverse());
  const reversedAlpha = reversedSplit.byOrigin.get(
    originKey(mainRepo, alphaPath),
  );
  const reversedBeta = reversedSplit.byOrigin.get(
    originKey(mainRepo, betaPath),
  );
  const reversedOther = reversedSplit.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.deepEqual(
    {
      id: reversedAlpha.id,
      label: reversedAlpha.label,
      foundOn: reversedAlpha.foundOn,
    },
    { id: splitAlpha.id, label: splitAlpha.label, foundOn: splitAlpha.foundOn },
  );
  assert.deepEqual(
    {
      id: reversedBeta.id,
      label: reversedBeta.label,
      foundOn: reversedBeta.foundOn,
    },
    { id: splitBeta.id, label: splitBeta.label, foundOn: splitBeta.foundOn },
  );
  assert.deepEqual(
    {
      id: reversedOther.id,
      label: reversedOther.label,
      foundOn: reversedOther.foundOn,
    },
    { id: splitOther.id, label: splitOther.label, foundOn: splitOther.foundOn },
  );
});

test("reunion with one site absent drops obsolete folder or repo distinction", () => {
  const split = [
    makeListing("site-a", alphaPath),
    makeListing("site-b", betaPath),
    unrelatedListing(),
  ];
  const onlyA = [makeListing("site-a", alphaPath), unrelatedListing()];
  const onlyB = [makeListing("site-b", betaPath), unrelatedListing()];

  const splitSnap = snapshot(split);
  const onlyASnap = snapshot(onlyA);
  const onlyBSnap = snapshot(onlyB);

  // When site-b is absent, beta disappears and site-a remains distinct from unrelatedRepo.
  const cmpA = indexComparisons(
    compareSourcePathsAcrossSnapshots(splitSnap.merged, onlyASnap.merged),
  ).get(`${mainRepo}\0${skillName}`);
  assert.equal(cmpA.previous.disagrees, true);
  assert.equal(cmpA.refreshed.disagrees, false);
  assert.deepEqual(cmpA.refreshed.paths, [
    { path: alphaPath, sources: ["site-a"] },
  ]);

  assert.equal(onlyASnap.labeled.length, 2);
  assertDistinctLabels(onlyASnap.labeled);
  assert.equal(onlyASnap.byOrigin.has(originKey(mainRepo, betaPath)), false);
  const remainingA = onlyASnap.byOrigin.get(originKey(mainRepo, alphaPath));
  const otherAfterA = onlyASnap.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.notEqual(remainingA.id, otherAfterA.id);
  assertAttribution(remainingA, ["site-a"]);
  assertAttribution(otherAfterA, ["site-other"]);
  assert.equal(remainingA.label, `${skillName} — ${skillName} (${mainRepo})`);
  assert.equal(
    otherAfterA.label,
    `${skillName} — ${skillName} (${unrelatedRepo})`,
  );

  // When site-a is absent, alpha collision with unrelatedRepo clears and repo suffix drops.
  const cmpB = indexComparisons(
    compareSourcePathsAcrossSnapshots(splitSnap.merged, onlyBSnap.merged),
  ).get(`${mainRepo}\0${skillName}`);
  assert.equal(cmpB.previous.disagrees, true);
  assert.equal(cmpB.refreshed.disagrees, false);
  assert.deepEqual(cmpB.refreshed.paths, [
    { path: betaPath, sources: ["site-b"] },
  ]);

  assert.equal(onlyBSnap.labeled.length, 2);
  assertDistinctLabels(onlyBSnap.labeled);
  assert.equal(onlyBSnap.byOrigin.has(originKey(mainRepo, alphaPath)), false);
  const remainingB = onlyBSnap.byOrigin.get(originKey(mainRepo, betaPath));
  const otherAfterB = onlyBSnap.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.notEqual(remainingB.id, otherAfterB.id);
  assertAttribution(remainingB, ["site-b"]);
  assertAttribution(otherAfterB, ["site-other"]);
  assert.equal(remainingB.label, `${skillName} — beta/shared-skill`);
  assert.equal(otherAfterB.label, `${skillName} — alpha/shared-skill`);
});

test("renamed listing at the original address drops obsolete namesake distinction", () => {
  const split = [
    makeListing("site-a", alphaPath),
    makeListing("site-b", betaPath),
    unrelatedListing(),
  ];
  const renamedAtBeta = [
    makeListing("site-a", alphaPath),
    makeListing("site-b", betaPath, {
      name: "renamed-skill",
      listingUrl: `https://site-b.example/${skillName}`,
    }),
    unrelatedListing(),
  ];
  const renamedAtOriginalFolder = [
    makeListing("site-a", alphaPath),
    makeListing("site-b", alphaPath, {
      name: "renamed-skill",
      listingUrl: `https://site-b.example/${skillName}`,
    }),
    unrelatedListing(),
  ];

  const splitSnap = snapshot(split);
  const betaSnap = snapshot(renamedAtBeta);
  const reunitedRenamedSnap = snapshot(renamedAtOriginalFolder);

  // Renamed listing at the split folder leaves the namesake group with two results.
  const cmpBeta = indexComparisons(
    compareSourcePathsAcrossSnapshots(splitSnap.merged, betaSnap.merged),
  );
  const sharedCmp = cmpBeta.get(`${mainRepo}\0${skillName}`);
  const renamedCmp = cmpBeta.get(`${mainRepo}\0renamed-skill`);
  assert.equal(sharedCmp.previous.disagrees, true);
  assert.equal(sharedCmp.refreshed.disagrees, false);
  assert.deepEqual(sharedCmp.refreshed.paths, [
    { path: alphaPath, sources: ["site-a"] },
  ]);
  assert.equal(renamedCmp.refreshed.disagrees, false);
  assert.deepEqual(renamedCmp.refreshed.paths, [
    { path: betaPath, sources: ["site-b"] },
  ]);

  assert.equal(betaSnap.labeled.length, 3);
  assertDistinctLabels(betaSnap.labeled);
  const betaMain = betaSnap.byOrigin.get(originKey(mainRepo, alphaPath));
  const betaRenamed = betaSnap.byOrigin.get(originKey(mainRepo, betaPath));
  const betaOther = betaSnap.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.equal(new Set([betaMain.id, betaRenamed.id, betaOther.id]).size, 3);
  assertAttribution(betaMain, ["site-a"]);
  assertAttribution(betaRenamed, ["site-b"]);
  assertAttribution(betaOther, ["site-other"]);
  assert.equal(betaRenamed.name, "renamed-skill");
  assert.equal(betaRenamed.disambiguation, "none");
  assert.equal(betaRenamed.label, "renamed-skill");
  assert.equal(betaMain.label, `${skillName} — ${skillName} (${mainRepo})`);
  assert.equal(
    betaOther.label,
    `${skillName} — ${skillName} (${unrelatedRepo})`,
  );

  // Renamed listing back at the original folder merges by repo and path while keeping unrelated repo separate.
  const cmpReunited = indexComparisons(
    compareSourcePathsAcrossSnapshots(
      betaSnap.merged,
      reunitedRenamedSnap.merged,
    ),
  );
  assert.equal(
    cmpReunited.get(`${mainRepo}\0${skillName}`).refreshed.disagrees,
    false,
  );
  assert.equal(
    cmpReunited.get(`${mainRepo}\0renamed-skill`).refreshed.disagrees,
    false,
  );
  assert.equal(
    cmpReunited.get(`${unrelatedRepo}\0${skillName}`).refreshed.disagrees,
    false,
  );

  assert.equal(reunitedRenamedSnap.labeled.length, 2);
  assertDistinctLabels(reunitedRenamedSnap.labeled);
  assert.equal(
    reunitedRenamedSnap.byOrigin.has(originKey(mainRepo, betaPath)),
    false,
  );
  const mergedMain = reunitedRenamedSnap.byOrigin.get(
    originKey(mainRepo, alphaPath),
  );
  const mergedOther = reunitedRenamedSnap.byOrigin.get(
    originKey(unrelatedRepo, unrelatedPath),
  );
  assert.notEqual(mergedMain.id, mergedOther.id);
  assertAttribution(mergedMain, ["site-a", "site-b"]);
  assertAttribution(mergedOther, ["site-other"]);
  assert.equal(mergedMain.label, `${skillName} — ${skillName} (${mainRepo})`);
  assert.equal(
    mergedOther.label,
    `${skillName} — ${skillName} (${unrelatedRepo})`,
  );
});
