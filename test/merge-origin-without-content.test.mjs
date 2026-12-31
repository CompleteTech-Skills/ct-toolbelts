import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const ORIGINAL_REPO = "github.com/example-org/original-skills";
const NEW_REPO = "github.com/another-org/new-skills";
const ORIGINAL_HASH = "sha256:synthetic-original-content";
const OTHER_HASH = "sha256:synthetic-other-content";
const URLS = {
  folderA: "https://alpha.example.test/skills/audit",
  folderB: "https://beta.example.test/skills/audit",
  hidden: "https://catalog.example.test/skills/audit",
};

function listing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "audit",
    listingUrl,
    ...overrides,
  };
}

function folderListings() {
  return [
    listing("alpha", URLS.folderA, {
      repo: ORIGINAL_REPO,
      path: "skills/folder-a",
      contentHash: ORIGINAL_HASH,
    }),
    listing("beta", URLS.folderB, {
      repo: ORIGINAL_REPO,
      path: "skills/folder-b",
      contentHash: OTHER_HASH,
    }),
  ];
}

function groupForUrl(groups, url, source) {
  const matches = groups.filter((group) =>
    group.listings.some(
      (item) => item.listingUrl === url && item.source === source,
    ),
  );
  assert.equal(
    matches.length,
    1,
    `one group should contain ${source} at ${url}`,
  );
  return matches[0];
}

function assertOrders(input, groups) {
  assert.deepEqual(mergeListings([...input].reverse()), groups);
}

test("origin attribution follows current evidence when a listing loses content", () => {
  const first = [
    ...folderListings(),
    listing("catalog", URLS.hidden, { contentHash: ORIGINAL_HASH }),
  ];
  const firstGroups = mergeListings(first);
  assertOrders(first, firstGroups);

  const firstA = groupForUrl(firstGroups, URLS.folderA, "alpha");
  const firstB = groupForUrl(firstGroups, URLS.folderB, "beta");
  const firstHidden = groupForUrl(firstGroups, URLS.hidden, "catalog");
  assert.equal(firstGroups.length, 2);
  assert.equal(firstHidden, firstA);
  assert.notEqual(firstHidden, firstB);
  assert.deepEqual(firstHidden.foundOn, ["alpha", "catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(firstHidden), {
    status: "resolved",
    repo: ORIGINAL_REPO,
    path: "skills/folder-a",
    foundOn: ["alpha", "catalog"],
  });
  assert.deepEqual(firstB.foundOn, ["beta"]);
  assert.deepEqual(resolveMergedSkillOrigin(firstB), {
    status: "resolved",
    repo: ORIGINAL_REPO,
    path: "skills/folder-b",
    foundOn: ["beta"],
  });

  const withoutHash = [...folderListings(), listing("catalog", URLS.hidden)];
  const withoutHashGroups = mergeListings(withoutHash);
  assertOrders(withoutHash, withoutHashGroups);
  const hashless = groupForUrl(withoutHashGroups, URLS.hidden, "catalog");
  assert.equal(withoutHashGroups.length, 3);
  assert.deepEqual(hashless.foundOn, ["catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(hashless), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog"],
  });

  const renamed = [
    ...folderListings(),
    listing("catalog", URLS.hidden, { name: "renamed-audit" }),
  ];
  const renamedGroups = mergeListings(renamed);
  assertOrders(renamed, renamedGroups);
  const renamedListing = groupForUrl(renamedGroups, URLS.hidden, "catalog");
  assert.equal(renamedGroups.length, 3);
  assert.equal(renamedListing.name, "renamed-audit");
  assert.deepEqual(renamedListing.foundOn, ["catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(renamedListing), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["catalog"],
  });

  const explicitNewOrigin = [
    ...folderListings(),
    listing("catalog", URLS.hidden, {
      name: "renamed-audit",
      repo: NEW_REPO,
      path: "skills/renamed-audit",
    }),
  ];
  const explicitGroups = mergeListings(explicitNewOrigin);
  assertOrders(explicitNewOrigin, explicitGroups);
  const newlyLocated = groupForUrl(explicitGroups, URLS.hidden, "catalog");
  assert.equal(explicitGroups.length, 3);
  assert.notEqual(
    newlyLocated,
    groupForUrl(explicitGroups, URLS.folderA, "alpha"),
  );
  assert.notEqual(
    newlyLocated,
    groupForUrl(explicitGroups, URLS.folderB, "beta"),
  );
  assert.deepEqual(newlyLocated.foundOn, ["catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(newlyLocated), {
    status: "resolved",
    repo: NEW_REPO,
    path: "skills/renamed-audit",
    foundOn: ["catalog"],
  });

  const reusedUrl = [
    ...folderListings(),
    listing("catalog", URLS.hidden, {
      name: "renamed-audit",
      repo: NEW_REPO,
      path: "skills/renamed-audit",
    }),
    listing("mirror", URLS.hidden, { name: "renamed-audit" }),
  ];
  for (const input of [reusedUrl, [...reusedUrl].reverse()]) {
    const groups = mergeListings(input);
    const catalog = groupForUrl(groups, URLS.hidden, "catalog");
    const mirror = groupForUrl(groups, URLS.hidden, "mirror");
    assert.equal(groups.length, 4);
    assert.notEqual(catalog, mirror);
    assert.deepEqual(catalog.foundOn, ["catalog"]);
    assert.deepEqual(resolveMergedSkillOrigin(catalog), {
      status: "resolved",
      repo: NEW_REPO,
      path: "skills/renamed-audit",
      foundOn: ["catalog"],
    });
    assert.deepEqual(mirror.foundOn, ["mirror"]);
    assert.deepEqual(resolveMergedSkillOrigin(mirror), {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: ["mirror"],
    });
  }
});
