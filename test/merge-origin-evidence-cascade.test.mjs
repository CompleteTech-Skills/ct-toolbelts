import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SKILL_NAME = "deploy-check";
const REPO_A = "github.com/example-org/alpha-skills";
const REPO_B = "github.com/example-org/beta-skills";
const PATH_1 = "skills/deploy-check";
const PATH_2 = "templates/deploy-check";
const SHARED_HASH = "a".repeat(64);
const DISTINCT_HASH = "b".repeat(64);

function makeListing(source, pathSlug, overrides = {}) {
  return {
    source,
    name: SKILL_NAME,
    listingUrl: `https://${source}.example/${pathSlug}`,
    ...overrides,
  };
}

function permutations(values) {
  if (values.length <= 1) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (rest) => [value, ...rest],
    ),
  );
}

function normalizeMerged(groups) {
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    origin: group.origin,
    foundOn: group.foundOn,
    urls: group.listings.map((item) => item.listingUrl),
  }));
}

function findGroupByUrl(groups, url) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `expected exactly one group for ${url}`);
  return matches[0];
}

function assertStageInvariants(input, groups, label) {
  const inputUrls = input.map((item) => item.listingUrl).sort();
  const outputUrls = groups
    .flatMap((group) => group.listings.map((item) => item.listingUrl))
    .sort();
  assert.deepEqual(
    outputUrls,
    inputUrls,
    `${label}: every input listing must appear exactly once`,
  );

  for (const group of groups) {
    assert.equal(group.name, SKILL_NAME, `${label}: skill name preserved`);
    const knownFolders = new Set(
      group.listings.flatMap((item) =>
        item.repo !== undefined && item.path !== undefined
          ? [`${item.repo.toLowerCase()}::${item.path}`]
          : [],
      ),
    );
    assert.ok(
      knownFolders.size <= 1,
      `${label}: distinct known folders must not collapse (${[...knownFolders].join(", ")})`,
    );

    const expectedSources = [
      ...new Set(group.listings.map((item) => item.source)),
    ].sort();
    assert.deepEqual(
      group.foundOn,
      expectedSources,
      `${label}: foundOn must match contributing sites`,
    );
  }
}

function assertPermutationStability(input, expectedGroups, label) {
  const expected = normalizeMerged(expectedGroups);
  for (const [index, ordered] of permutations(input).entries()) {
    const actualGroups = mergeListings(ordered);
    assertStageInvariants(ordered, actualGroups, `${label} perm ${index}`);
    assert.deepEqual(
      normalizeMerged(actualGroups),
      expected,
      `${label} perm ${index}: stable ids, origins, foundOn, and membership`,
    );
  }
}

test("stages repo-only and content-hash fallbacks separately as folder and repo witnesses arrive and depart", () => {
  const repoOnly = makeListing("site-repo-only", "repo-only", {
    repo: REPO_A,
  });
  const pathOne = makeListing("site-path-a1", "path-a1", {
    repo: REPO_A,
    path: PATH_1,
    contentHash: SHARED_HASH,
  });
  const hiddenContent = makeListing("site-hidden-hash", "hidden-hash", {
    contentHash: SHARED_HASH,
  });
  const pathTwoDistinct = makeListing("site-path-a2", "path-a2", {
    repo: REPO_A,
    path: PATH_2,
    contentHash: DISTINCT_HASH,
  });
  const repoBShared = makeListing("site-repo-b", "repo-b", {
    repo: REPO_B,
    path: PATH_1,
    contentHash: SHARED_HASH,
  });

  // Stage 1: unique repo match and unique content-hash match both merge into pathOne.
  const stage1Input = [repoOnly, pathOne, hiddenContent];
  const stage1Groups = mergeListings(stage1Input);
  assertStageInvariants(stage1Input, stage1Groups, "stage 1");
  assert.equal(stage1Groups.length, 1);
  assert.deepEqual(stage1Groups[0].origin, { repo: REPO_A, path: PATH_1 });
  assert.deepEqual(stage1Groups[0].foundOn, [
    "site-hidden-hash",
    "site-path-a1",
    "site-repo-only",
  ]);
  assertPermutationStability(stage1Input, stage1Groups, "stage 1");

  // Stage 2: a second path in REPO_A with distinct content breaks Rule 3 (repo-only)
  // while keeping Rule 4 (content-hash) uniquely matched to pathOne.
  const stage2Input = [repoOnly, pathOne, hiddenContent, pathTwoDistinct];
  const stage2Groups = mergeListings(stage2Input);
  assertStageInvariants(stage2Input, stage2Groups, "stage 2");
  assert.equal(stage2Groups.length, 3);

  const stage2PathOne = findGroupByUrl(stage2Groups, pathOne.listingUrl);
  assert.deepEqual(stage2PathOne.origin, { repo: REPO_A, path: PATH_1 });
  assert.deepEqual(stage2PathOne.foundOn, ["site-hidden-hash", "site-path-a1"]);

  const stage2PathTwo = findGroupByUrl(
    stage2Groups,
    pathTwoDistinct.listingUrl,
  );
  assert.deepEqual(stage2PathTwo.origin, { repo: REPO_A, path: PATH_2 });
  assert.deepEqual(stage2PathTwo.foundOn, ["site-path-a2"]);

  const stage2RepoOnly = findGroupByUrl(stage2Groups, repoOnly.listingUrl);
  assert.deepEqual(stage2RepoOnly.origin, { repo: REPO_A });
  assert.deepEqual(stage2RepoOnly.foundOn, ["site-repo-only"]);

  assert.equal(
    new Set([stage2PathOne.id, stage2PathTwo.id, stage2RepoOnly.id]).size,
    3,
  );
  assertPermutationStability(stage2Input, stage2Groups, "stage 2");

  // Stage 3: a different repo carrying SHARED_HASH now breaks Rule 4 as well.
  const stage3Input = [
    repoOnly,
    pathOne,
    hiddenContent,
    pathTwoDistinct,
    repoBShared,
  ];
  const stage3Groups = mergeListings(stage3Input);
  assertStageInvariants(stage3Input, stage3Groups, "stage 3");
  assert.equal(stage3Groups.length, 5);

  assert.equal(
    findGroupByUrl(stage3Groups, hiddenContent.listingUrl).origin,
    null,
  );
  assert.deepEqual(findGroupByUrl(stage3Groups, pathOne.listingUrl).origin, {
    repo: REPO_A,
    path: PATH_1,
  });
  assert.deepEqual(
    findGroupByUrl(stage3Groups, pathTwoDistinct.listingUrl).origin,
    { repo: REPO_A, path: PATH_2 },
  );
  assert.deepEqual(findGroupByUrl(stage3Groups, repoOnly.listingUrl).origin, {
    repo: REPO_A,
  });
  assert.deepEqual(
    findGroupByUrl(stage3Groups, repoBShared.listingUrl).origin,
    { repo: REPO_B, path: PATH_1 },
  );
  assert.equal(new Set(stage3Groups.map((group) => group.id)).size, 5);
  assertPermutationStability(stage3Input, stage3Groups, "stage 3");

  // Stage 4: remove the second repo witness first; returns exactly to stage 2.
  const stage4Input = [repoOnly, pathOne, hiddenContent, pathTwoDistinct];
  const stage4Groups = mergeListings(stage4Input);
  assertStageInvariants(stage4Input, stage4Groups, "stage 4");
  assert.deepEqual(
    normalizeMerged(stage4Groups),
    normalizeMerged(stage2Groups),
  );
  assertPermutationStability(stage4Input, stage2Groups, "stage 4");

  // Stage 5: remove the second folder witness; returns exactly to stage 1.
  const stage5Input = [repoOnly, pathOne, hiddenContent];
  const stage5Groups = mergeListings(stage5Input);
  assertStageInvariants(stage5Input, stage5Groups, "stage 5");
  assert.deepEqual(
    normalizeMerged(stage5Groups),
    normalizeMerged(stage1Groups),
  );
  assertPermutationStability(stage5Input, stage1Groups, "stage 5");
});

test("breaks both fallbacks together when the second folder shares the same content hash", () => {
  const repoOnly = makeListing("site-repo-only", "repo-only", {
    repo: REPO_A,
  });
  const pathOne = makeListing("site-path-a1", "path-a1", {
    repo: REPO_A,
    path: PATH_1,
    contentHash: SHARED_HASH,
  });
  const hiddenContent = makeListing("site-hidden-hash", "hidden-hash", {
    contentHash: SHARED_HASH,
  });
  const pathTwoShared = makeListing("site-path-a2", "path-a2", {
    repo: REPO_A,
    path: PATH_2,
    contentHash: SHARED_HASH,
  });
  const repoBShared = makeListing("site-repo-b", "repo-b", {
    repo: REPO_B,
    path: PATH_1,
    contentHash: SHARED_HASH,
  });

  // Stage 1: both fallbacks uniquely resolve to pathOne.
  const stage1Input = [repoOnly, pathOne, hiddenContent];
  const stage1Groups = mergeListings(stage1Input);
  assertStageInvariants(stage1Input, stage1Groups, "shared-hash stage 1");
  assert.equal(stage1Groups.length, 1);
  assert.deepEqual(stage1Groups[0].origin, { repo: REPO_A, path: PATH_1 });

  // Stage 2: second folder in REPO_A shares SHARED_HASH, so both Rule 3 and Rule 4 become ambiguous.
  const stage2Input = [repoOnly, pathOne, hiddenContent, pathTwoShared];
  const stage2Groups = mergeListings(stage2Input);
  assertStageInvariants(stage2Input, stage2Groups, "shared-hash stage 2");
  assert.equal(stage2Groups.length, 4);
  assert.equal(
    findGroupByUrl(stage2Groups, hiddenContent.listingUrl).origin,
    null,
  );
  assert.deepEqual(findGroupByUrl(stage2Groups, repoOnly.listingUrl).origin, {
    repo: REPO_A,
  });
  assertPermutationStability(stage2Input, stage2Groups, "shared-hash stage 2");

  // Stage 3: adding REPO_B with SHARED_HASH keeps all five records isolated.
  const stage3Input = [
    repoOnly,
    pathOne,
    hiddenContent,
    pathTwoShared,
    repoBShared,
  ];
  const stage3Groups = mergeListings(stage3Input);
  assertStageInvariants(stage3Input, stage3Groups, "shared-hash stage 3");
  assert.equal(stage3Groups.length, 5);
  assert.equal(new Set(stage3Groups.map((group) => group.id)).size, 5);
  assertPermutationStability(stage3Input, stage3Groups, "shared-hash stage 3");

  // Remove witnesses in opposite order.
  const stage4Groups = mergeListings(stage2Input);
  assertStageInvariants(stage2Input, stage4Groups, "shared-hash stage 4");
  assert.deepEqual(
    normalizeMerged(stage4Groups),
    normalizeMerged(stage2Groups),
  );

  const stage5Groups = mergeListings(stage1Input);
  assertStageInvariants(stage1Input, stage5Groups, "shared-hash stage 5");
  assert.deepEqual(
    normalizeMerged(stage5Groups),
    normalizeMerged(stage1Groups),
  );
});

test("isolated repo-only record carrying the content hash also blocks repo-less content matching", () => {
  const repoOnlyWithHash = makeListing("site-repo-only", "repo-only", {
    repo: REPO_A,
    contentHash: SHARED_HASH,
  });
  const pathOne = makeListing("site-path-a1", "path-a1", {
    repo: REPO_A,
    path: PATH_1,
    contentHash: SHARED_HASH,
  });
  const hiddenContent = makeListing("site-hidden-hash", "hidden-hash", {
    contentHash: SHARED_HASH,
  });
  const pathTwoDistinct = makeListing("site-path-a2", "path-a2", {
    repo: REPO_A,
    path: PATH_2,
    contentHash: DISTINCT_HASH,
  });
  const repoBShared = makeListing("site-repo-b", "repo-b", {
    repo: REPO_B,
    path: PATH_1,
    contentHash: SHARED_HASH,
  });

  // Stage 1: Rule 3 joins repoOnlyWithHash into pathOne before Rule 4 runs,
  // so knownByHash has only one group and hiddenContent joins it too.
  const stage1Input = [repoOnlyWithHash, pathOne, hiddenContent];
  const stage1Groups = mergeListings(stage1Input);
  assertStageInvariants(stage1Input, stage1Groups, "hash-on-repo-only stage 1");
  assert.equal(stage1Groups.length, 1);
  assert.deepEqual(stage1Groups[0].origin, { repo: REPO_A, path: PATH_1 });
  assertPermutationStability(
    stage1Input,
    stage1Groups,
    "hash-on-repo-only stage 1",
  );

  // Stage 2: pathTwoDistinct makes Rule 3 ambiguous, leaving repoOnlyWithHash
  // as its own repo-bearing group with SHARED_HASH, which makes Rule 4 ambiguous too.
  const stage2Input = [
    repoOnlyWithHash,
    pathOne,
    hiddenContent,
    pathTwoDistinct,
  ];
  const stage2Groups = mergeListings(stage2Input);
  assertStageInvariants(stage2Input, stage2Groups, "hash-on-repo-only stage 2");
  assert.equal(stage2Groups.length, 4);
  assert.equal(
    findGroupByUrl(stage2Groups, hiddenContent.listingUrl).origin,
    null,
  );
  assert.deepEqual(
    findGroupByUrl(stage2Groups, repoOnlyWithHash.listingUrl).origin,
    { repo: REPO_A },
  );
  assertPermutationStability(
    stage2Input,
    stage2Groups,
    "hash-on-repo-only stage 2",
  );

  // Stage 3: adding REPO_B adds a third repo-bearing hash witness.
  const stage3Input = [
    repoOnlyWithHash,
    pathOne,
    hiddenContent,
    pathTwoDistinct,
    repoBShared,
  ];
  const stage3Groups = mergeListings(stage3Input);
  assertStageInvariants(stage3Input, stage3Groups, "hash-on-repo-only stage 3");
  assert.equal(stage3Groups.length, 5);
  assertPermutationStability(
    stage3Input,
    stage3Groups,
    "hash-on-repo-only stage 3",
  );

  // Remove witnesses in opposite order.
  assert.deepEqual(
    normalizeMerged(mergeListings(stage2Input)),
    normalizeMerged(stage2Groups),
  );
  assert.deepEqual(
    normalizeMerged(mergeListings(stage1Input)),
    normalizeMerged(stage1Groups),
  );
});
