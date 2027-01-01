import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainListingMergeWitnesses } from "../packages/core/src/merge-listing-witnesses.ts";
import { compareSourceContributionRemoval } from "../packages/core/src/merge-source-contribution-removal.ts";

const REPO = "github.com/example-org/skills";
const SHARED_HASH = "sha256:shared-content";
const OTHER_HASH = "sha256:different-content";

const original = {
  source: "origin-site",
  name: "audit-skill",
  listingUrl: "https://origin.example/skills/audit-skill",
  repo: REPO,
  path: "skills/audit-skill",
  contentHash: SHARED_HASH,
};
const retainedA = {
  source: "catalog-a",
  name: "audit-skill",
  listingUrl: "https://a.example/listings/audit-skill",
  contentHash: SHARED_HASH,
};
const retainedB = {
  source: "catalog-b",
  name: "audit-skill",
  listingUrl: "https://b.example/listings/audit-skill",
  contentHash: SHARED_HASH,
};
const namesake = {
  source: "catalog-c",
  name: "audit-skill",
  listingUrl: "https://c.example/listings/audit-skill",
  repo: REPO,
  path: "examples/audit-skill",
  contentHash: OTHER_HASH,
};
const restored = {
  ...original,
  listingUrl: "https://origin.example/recovered/audit-skill",
};

function analyze(listings) {
  const merged = mergeListings(listings);
  return {
    merged,
    witnesses: explainListingMergeWitnesses(listings, merged),
  };
}

function groupFor(analysis, listing) {
  const group = analysis.merged.find((candidate) =>
    candidate.listings.includes(listing),
  );
  assert.ok(group, `missing merged group for ${listing.source}`);
  const explanation = analysis.witnesses.find((candidate) =>
    candidate.witnesses.some((witness) => witness.listing === listing),
  );
  assert.ok(explanation, `missing witness group for ${listing.source}`);
  const witness = explanation.witnesses.find(
    (candidate) => candidate.listing === listing,
  );
  assert.ok(witness);
  assert.equal(explanation.id, group.id);
  return { group, witness };
}

function summarize(analysis) {
  return analysis.merged.map((group) => ({
    id: group.id,
    name: group.name,
    origin: group.origin,
    foundOn: group.foundOn,
    listings: group.listings.map((listing) => listing.listingUrl),
    witnesses: analysis.witnesses
      .find((entry) => entry.id === group.id)
      .witnesses.map((witness) => ({
        listingUrl: witness.listing.listingUrl,
        evidence: witness.evidence,
        connectedThrough: witness.connectedThrough,
      })),
  }));
}

test("withdrawing and restoring the only repository listing reconciles groups and evidence", () => {
  const beforeListings = [original, retainedA, retainedB, namesake];
  const withdrawnListings = [retainedA, retainedB, namesake];
  const restoredListings = [restored, retainedA, retainedB, namesake];

  const before = analyze(beforeListings);
  assert.equal(before.merged.length, 2);
  const originalGroup = groupFor(before, original).group;
  assert.deepEqual(originalGroup.foundOn, [
    "catalog-a",
    "catalog-b",
    "origin-site",
  ]);
  assert.deepEqual(originalGroup.origin, {
    repo: REPO,
    path: "skills/audit-skill",
  });
  assert.equal(
    groupFor(before, namesake).group.origin.path,
    "examples/audit-skill",
  );

  const withdrawn = analyze(withdrawnListings);
  assert.equal(withdrawn.merged.length, 2);
  const contentA = groupFor(withdrawn, retainedA);
  const contentB = groupFor(withdrawn, retainedB);
  assert.equal(contentA.group.id, contentB.group.id);
  assert.equal(contentA.group.origin, null);
  assert.deepEqual(contentA.group.foundOn, ["catalog-a", "catalog-b"]);
  assert.deepEqual(contentA.witness.evidence, [
    { listingUrl: retainedB.listingUrl, kind: "content-hash" },
  ]);
  assert.deepEqual(contentB.witness.evidence, [
    { listingUrl: retainedA.listingUrl, kind: "content-hash" },
  ]);
  assert.deepEqual(contentA.witness.connectedThrough, []);
  assert.deepEqual(groupFor(withdrawn, namesake).group.origin, {
    repo: REPO,
    path: "examples/audit-skill",
  });

  const removal = compareSourceContributionRemoval({
    before: beforeListings,
    after: withdrawnListings,
    skippedSource: "origin-site",
  });
  const lostOrigin = removal.entries.find((entry) =>
    entry.beforeFoundOn.includes("origin-site"),
  );
  assert.ok(lostOrigin);
  assert.equal(lostOrigin.kind, "ambiguous");
  assert.deepEqual(lostOrigin.retainedSources, ["catalog-a", "catalog-b"]);
  assert.deepEqual(lostOrigin.lostSources, ["origin-site"]);
  assert.deepEqual(lostOrigin.afterAttribution, {
    status: "unresolved",
    reason: "no-original-repository",
  });
  assert.equal(lostOrigin.afterGroups[0].id, contentA.group.id);
  assert.equal(
    removal.entries.find((entry) => entry.beforeFoundOn.includes("catalog-c"))
      .kind,
    "unchanged",
  );

  const recovered = analyze(restoredListings);
  assert.equal(recovered.merged.length, 2);
  const recoveredA = groupFor(recovered, retainedA);
  const recoveredB = groupFor(recovered, retainedB);
  assert.equal(recoveredA.group.id, recoveredB.group.id);
  assert.deepEqual(recoveredA.group.origin, {
    repo: REPO,
    path: "skills/audit-skill",
  });
  assert.deepEqual(recoveredA.group.foundOn, [
    "catalog-a",
    "catalog-b",
    "origin-site",
  ]);
  assert.deepEqual(groupFor(recovered, restored).witness.evidence, [
    { listingUrl: retainedA.listingUrl, kind: "content-hash" },
    { listingUrl: retainedB.listingUrl, kind: "content-hash" },
  ]);
  assert.deepEqual(recoveredA.witness.evidence, [
    { listingUrl: retainedB.listingUrl, kind: "content-hash" },
    { listingUrl: restored.listingUrl, kind: "content-hash" },
  ]);
  assert.deepEqual(recoveredB.witness.evidence, [
    { listingUrl: retainedA.listingUrl, kind: "content-hash" },
    { listingUrl: restored.listingUrl, kind: "content-hash" },
  ]);
  assert.deepEqual(groupFor(recovered, namesake).group.origin, {
    repo: REPO,
    path: "examples/audit-skill",
  });

  const recovery = compareSourceContributionRemoval({
    before: withdrawnListings,
    after: restoredListings,
    skippedSource: "origin-site",
  });
  const regained = recovery.entries.find((entry) =>
    entry.beforeFoundOn.includes("catalog-a"),
  );
  assert.ok(regained);
  assert.equal(regained.kind, "recovered");
  assert.deepEqual(regained.gainedSources, ["origin-site"]);
  assert.deepEqual(regained.afterAttribution, {
    status: "resolved",
    repo: REPO,
    path: "skills/audit-skill",
  });

  assert.deepEqual(
    summarize(analyze([...beforeListings].reverse())),
    summarize(before),
  );
  assert.deepEqual(
    summarize(analyze([...withdrawnListings].reverse())),
    summarize(withdrawn),
  );
  assert.deepEqual(
    summarize(analyze([...restoredListings].reverse())),
    summarize(recovered),
  );
  assert.deepEqual(
    compareSourceContributionRemoval({
      before: [...beforeListings].reverse(),
      after: [...withdrawnListings].reverse(),
      skippedSource: "origin-site",
    }).entries.map((entry) => [
      entry.kind,
      entry.beforeAttribution,
      entry.afterAttribution,
    ]),
    removal.entries.map((entry) => [
      entry.kind,
      entry.beforeAttribution,
      entry.afterAttribution,
    ]),
  );
  assert.deepEqual(
    compareSourceContributionRemoval({
      before: [...withdrawnListings].reverse(),
      after: [...restoredListings].reverse(),
      skippedSource: "origin-site",
    }).entries.map((entry) => [
      entry.kind,
      entry.beforeAttribution,
      entry.afterAttribution,
    ]),
    recovery.entries.map((entry) => [
      entry.kind,
      entry.beforeAttribution,
      entry.afterAttribution,
    ]),
  );
});
