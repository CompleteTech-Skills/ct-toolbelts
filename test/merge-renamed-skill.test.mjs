import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const REPO = "github.com/example-org/example-skills";
const NEW_PATH = "skills/new-skill";
const OLD_PATH = "skills/old-skill";
const OLD_NAME = "old-skill";
const NEW_NAME = "new-skill";
const SHARED_HASH = "synthetic-content-shared";
const SEPARATE_HASH = "synthetic-content-separate";

function permutations(items) {
  if (items.length <= 1) return [[...items]];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([items[index], ...tail]);
    }
  }
  return result;
}

function makeListing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    ...overrides,
  };
}

function assertUniqueIds(groups) {
  const ids = groups.map((group) => group.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) {
    assert.match(id, /^listing-[0-9a-f]{16}$/);
  }
}

test("groups a renamed skill across old and new labels with matching repo-less content in every arrival order", () => {
  const renamedNewA = makeListing("site-alpha", NEW_NAME, {
    repo: REPO,
    path: NEW_PATH,
    contentHash: SHARED_HASH,
  });
  const renamedOld = makeListing("site-beta", OLD_NAME, {
    repo: REPO,
    path: NEW_PATH,
    contentHash: SHARED_HASH,
  });
  const renamedNewB = makeListing("site-gamma", NEW_NAME, {
    repo: REPO,
    path: NEW_PATH,
  });
  const secondFolder = makeListing("site-delta", OLD_NAME, {
    repo: REPO,
    path: OLD_PATH,
    contentHash: SEPARATE_HASH,
  });
  const repoLessMatch = makeListing("site-epsilon", OLD_NAME, {
    contentHash: SHARED_HASH,
  });

  const input = [
    renamedNewA,
    renamedOld,
    renamedNewB,
    secondFolder,
    repoLessMatch,
  ];
  const snapshot = structuredClone(input);
  const baseline = mergeListings(input);

  assert.equal(baseline.length, 2);
  assertUniqueIds(baseline);

  const renamedGroup = baseline.find((group) =>
    group.foundOn.includes("site-alpha"),
  );
  const oldFolderGroup = baseline.find((group) =>
    group.foundOn.includes("site-delta"),
  );

  assert.ok(renamedGroup);
  assert.ok(oldFolderGroup);

  assert.equal(renamedGroup.name, NEW_NAME);
  assert.deepEqual(renamedGroup.origin, { repo: REPO, path: NEW_PATH });
  assert.deepEqual(renamedGroup.foundOn, [
    "site-alpha",
    "site-beta",
    "site-epsilon",
    "site-gamma",
  ]);
  assert.deepEqual(renamedGroup.listings, [
    renamedNewA,
    renamedOld,
    repoLessMatch,
    renamedNewB,
  ]);
  assert.deepEqual(
    [...new Set(renamedGroup.listings.map((item) => item.name))].sort(),
    [NEW_NAME, OLD_NAME],
  );
  assert.equal(
    renamedGroup.listings.find((item) => item.source === "site-epsilon").repo,
    undefined,
  );
  assert.equal(
    renamedGroup.listings.find((item) => item.source === "site-epsilon")
      .contentHash,
    SHARED_HASH,
  );

  assert.equal(oldFolderGroup.name, OLD_NAME);
  assert.deepEqual(oldFolderGroup.origin, { repo: REPO, path: OLD_PATH });
  assert.deepEqual(oldFolderGroup.foundOn, ["site-delta"]);
  assert.deepEqual(oldFolderGroup.listings, [secondFolder]);

  for (const ordered of permutations(input)) {
    assert.deepEqual(mergeListings(ordered), baseline);
  }
  assert.deepEqual(input, snapshot);
});

test("keeps repo-less listing without an invented origin when content is shared across both folders", () => {
  const renamedNewA = makeListing("site-alpha", NEW_NAME, {
    repo: REPO,
    path: NEW_PATH,
    contentHash: SHARED_HASH,
  });
  const renamedOld = makeListing("site-beta", OLD_NAME, {
    repo: REPO,
    path: NEW_PATH,
    contentHash: SHARED_HASH,
  });
  const renamedNewB = makeListing("site-gamma", NEW_NAME, {
    repo: REPO,
    path: NEW_PATH,
  });
  const secondFolder = makeListing("site-delta", OLD_NAME, {
    repo: REPO,
    path: OLD_PATH,
    contentHash: SHARED_HASH,
  });
  const repoLessAmbiguous = makeListing("site-epsilon", OLD_NAME, {
    contentHash: SHARED_HASH,
  });

  const input = [
    renamedNewA,
    renamedOld,
    renamedNewB,
    secondFolder,
    repoLessAmbiguous,
  ];
  const snapshot = structuredClone(input);
  const baseline = mergeListings(input);

  assert.equal(baseline.length, 3);
  assertUniqueIds(baseline);

  const renamedGroup = baseline.find((group) =>
    group.foundOn.includes("site-alpha"),
  );
  const oldFolderGroup = baseline.find((group) =>
    group.foundOn.includes("site-delta"),
  );
  const repoLessGroup = baseline.find((group) =>
    group.foundOn.includes("site-epsilon"),
  );

  assert.ok(renamedGroup);
  assert.ok(oldFolderGroup);
  assert.ok(repoLessGroup);

  assert.equal(renamedGroup.name, NEW_NAME);
  assert.deepEqual(renamedGroup.origin, { repo: REPO, path: NEW_PATH });
  assert.deepEqual(renamedGroup.foundOn, [
    "site-alpha",
    "site-beta",
    "site-gamma",
  ]);
  assert.deepEqual(renamedGroup.listings, [
    renamedNewA,
    renamedOld,
    renamedNewB,
  ]);
  assert.deepEqual(
    [...new Set(renamedGroup.listings.map((item) => item.name))].sort(),
    [NEW_NAME, OLD_NAME],
  );

  assert.equal(oldFolderGroup.name, OLD_NAME);
  assert.deepEqual(oldFolderGroup.origin, { repo: REPO, path: OLD_PATH });
  assert.deepEqual(oldFolderGroup.foundOn, ["site-delta"]);
  assert.deepEqual(oldFolderGroup.listings, [secondFolder]);

  assert.equal(repoLessGroup.name, OLD_NAME);
  assert.equal(repoLessGroup.origin, null);
  assert.deepEqual(repoLessGroup.foundOn, ["site-epsilon"]);
  assert.deepEqual(repoLessGroup.listings, [repoLessAmbiguous]);
  assert.equal(repoLessGroup.listings[0].repo, undefined);
  assert.equal(repoLessGroup.listings[0].path, undefined);

  for (const ordered of permutations(input)) {
    assert.deepEqual(mergeListings(ordered), baseline);
  }
  assert.deepEqual(input, snapshot);
});
