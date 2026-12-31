import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/skills";
const HASH_A = "sha256:synthetic-content-a";
const HASH_B = "sha256:synthetic-content-b";
const HASH_INDEPENDENT = "sha256:synthetic-content-independent";
const URLS = {
  folderA: "https://alpha.example.test/skills/audit",
  folderB: "https://beta.example.test/skills/audit",
  hidden: "https://catalog.example.test/skills/audit",
  independent: "https://delta.example.test/skills/other-audit",
};

function listing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "audit",
    listingUrl,
    ...overrides,
  };
}

function snapshot(hashA, hashB, hiddenHash) {
  return [
    listing("alpha", URLS.folderA, {
      repo: REPO,
      path: "skills/folder-a",
      contentHash: hashA,
    }),
    listing("beta", URLS.folderB, {
      repo: REPO,
      path: "skills/folder-b",
      contentHash: hashB,
    }),
    listing("catalog", URLS.hidden, { contentHash: hiddenHash }),
    listing("delta", URLS.independent, {
      repo: "github.com/other-org/independent",
      path: "skills/independent",
      contentHash: HASH_INDEPENDENT,
    }),
  ];
}

function groupForUrl(groups, url) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `one group should contain ${url}`);
  return matches[0];
}

function assertSnapshotAccounting(input, groups) {
  const inputUrls = input.map((item) => item.listingUrl).sort();
  const mergedUrls = groups.flatMap((group) =>
    group.listings.map((item) => item.listingUrl),
  );
  assert.equal(new Set(inputUrls).size, input.length, "input URLs are unique");
  assert.equal(
    new Set(mergedUrls).size,
    input.length,
    "each input appears once",
  );
  assert.deepEqual(mergedUrls.sort(), inputUrls);
}

function assertSnapshotOrders(input, groups) {
  assert.deepEqual(mergeListings([...input].reverse()), groups);
  assert.deepEqual(
    mergeListings([...input.slice(2), ...input.slice(0, 2)]),
    groups,
  );
}

test("content-only origin attribution splits, switches folders, and is retired on rejoin", () => {
  const ambiguous = snapshot(HASH_A, HASH_A, HASH_A);
  const initiallyMerged = mergeListings(ambiguous);
  assertSnapshotAccounting(ambiguous, initiallyMerged);
  assertSnapshotOrders(ambiguous, initiallyMerged);

  const ambiguousA = groupForUrl(initiallyMerged, URLS.folderA);
  const ambiguousB = groupForUrl(initiallyMerged, URLS.folderB);
  const ambiguousHidden = groupForUrl(initiallyMerged, URLS.hidden);
  const independent = groupForUrl(initiallyMerged, URLS.independent);
  assert.notEqual(ambiguousA.id, ambiguousB.id);
  assert.notEqual(ambiguousA.id, ambiguousHidden.id);
  assert.notEqual(ambiguousB.id, ambiguousHidden.id);
  assert.deepEqual(ambiguousA.foundOn, ["alpha"]);
  assert.deepEqual(ambiguousB.foundOn, ["beta"]);
  assert.deepEqual(ambiguousHidden.foundOn, ["catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(ambiguousHidden), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog"],
  });
  assert.deepEqual(independent.foundOn, ["delta"]);
  assert.deepEqual(resolveMergedSkillOrigin(independent), {
    status: "resolved",
    repo: "github.com/other-org/independent",
    path: "skills/independent",
    foundOn: ["delta"],
  });

  const firstFolderMatch = snapshot(HASH_A, HASH_B, HASH_A);
  const firstMerged = mergeListings(firstFolderMatch);
  assertSnapshotAccounting(firstFolderMatch, firstMerged);
  assertSnapshotOrders(firstFolderMatch, firstMerged);
  const firstHidden = groupForUrl(firstMerged, URLS.hidden);
  assert.equal(firstHidden, groupForUrl(firstMerged, URLS.folderA));
  assert.notEqual(firstHidden.id, groupForUrl(firstMerged, URLS.folderB).id);
  assert.deepEqual(firstHidden.foundOn, ["alpha", "catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(firstHidden), {
    status: "resolved",
    repo: REPO,
    path: "skills/folder-a",
    foundOn: ["alpha", "catalog"],
  });
  assert.deepEqual(groupForUrl(firstMerged, URLS.folderB).foundOn, ["beta"]);
  assert.deepEqual(groupForUrl(firstMerged, URLS.independent).foundOn, [
    "delta",
  ]);

  const exchangedFolderMatch = snapshot(HASH_B, HASH_A, HASH_A);
  const exchangedMerged = mergeListings(exchangedFolderMatch);
  assertSnapshotAccounting(exchangedFolderMatch, exchangedMerged);
  assertSnapshotOrders(exchangedFolderMatch, exchangedMerged);
  const exchangedHidden = groupForUrl(exchangedMerged, URLS.hidden);
  assert.equal(exchangedHidden, groupForUrl(exchangedMerged, URLS.folderB));
  assert.notEqual(
    exchangedHidden.id,
    groupForUrl(exchangedMerged, URLS.folderA).id,
  );
  assert.deepEqual(exchangedHidden.foundOn, ["beta", "catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(exchangedHidden), {
    status: "resolved",
    repo: REPO,
    path: "skills/folder-b",
    foundOn: ["beta", "catalog"],
  });
  assert.deepEqual(groupForUrl(exchangedMerged, URLS.folderA).foundOn, [
    "alpha",
  ]);
  assert.deepEqual(groupForUrl(exchangedMerged, URLS.independent).foundOn, [
    "delta",
  ]);

  const rejoined = snapshot(HASH_A, HASH_A, HASH_A);
  const rejoinedMerged = mergeListings(rejoined);
  assertSnapshotAccounting(rejoined, rejoinedMerged);
  assertSnapshotOrders(rejoined, rejoinedMerged);
  const rejoinedHidden = groupForUrl(rejoinedMerged, URLS.hidden);
  assert.deepEqual(rejoinedHidden.foundOn, ["catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(rejoinedHidden), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog"],
  });
  assert.notEqual(
    rejoinedHidden.id,
    groupForUrl(rejoinedMerged, URLS.folderA).id,
  );
  assert.notEqual(
    rejoinedHidden.id,
    groupForUrl(rejoinedMerged, URLS.folderB).id,
  );
  assert.deepEqual(groupForUrl(rejoinedMerged, URLS.independent).foundOn, [
    "delta",
  ]);
});
