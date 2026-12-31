import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const SHARED_NAME = "fixture-migrated-skill";
const REPO_A = "github.com/example-alpha/skills";
const REPO_B = "github.com/example-beta/skills";
const SHARED_FOLDER = "skills/fixture-migrated-skill";
const SAME_REPO = "github.com/example-shared/skills";
const FOLDER_A = "collections/alpha/fixture-migrated-skill";
const FOLDER_B = "collections/beta/fixture-migrated-skill";

const REV_A1 = "fixture-rev-a1";
const REV_B1 = "fixture-rev-b1";
const REV_SHARED = "fixture-rev-shared";
const REV_A2 = "fixture-rev-a2";
const REV_B2 = "fixture-rev-b2";

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: SHARED_NAME,
  listingUrl,
  ...overrides,
});

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (rest) => [value, ...rest],
    ),
  );
}

function summarize(listings) {
  return mergeListings(listings).map((group) => ({
    origin: group.origin,
    foundOn: group.foundOn,
    resolved: resolveMergedSkillOrigin(group),
    listings: group.listings.map(
      ({ source, listingUrl, repo, path, contentHash }) => ({
        source,
        listingUrl,
        repo: repo ?? null,
        path: path ?? null,
        contentHash: contentHash ?? null,
      }),
    ),
  }));
}

function findGroupByUrl(groups, listingUrl) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(
    matches.length,
    1,
    `expected exactly one group for ${listingUrl}`,
  );
  return matches[0];
}

function assertPermutationInvariant(listings) {
  const baseline = summarize(listings);
  const fullBaseline = mergeListings(listings);
  for (const order of permutations(listings)) {
    assert.deepEqual(mergeListings(order), fullBaseline);
    assert.deepEqual(summarize(order), baseline);
  }
  return fullBaseline;
}

test("migrates a repo-free listing between two repos across independent snapshots", () => {
  const snapshotA = [
    listing("origin-a", "https://origin-a.example/skill", {
      repo: REPO_A,
      path: SHARED_FOLDER,
      contentHash: REV_A1,
    }),
    listing("origin-b", "https://origin-b.example/skill", {
      repo: REPO_B,
      path: SHARED_FOLDER,
      contentHash: REV_B1,
    }),
    listing("catalog-mirror", "https://catalog.example/skill", {
      contentHash: REV_A1,
    }),
  ];

  const snapshotShared = [
    listing("origin-a", "https://origin-a.example/skill", {
      repo: REPO_A,
      path: SHARED_FOLDER,
      contentHash: REV_SHARED,
    }),
    listing("origin-b", "https://origin-b.example/skill", {
      repo: REPO_B,
      path: SHARED_FOLDER,
      contentHash: REV_SHARED,
    }),
    listing("catalog-mirror", "https://catalog.example/skill", {
      contentHash: REV_SHARED,
    }),
  ];

  const snapshotB = [
    listing("origin-a", "https://origin-a.example/skill", {
      repo: REPO_A,
      path: SHARED_FOLDER,
      contentHash: REV_A2,
    }),
    listing("origin-b", "https://origin-b.example/skill", {
      repo: REPO_B,
      path: SHARED_FOLDER,
      contentHash: REV_B2,
    }),
    listing("catalog-mirror", "https://catalog.example/skill", {
      contentHash: REV_B2,
    }),
  ];

  // Snapshot 1: different content; hidden listing uniquely matches origin-a.
  const mergedA = assertPermutationInvariant(snapshotA);
  assert.equal(mergedA.length, 2);
  const groupA1 = findGroupByUrl(mergedA, "https://origin-a.example/skill");
  const groupB1 = findGroupByUrl(mergedA, "https://origin-b.example/skill");
  assert.notEqual(groupA1.id, groupB1.id);
  assert.equal(
    groupA1.id,
    findGroupByUrl(mergedA, "https://catalog.example/skill").id,
  );
  assert.deepEqual(resolveMergedSkillOrigin(groupA1), {
    status: "resolved",
    repo: REPO_A,
    path: SHARED_FOLDER,
    foundOn: ["catalog-mirror", "origin-a"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(groupB1), {
    status: "resolved",
    repo: REPO_B,
    path: SHARED_FOLDER,
    foundOn: ["origin-b"],
  });

  // Snapshot 2: identical content; explicit folders remain distinct and hidden listing stays unattributed.
  const mergedShared = assertPermutationInvariant(snapshotShared);
  assert.equal(mergedShared.length, 3);
  const groupA2 = findGroupByUrl(
    mergedShared,
    "https://origin-a.example/skill",
  );
  const groupB2 = findGroupByUrl(
    mergedShared,
    "https://origin-b.example/skill",
  );
  const groupHidden2 = findGroupByUrl(
    mergedShared,
    "https://catalog.example/skill",
  );
  assert.equal(new Set([groupA2.id, groupB2.id, groupHidden2.id]).size, 3);
  assert.deepEqual(groupHidden2.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(groupHidden2), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog-mirror"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(groupA2), {
    status: "resolved",
    repo: REPO_A,
    path: SHARED_FOLDER,
    foundOn: ["origin-a"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(groupB2), {
    status: "resolved",
    repo: REPO_B,
    path: SHARED_FOLDER,
    foundOn: ["origin-b"],
  });

  // Snapshot 3: different content again; hidden listing matches origin-b and receives only origin-b credits.
  const mergedB = assertPermutationInvariant(snapshotB);
  assert.equal(mergedB.length, 2);
  const groupA3 = findGroupByUrl(mergedB, "https://origin-a.example/skill");
  const groupB3 = findGroupByUrl(mergedB, "https://origin-b.example/skill");
  assert.notEqual(groupA3.id, groupB3.id);
  assert.equal(
    groupB3.id,
    findGroupByUrl(mergedB, "https://catalog.example/skill").id,
  );
  assert.deepEqual(resolveMergedSkillOrigin(groupA3), {
    status: "resolved",
    repo: REPO_A,
    path: SHARED_FOLDER,
    foundOn: ["origin-a"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(groupB3), {
    status: "resolved",
    repo: REPO_B,
    path: SHARED_FOLDER,
    foundOn: ["catalog-mirror", "origin-b"],
  });
});

test("keeps repeated copies from one source consistent across same-repo folder migration", () => {
  const snapshotA = [
    listing("origin-a", "https://origin-a.example/copy-1", {
      repo: SAME_REPO,
      path: FOLDER_A,
      contentHash: REV_A1,
    }),
    listing("origin-a", "https://origin-a.example/copy-2", {
      repo: SAME_REPO,
      path: FOLDER_A,
      contentHash: REV_A1,
    }),
    listing("origin-b", "https://origin-b.example/skill", {
      repo: SAME_REPO,
      path: FOLDER_B,
      contentHash: REV_B1,
    }),
    listing("catalog-mirror", "https://catalog.example/copy-1", {
      contentHash: REV_A1,
    }),
    listing("catalog-mirror", "https://catalog.example/copy-2", {
      contentHash: REV_A1,
    }),
  ];

  const snapshotShared = [
    listing("origin-a", "https://origin-a.example/copy-1", {
      repo: SAME_REPO,
      path: FOLDER_A,
      contentHash: REV_SHARED,
    }),
    listing("origin-a", "https://origin-a.example/copy-2", {
      repo: SAME_REPO,
      path: FOLDER_A,
      contentHash: REV_SHARED,
    }),
    listing("origin-b", "https://origin-b.example/skill", {
      repo: SAME_REPO,
      path: FOLDER_B,
      contentHash: REV_SHARED,
    }),
    listing("catalog-mirror", "https://catalog.example/copy-1", {
      contentHash: REV_SHARED,
    }),
    listing("catalog-mirror", "https://catalog.example/copy-2", {
      contentHash: REV_SHARED,
    }),
  ];

  const snapshotB = [
    listing("origin-a", "https://origin-a.example/copy-1", {
      repo: SAME_REPO,
      path: FOLDER_A,
      contentHash: REV_A2,
    }),
    listing("origin-a", "https://origin-a.example/copy-2", {
      repo: SAME_REPO,
      path: FOLDER_A,
      contentHash: REV_A2,
    }),
    listing("origin-b", "https://origin-b.example/skill", {
      repo: SAME_REPO,
      path: FOLDER_B,
      contentHash: REV_B2,
    }),
    listing("catalog-mirror", "https://catalog.example/copy-1", {
      contentHash: REV_B2,
    }),
    listing("catalog-mirror", "https://catalog.example/copy-2", {
      contentHash: REV_B2,
    }),
  ];

  const mergedA = assertPermutationInvariant(snapshotA);
  assert.equal(mergedA.length, 2);
  const groupA1 = findGroupByUrl(mergedA, "https://origin-a.example/copy-1");
  const groupB1 = findGroupByUrl(mergedA, "https://origin-b.example/skill");
  assert.notEqual(groupA1.id, groupB1.id);
  assert.deepEqual(
    groupA1.listings.map((item) => item.listingUrl),
    [
      "https://catalog.example/copy-1",
      "https://catalog.example/copy-2",
      "https://origin-a.example/copy-1",
      "https://origin-a.example/copy-2",
    ],
  );
  assert.deepEqual(resolveMergedSkillOrigin(groupA1), {
    status: "resolved",
    repo: SAME_REPO,
    path: FOLDER_A,
    foundOn: ["catalog-mirror", "origin-a"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(groupB1), {
    status: "resolved",
    repo: SAME_REPO,
    path: FOLDER_B,
    foundOn: ["origin-b"],
  });

  const mergedShared = assertPermutationInvariant(snapshotShared);
  assert.equal(mergedShared.length, 4);
  const groupA2 = findGroupByUrl(
    mergedShared,
    "https://origin-a.example/copy-1",
  );
  const groupB2 = findGroupByUrl(
    mergedShared,
    "https://origin-b.example/skill",
  );
  const groupHidden2a = findGroupByUrl(
    mergedShared,
    "https://catalog.example/copy-1",
  );
  const groupHidden2b = findGroupByUrl(
    mergedShared,
    "https://catalog.example/copy-2",
  );
  assert.equal(
    new Set([groupA2.id, groupB2.id, groupHidden2a.id, groupHidden2b.id]).size,
    4,
  );
  for (const hiddenGroup of [groupHidden2a, groupHidden2b]) {
    assert.deepEqual(hiddenGroup.origin, null);
    assert.deepEqual(resolveMergedSkillOrigin(hiddenGroup), {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: ["catalog-mirror"],
    });
  }
  assert.deepEqual(
    groupHidden2a.listings.map((item) => item.listingUrl),
    ["https://catalog.example/copy-1"],
  );
  assert.deepEqual(
    groupHidden2b.listings.map((item) => item.listingUrl),
    ["https://catalog.example/copy-2"],
  );
  assert.deepEqual(resolveMergedSkillOrigin(groupA2), {
    status: "resolved",
    repo: SAME_REPO,
    path: FOLDER_A,
    foundOn: ["origin-a"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(groupB2), {
    status: "resolved",
    repo: SAME_REPO,
    path: FOLDER_B,
    foundOn: ["origin-b"],
  });

  const mergedB = assertPermutationInvariant(snapshotB);
  assert.equal(mergedB.length, 2);
  const groupA3 = findGroupByUrl(mergedB, "https://origin-a.example/copy-1");
  const groupB3 = findGroupByUrl(mergedB, "https://origin-b.example/skill");
  assert.notEqual(groupA3.id, groupB3.id);
  assert.deepEqual(
    groupB3.listings.map((item) => item.listingUrl),
    [
      "https://catalog.example/copy-1",
      "https://catalog.example/copy-2",
      "https://origin-b.example/skill",
    ],
  );
  assert.deepEqual(resolveMergedSkillOrigin(groupA3), {
    status: "resolved",
    repo: SAME_REPO,
    path: FOLDER_A,
    foundOn: ["origin-a"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(groupB3), {
    status: "resolved",
    repo: SAME_REPO,
    path: FOLDER_B,
    foundOn: ["catalog-mirror", "origin-b"],
  });
});
