import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainPathlessListings } from "../packages/core/src/merge-pathless-listing-explanation.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/toolbelt-skills";
const REPO_ALT = "github.com/example-alt/toolbelt-skills";
const FOLDER_ALPHA = "skills/alpha-helper";
const FOLDER_BETA = "skills/beta-helper";
const SHARED_PATH = "skills/shared-helper";

const SKILL_NAME = "helper-skill";
const ALIAS_NAME = "a-helper-alias";
const SECOND_ALIAS_NAME = "z-helper-mirror";

function localContentHash(content) {
  return `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;
}

const HASH_V1 = localContentHash(
  "name: helper-skill\nversion: 1.0.0\nbody: initial shared instructions\n",
);
const HASH_V2 = localContentHash(
  "name: helper-skill\nversion: 2.0.0\nbody: updated repinned instructions\n",
);

const URLS = {
  alpha: "https://alpha-index.example.test/skills/helper-skill",
  beta: "https://beta-index.example.test/skills/helper-skill",
  pathless: "https://mirror-catalog.example.test/skills/helper-alias",
  secondPathless: "https://secondary-catalog.example.test/skills/helper-mirror",
};

function makeListing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: SKILL_NAME,
    listingUrl,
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

function projectOccurrence(item) {
  return {
    source: item.source,
    name: item.name,
    listingUrl: item.listingUrl,
    repo: item.repo ?? null,
    path: item.path ?? null,
    contentHash: item.contentHash ?? null,
    version: item.version ?? null,
    alias: item.alias ?? null,
  };
}

function sortByIdentity(records) {
  return [...records].sort((left, right) =>
    JSON.stringify([
      left.source,
      left.name,
      left.listingUrl,
      left.repo,
      left.path,
      left.contentHash,
      left.version,
      left.alias,
    ]).localeCompare(
      JSON.stringify([
        right.source,
        right.name,
        right.listingUrl,
        right.repo,
        right.path,
        right.contentHash,
        right.version,
        right.alias,
      ]),
    ),
  );
}

function findGroupByUrl(groups, listingUrl) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(
    matches.length,
    1,
    `expected exactly one group containing ${listingUrl}`,
  );
  return matches[0];
}

function assertAllPermutationsMatch(snapshot) {
  const baselineInput = structuredClone(snapshot);
  const baseline = mergeListings(snapshot);
  assert.deepEqual(
    snapshot,
    baselineInput,
    "mergeListings must not mutate input",
  );

  const expectedOccurrences = sortByIdentity(snapshot.map(projectOccurrence));
  const actualOccurrences = sortByIdentity(
    baseline.flatMap((group) => group.listings.map(projectOccurrence)),
  );
  assert.equal(
    actualOccurrences.length,
    snapshot.length,
    "every source occurrence must be retained exactly once",
  );
  assert.deepEqual(
    actualOccurrences,
    expectedOccurrences,
    "every source occurrence, alias, and version must match input",
  );

  for (const order of permutations(snapshot)) {
    const orderBefore = structuredClone(order);
    const merged = mergeListings(order);
    assert.deepEqual(order, orderBefore, "permuted input must not be mutated");
    assert.deepEqual(
      merged,
      baseline,
      "mergeListings output must be independent of source arrival order",
    );
  }

  return baseline;
}

function assertExplicitFoldersStaySeparate(groups, urlA, urlB) {
  const groupA = findGroupByUrl(groups, urlA);
  const groupB = findGroupByUrl(groups, urlB);
  assert.notEqual(
    groupA.id,
    groupB.id,
    "pathless listing must never collapse the two explicit folders",
  );
  return [groupA, groupB];
}

test("same-repo distinct folders keep pathless alias ambiguous at v1, attach on unique repin, and split again at v2", () => {
  assert.notEqual(HASH_V1, HASH_V2);

  // Snapshot 1: both explicit folders publish identical v1 contents; third listing omits repo.
  const sharedV1 = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: FOLDER_ALPHA,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "alpha-origin",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO.toUpperCase(),
      path: FOLDER_BETA,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "beta-origin",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: ALIAS_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "catalog-alias-v1",
    }),
  ];

  // Snapshot 2a: beta re-pins to v2 while mirror still carries v1 (matches only alpha).
  const betaRepinnedMirrorV1 = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: FOLDER_ALPHA,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "alpha-origin",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO.toUpperCase(),
      path: FOLDER_BETA,
      contentHash: HASH_V2,
      version: "2.0.0",
      alias: "beta-repinned",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: ALIAS_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "catalog-alias-v1",
    }),
  ];

  // Snapshot 2b: beta re-pins to v2 and mirror follows to v2 (matches only beta).
  const betaRepinnedMirrorV2 = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: FOLDER_ALPHA,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "alpha-origin",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO.toUpperCase(),
      path: FOLDER_BETA,
      contentHash: HASH_V2,
      version: "2.0.0",
      alias: "beta-repinned",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: ALIAS_NAME,
      contentHash: HASH_V2,
      version: "2.0.0",
      alias: "catalog-alias-v2",
    }),
  ];

  // Snapshot 3: alpha updates to v2 so both explicit folders match again.
  const reconvergedV2 = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: FOLDER_ALPHA,
      contentHash: HASH_V2,
      version: "2.0.0",
      alias: "alpha-reconverged",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO.toUpperCase(),
      path: FOLDER_BETA,
      contentHash: HASH_V2,
      version: "2.0.0",
      alias: "beta-repinned",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: ALIAS_NAME,
      contentHash: HASH_V2,
      version: "2.0.0",
      alias: "catalog-alias-v2",
    }),
  ];

  // Verify Snapshot 1 (ambiguous v1).
  const mergedV1 = assertAllPermutationsMatch(sharedV1);
  assert.equal(mergedV1.length, 3);
  const [alphaV1, betaV1] = assertExplicitFoldersStaySeparate(
    mergedV1,
    URLS.alpha,
    URLS.beta,
  );
  const pathlessV1 = findGroupByUrl(mergedV1, URLS.pathless);

  assert.deepEqual(alphaV1.origin, { repo: REPO, path: FOLDER_ALPHA });
  assert.deepEqual(betaV1.origin, { repo: REPO, path: FOLDER_BETA });
  assert.equal(pathlessV1.origin, null);
  assert.deepEqual(alphaV1.foundOn, ["alpha-index"]);
  assert.deepEqual(betaV1.foundOn, ["beta-index"]);
  assert.deepEqual(pathlessV1.foundOn, ["mirror-catalog"]);
  assert.deepEqual(resolveMergedSkillOrigin(alphaV1), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_ALPHA,
    foundOn: ["alpha-index"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(betaV1), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_BETA,
    foundOn: ["beta-index"],
  });
  assert.deepEqual(resolveMergedSkillOrigin(pathlessV1), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["mirror-catalog"],
  });

  const explainV1 = explainPathlessListings(mergedV1);
  assert.equal(explainV1.unresolvedOccurrences.length, 1);
  assert.equal(explainV1.unresolvedOccurrences[0].source, "mirror-catalog");
  assert.equal(explainV1.unresolvedOccurrences[0].status, "no-resolved-folder");
  assert.equal(explainV1.unresolvedOccurrences[0].selectedCandidate, null);
  assert.equal(explainV1.unresolvedOccurrences[0].contextOnly, true);
  assert.equal(explainV1.separateSameRepoSameName.length, 1);
  assert.equal(
    explainV1.separateSameRepoSameName[0].reason,
    "distinct-explicit-folders",
  );
  assert.equal(explainV1.separateSameRepoSameName[0].selectedCandidate, null);

  // Verify Snapshot 2a (mirror stays on v1 and joins unique alpha match).
  const merged2a = assertAllPermutationsMatch(betaRepinnedMirrorV1);
  assert.equal(merged2a.length, 2);
  const [alpha2a, beta2a] = assertExplicitFoldersStaySeparate(
    merged2a,
    URLS.alpha,
    URLS.beta,
  );
  const mirrorGroup2a = findGroupByUrl(merged2a, URLS.pathless);
  assert.equal(mirrorGroup2a.id, alpha2a.id);
  assert.deepEqual(alpha2a.origin, { repo: REPO, path: FOLDER_ALPHA });
  assert.deepEqual(alpha2a.foundOn, ["alpha-index", "mirror-catalog"]);
  assert.deepEqual(
    alpha2a.listings.map((item) => ({
      source: item.source,
      alias: item.alias,
      version: item.version,
    })),
    [
      { source: "alpha-index", alias: "alpha-origin", version: "1.0.0" },
      { source: "mirror-catalog", alias: "catalog-alias-v1", version: "1.0.0" },
    ],
  );
  assert.deepEqual(beta2a.foundOn, ["beta-index"]);
  assert.equal(beta2a.listings[0].version, "2.0.0");
  assert.deepEqual(resolveMergedSkillOrigin(alpha2a), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_ALPHA,
    foundOn: ["alpha-index", "mirror-catalog"],
  });

  const explain2a = explainPathlessListings(merged2a);
  assert.equal(explain2a.unresolvedOccurrences.length, 0);
  const mirrorExplain2a = explain2a.groups
    .flatMap((group) => group.occurrences)
    .find((item) => item.source === "mirror-catalog");
  assert.equal(mirrorExplain2a.status, "resolved-by-other-evidence");
  assert.deepEqual(mirrorExplain2a.resolvedOrigin, {
    repo: REPO,
    path: FOLDER_ALPHA,
  });
  assert.equal(mirrorExplain2a.selectedCandidate, null);

  // Verify Snapshot 2b (mirror moves to v2 and joins unique beta match).
  const merged2b = assertAllPermutationsMatch(betaRepinnedMirrorV2);
  assert.equal(merged2b.length, 2);
  const [alpha2b, beta2b] = assertExplicitFoldersStaySeparate(
    merged2b,
    URLS.alpha,
    URLS.beta,
  );
  const mirrorGroup2b = findGroupByUrl(merged2b, URLS.pathless);
  assert.equal(mirrorGroup2b.id, beta2b.id);
  assert.deepEqual(alpha2b.foundOn, ["alpha-index"]);
  assert.equal(alpha2b.listings[0].version, "1.0.0");
  assert.deepEqual(beta2b.origin, { repo: REPO, path: FOLDER_BETA });
  assert.deepEqual(beta2b.foundOn, ["beta-index", "mirror-catalog"]);
  assert.deepEqual(
    beta2b.listings.map((item) => ({
      source: item.source,
      alias: item.alias,
      version: item.version,
    })),
    [
      { source: "beta-index", alias: "beta-repinned", version: "2.0.0" },
      { source: "mirror-catalog", alias: "catalog-alias-v2", version: "2.0.0" },
    ],
  );
  assert.deepEqual(resolveMergedSkillOrigin(beta2b), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_BETA,
    foundOn: ["beta-index", "mirror-catalog"],
  });

  const explain2b = explainPathlessListings(merged2b);
  assert.equal(explain2b.unresolvedOccurrences.length, 0);
  const mirrorExplain2b = explain2b.groups
    .flatMap((group) => group.occurrences)
    .find((item) => item.source === "mirror-catalog");
  assert.equal(mirrorExplain2b.status, "resolved-by-other-evidence");
  assert.deepEqual(mirrorExplain2b.resolvedOrigin, {
    repo: REPO,
    path: FOLDER_BETA,
  });
  assert.equal(mirrorExplain2b.selectedCandidate, null);

  // Verify Snapshot 3 (reconverged at v2, ambiguous again).
  const mergedV2 = assertAllPermutationsMatch(reconvergedV2);
  assert.equal(mergedV2.length, 3);
  const [alphaV2, betaV2] = assertExplicitFoldersStaySeparate(
    mergedV2,
    URLS.alpha,
    URLS.beta,
  );
  const pathlessV2 = findGroupByUrl(mergedV2, URLS.pathless);
  assert.deepEqual(alphaV2.origin, { repo: REPO, path: FOLDER_ALPHA });
  assert.deepEqual(betaV2.origin, { repo: REPO, path: FOLDER_BETA });
  assert.equal(pathlessV2.origin, null);
  assert.deepEqual(alphaV2.foundOn, ["alpha-index"]);
  assert.deepEqual(betaV2.foundOn, ["beta-index"]);
  assert.deepEqual(pathlessV2.foundOn, ["mirror-catalog"]);
  assert.equal(alphaV2.listings[0].version, "2.0.0");
  assert.equal(betaV2.listings[0].version, "2.0.0");
  assert.equal(pathlessV2.listings[0].version, "2.0.0");
  assert.deepEqual(resolveMergedSkillOrigin(pathlessV2), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["mirror-catalog"],
  });

  const explainV2 = explainPathlessListings(mergedV2);
  assert.equal(explainV2.unresolvedOccurrences.length, 1);
  assert.equal(explainV2.unresolvedOccurrences[0].selectedCandidate, null);
  assert.equal(explainV2.separateSameRepoSameName.length, 1);
  assert.equal(
    explainV2.separateSameRepoSameName[0].reason,
    "distinct-explicit-folders",
  );
});

test("multiple repo-less listings stay separate under ambiguity and move together only when one folder matches", () => {
  const ambiguousV1 = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: FOLDER_ALPHA,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO,
      path: FOLDER_BETA,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: ALIAS_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "first-alias",
    }),
    makeListing("secondary-catalog", URLS.secondPathless, {
      name: SECOND_ALIAS_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "second-alias",
    }),
  ];

  // With two matching explicit folders, Rule 4 leaves repo-less listings unjoined
  // from both explicit folders and from each other.
  const mergedAmbiguous = assertAllPermutationsMatch(ambiguousV1);
  assert.equal(mergedAmbiguous.length, 4);
  assertExplicitFoldersStaySeparate(mergedAmbiguous, URLS.alpha, URLS.beta);
  const firstMirror = findGroupByUrl(mergedAmbiguous, URLS.pathless);
  const secondMirror = findGroupByUrl(mergedAmbiguous, URLS.secondPathless);
  assert.notEqual(firstMirror.id, secondMirror.id);
  assert.equal(firstMirror.origin, null);
  assert.equal(secondMirror.origin, null);

  // When alpha re-pins to v2 and both repo-less listings stay at v1,
  // both join beta while preserving their distinct aliases and sources.
  const uniqueMatch = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: FOLDER_ALPHA,
      contentHash: HASH_V2,
      version: "2.0.0",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO,
      path: FOLDER_BETA,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: ALIAS_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "first-alias",
    }),
    makeListing("secondary-catalog", URLS.secondPathless, {
      name: SECOND_ALIAS_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "second-alias",
    }),
  ];

  const mergedUnique = assertAllPermutationsMatch(uniqueMatch);
  assert.equal(mergedUnique.length, 2);
  const [alphaUnique, betaUnique] = assertExplicitFoldersStaySeparate(
    mergedUnique,
    URLS.alpha,
    URLS.beta,
  );
  assert.deepEqual(alphaUnique.foundOn, ["alpha-index"]);
  assert.deepEqual(betaUnique.foundOn, [
    "beta-index",
    "mirror-catalog",
    "secondary-catalog",
  ]);
  assert.deepEqual(
    betaUnique.listings.map((item) => item.alias ?? null),
    [null, "first-alias", "second-alias"],
  );
  assert.deepEqual(resolveMergedSkillOrigin(betaUnique), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_BETA,
    foundOn: ["beta-index", "mirror-catalog", "secondary-catalog"],
  });

  // Reconverging beta to v2 separates both repo-less listings again.
  const reconverged = uniqueMatch.map((item) =>
    item.source === "alpha-index"
      ? item
      : { ...item, contentHash: HASH_V2, version: "2.0.0" },
  );
  const mergedReconverged = assertAllPermutationsMatch(reconverged);
  assert.equal(mergedReconverged.length, 4);
  assertExplicitFoldersStaySeparate(mergedReconverged, URLS.alpha, URLS.beta);
  assert.notEqual(
    findGroupByUrl(mergedReconverged, URLS.pathless).id,
    findGroupByUrl(mergedReconverged, URLS.secondPathless).id,
  );
});

test("distinct repositories with the same path and content follow the same ambiguity rules", () => {
  const sharedV1 = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: SHARED_PATH,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO_ALT,
      path: SHARED_PATH,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: SKILL_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "same-name-repo-less",
    }),
  ];

  const mergedV1 = assertAllPermutationsMatch(sharedV1);
  assert.equal(mergedV1.length, 3);
  assertExplicitFoldersStaySeparate(mergedV1, URLS.alpha, URLS.beta);
  assert.equal(findGroupByUrl(mergedV1, URLS.pathless).origin, null);

  // One repository moves to v2; pathless listing matches the remaining v1 repo only.
  const diverged = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: SHARED_PATH,
      contentHash: HASH_V2,
      version: "2.0.0",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO_ALT,
      path: SHARED_PATH,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: SKILL_NAME,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "same-name-repo-less",
    }),
  ];

  const mergedDiverged = assertAllPermutationsMatch(diverged);
  assert.equal(mergedDiverged.length, 2);
  const [alphaDiv, betaDiv] = assertExplicitFoldersStaySeparate(
    mergedDiverged,
    URLS.alpha,
    URLS.beta,
  );
  assert.deepEqual(alphaDiv.origin, { repo: REPO, path: SHARED_PATH });
  assert.deepEqual(betaDiv.origin, { repo: REPO_ALT, path: SHARED_PATH });
  assert.deepEqual(betaDiv.foundOn, ["beta-index", "mirror-catalog"]);

  // Both repositories reconverge at v2; pathless listing returns to unresolved.
  const reconverged = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: SHARED_PATH,
      contentHash: HASH_V2,
      version: "2.0.0",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO_ALT,
      path: SHARED_PATH,
      contentHash: HASH_V2,
      version: "2.0.0",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      name: SKILL_NAME,
      contentHash: HASH_V2,
      version: "2.0.0",
      alias: "same-name-repo-less",
    }),
  ];

  const mergedReconverged = assertAllPermutationsMatch(reconverged);
  assert.equal(mergedReconverged.length, 3);
  assertExplicitFoldersStaySeparate(mergedReconverged, URLS.alpha, URLS.beta);
  assert.equal(findGroupByUrl(mergedReconverged, URLS.pathless).origin, null);
});

test("repo-less listing carrying a matching folder hint never collapses explicit folders", () => {
  const withFolderHint = [
    makeListing("alpha-index", URLS.alpha, {
      repo: REPO,
      path: FOLDER_ALPHA,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("beta-index", URLS.beta, {
      repo: REPO,
      path: FOLDER_BETA,
      contentHash: HASH_V1,
      version: "1.0.0",
    }),
    makeListing("mirror-catalog", URLS.pathless, {
      path: FOLDER_ALPHA,
      contentHash: HASH_V1,
      version: "1.0.0",
      alias: "folder-hint-without-repo",
    }),
  ];

  const merged = assertAllPermutationsMatch(withFolderHint);
  assert.equal(merged.length, 3);
  assertExplicitFoldersStaySeparate(merged, URLS.alpha, URLS.beta);
  assert.equal(findGroupByUrl(merged, URLS.pathless).origin, null);
});
