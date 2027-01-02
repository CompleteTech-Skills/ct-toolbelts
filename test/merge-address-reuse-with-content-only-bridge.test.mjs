import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  mergeReusedListingAddresses,
  reusedListingAddressKey,
} from "../packages/core/src/merge-reused-listing-address.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/skills";
const HASH = "sha256:synthetic-shared-content";
const FOLDER_A_URL = "https://alpha.example.test/skills/audit";
const REUSED_URL = "https://catalog.example.test/listings/audit";
const FOLDER_B_URL = "https://beta.example.test/skills/audit";

function listing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "audit",
    listingUrl,
    contentHash: HASH,
    ...overrides,
  };
}

function onlyGroupForListing(groups, listing) {
  const matches = groups.filter((group) => group.listings.includes(listing));
  assert.equal(matches.length, 1, "expected one merged group for listing");
  return matches[0];
}

function assertInputsAppearOnce(input, groups) {
  const preserved = groups.flatMap((group) => group.listings);
  assert.equal(preserved.length, input.length);
  for (const item of input) {
    assert.equal(
      preserved.filter((candidate) => candidate === item).length,
      1,
      `each input listing object should appear exactly once: ${item.source} ${item.listingUrl}`,
    );
  }
}

function assertMergeOrderIndependent(input, expected) {
  assert.deepEqual(mergeListings([...input].reverse()), expected);
  assert.deepEqual(mergeListings([...input.slice(1), input[0]]), expected);
  assert.deepEqual(
    [...mergeReusedListingAddresses([...input].reverse())],
    [...mergeReusedListingAddresses(input)],
  );
}

const reusedKey = reusedListingAddressKey("catalog", REUSED_URL);

test("content-only bridge loses to ambiguity, then explicit path evidence restores attribution", () => {
  const folderA = listing("alpha", FOLDER_A_URL, {
    repo: REPO,
    path: "skills/folder-a",
  });
  const hidden = listing("catalog", REUSED_URL);

  const firstStage = [folderA, hidden];
  const firstMerged = mergeListings(firstStage);
  assertInputsAppearOnce(firstStage, firstMerged);
  assertMergeOrderIndependent(firstStage, firstMerged);
  const firstHidden = onlyGroupForListing(firstMerged, hidden);
  assert.equal(firstHidden, onlyGroupForListing(firstMerged, folderA));
  assert.deepEqual(firstHidden.foundOn, ["alpha", "catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(firstHidden), {
    status: "resolved",
    repo: REPO,
    path: "skills/folder-a",
    foundOn: ["alpha", "catalog"],
  });
  assert.equal(mergeReusedListingAddresses(firstStage).has(reusedKey), false);

  const folderB = listing("catalog", REUSED_URL, {
    repo: REPO,
    path: "skills/folder-b",
  });
  const secondStage = [folderA, hidden, folderB];
  const secondMerged = mergeListings(secondStage);
  assertInputsAppearOnce(secondStage, secondMerged);
  assertMergeOrderIndependent(secondStage, secondMerged);
  const secondHidden = onlyGroupForListing(secondMerged, hidden);
  assert.notEqual(
    secondHidden.id,
    onlyGroupForListing(secondMerged, folderA).id,
  );
  assert.notEqual(
    secondHidden.id,
    onlyGroupForListing(secondMerged, folderB).id,
  );
  assert.deepEqual(secondHidden.foundOn, ["catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(secondHidden), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog"],
  });
  const secondAddress = mergeReusedListingAddresses(secondStage).get(reusedKey);
  assert.ok(secondAddress);
  assert.equal(secondAddress.status, "unresolved");
  assert.equal(secondAddress.results.length, 2);
  assert.deepEqual(
    secondAddress.results
      .map((result) => result.folders)
      .sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      ),
    [[], [{ repo: REPO, path: "skills/folder-b" }]],
  );

  const restoredHidden = listing("catalog", REUSED_URL, {
    repo: REPO,
    path: "skills/folder-a",
  });
  const thirdStage = [folderA, restoredHidden, folderB];
  const thirdMerged = mergeListings(thirdStage);
  assertInputsAppearOnce(thirdStage, thirdMerged);
  assertMergeOrderIndependent(thirdStage, thirdMerged);
  const restoredGroup = onlyGroupForListing(thirdMerged, restoredHidden);
  assert.equal(restoredGroup, onlyGroupForListing(thirdMerged, folderA));
  assert.deepEqual(restoredGroup.foundOn, ["alpha", "catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(restoredGroup), {
    status: "resolved",
    repo: REPO,
    path: "skills/folder-a",
    foundOn: ["alpha", "catalog"],
  });
  const thirdAddress = mergeReusedListingAddresses(thirdStage).get(reusedKey);
  assert.ok(thirdAddress);
  assert.equal(thirdAddress.status, "confirmed-differences");
  assert.equal(thirdAddress.results.length, 2);
  assert.deepEqual(
    thirdAddress.results
      .map((result) => result.folders)
      .sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      ),
    [
      [{ repo: REPO, path: "skills/folder-a" }],
      [{ repo: REPO, path: "skills/folder-b" }],
    ],
  );
  assert.deepEqual(
    thirdAddress.results.map((result) => result.names),
    [["audit"], ["audit"]],
  );
});
