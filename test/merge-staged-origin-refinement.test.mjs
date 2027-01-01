import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const REPO = "github.com/example-org/tool-skills";
const OTHER_REPO = "github.com/other-org/unrelated-skills";
const SHARED_HASH = "sha256:synthetic-shared-content";
const OTHER_HASH = "sha256:synthetic-unrelated-content";

function listing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: "deploy-helper",
    listingUrl,
    ...overrides,
  };
}

function groupForUrl(groups, url) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === url),
  );
  assert.equal(matches.length, 1, `expected one group containing ${url}`);
  return matches[0];
}

function runStagedAndCompare(batches) {
  const seenInputs = [];
  const originalInputSnapshots = [];
  const stagedSnapshots = [];
  let previous = [];

  for (const batch of batches) {
    originalInputSnapshots.push(structuredClone(batch));
    seenInputs.push(...batch);

    const carried = previous.flatMap((group) => group.listings);
    const staged = mergeListings([...carried, ...batch]);
    const oneShot = mergeListings(seenInputs);

    assert.deepEqual(staged, oneShot);
    assert.deepEqual(
      staged.map((group) => resolveMergedSkillOrigin(group)),
      oneShot.map((group) => resolveMergedSkillOrigin(group)),
    );

    // Every original listing seen so far appears exactly once with intact metadata.
    const expectedUrls = seenInputs.map((item) => item.listingUrl).sort();
    const stagedUrls = staged
      .flatMap((group) => group.listings.map((item) => item.listingUrl))
      .sort();
    assert.deepEqual(stagedUrls, expectedUrls);

    stagedSnapshots.push({ result: staged, copy: structuredClone(staged) });
    previous = staged;
  }

  for (let index = 0; index < batches.length; index += 1) {
    assert.deepEqual(batches[index], originalInputSnapshots[index]);
    assert.deepEqual(
      stagedSnapshots[index].result,
      stagedSnapshots[index].copy,
    );
  }

  return stagedSnapshots;
}

test("staged refinement matches one-shot merge from unresolved pair to resolved origin to ambiguous split", () => {
  const hiddenAlpha = listing("alpha", "https://alpha.example.test/deploy", {
    contentHash: SHARED_HASH,
    summary: "First mirror without repo",
    tags: ["release"],
  });
  const hiddenBeta = listing("beta", "https://beta.example.test/deploy", {
    contentHash: SHARED_HASH,
    summary: "Second mirror without repo",
    tags: ["ops"],
  });
  const folderOne = listing(
    "gamma",
    "https://gamma.example.test/skills/deploy-a",
    {
      repo: "github.com/Example-Org/Tool-Skills",
      path: "skills/deploy-a",
      contentHash: SHARED_HASH,
      summary: "First matching repo folder",
    },
  );
  const folderTwo = listing(
    "delta",
    "https://delta.example.test/skills/deploy-b",
    {
      repo: REPO,
      path: "skills/deploy-b",
      contentHash: SHARED_HASH,
      summary: "Second folder with identical content",
    },
  );

  const snapshots = runStagedAndCompare([
    [hiddenAlpha, hiddenBeta],
    [folderOne],
    [folderTwo],
  ]);

  // Step 1: two unresolved listings sharing content merge together with no origin.
  const step1 = snapshots[0].result;
  assert.equal(step1.length, 1);
  assert.deepEqual(step1[0].foundOn, ["alpha", "beta"]);
  assert.equal(step1[0].origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(step1[0]), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["alpha", "beta"],
  });
  assert.deepEqual(step1[0].listings, [hiddenAlpha, hiddenBeta]);

  // Step 2: adding one matching repo/folder promotes both unresolved listings.
  const step2 = snapshots[1].result;
  assert.equal(step2.length, 1);
  assert.deepEqual(step2[0].foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(step2[0].origin, {
    repo: REPO,
    path: "skills/deploy-a",
  });
  assert.deepEqual(resolveMergedSkillOrigin(step2[0]), {
    status: "resolved",
    repo: REPO,
    path: "skills/deploy-a",
    foundOn: ["alpha", "beta", "gamma"],
  });
  assert.deepEqual(step2[0].listings, [hiddenAlpha, hiddenBeta, folderOne]);

  // Step 3: a second folder with the same content makes the hidden listings ambiguous.
  const step3 = snapshots[2].result;
  assert.equal(step3.length, 4);

  const alphaGroup = groupForUrl(step3, hiddenAlpha.listingUrl);
  const betaGroup = groupForUrl(step3, hiddenBeta.listingUrl);
  const folderOneGroup = groupForUrl(step3, folderOne.listingUrl);
  const folderTwoGroup = groupForUrl(step3, folderTwo.listingUrl);

  assert.equal(alphaGroup.origin, null);
  assert.deepEqual(alphaGroup.foundOn, ["alpha"]);
  assert.deepEqual(resolveMergedSkillOrigin(alphaGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["alpha"],
  });
  assert.deepEqual(alphaGroup.listings, [hiddenAlpha]);

  assert.equal(betaGroup.origin, null);
  assert.deepEqual(betaGroup.foundOn, ["beta"]);
  assert.deepEqual(resolveMergedSkillOrigin(betaGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["beta"],
  });
  assert.deepEqual(betaGroup.listings, [hiddenBeta]);

  assert.deepEqual(folderOneGroup.origin, {
    repo: REPO,
    path: "skills/deploy-a",
  });
  assert.deepEqual(folderOneGroup.foundOn, ["gamma"]);
  assert.deepEqual(folderOneGroup.listings, [folderOne]);

  assert.deepEqual(folderTwoGroup.origin, {
    repo: REPO,
    path: "skills/deploy-b",
  });
  assert.deepEqual(folderTwoGroup.foundOn, ["delta"]);
  assert.deepEqual(folderTwoGroup.listings, [folderTwo]);
});

test("alternate batch boundaries produce identical staged and one-shot results", () => {
  const hiddenAlpha = listing("alpha", "https://alpha.example.test/item", {
    contentHash: SHARED_HASH,
    meta: { rank: 1 },
  });
  const hiddenBeta = listing("beta", "https://beta.example.test/item", {
    contentHash: SHARED_HASH,
    meta: { rank: 2 },
  });
  const folderOne = listing("gamma", "https://gamma.example.test/item-a", {
    repo: REPO,
    path: "skills/a",
    contentHash: SHARED_HASH,
    meta: { rank: 3 },
  });
  const folderTwo = listing("delta", "https://delta.example.test/item-b", {
    repo: REPO,
    path: "skills/b",
    contentHash: SHARED_HASH,
    meta: { rank: 4 },
  });

  const expectedFinal = mergeListings([
    hiddenAlpha,
    hiddenBeta,
    folderOne,
    folderTwo,
  ]);

  const schedules = [
    [[hiddenAlpha], [hiddenBeta], [folderOne], [folderTwo]],
    [[hiddenAlpha, folderOne], [hiddenBeta], [folderTwo]],
    [
      [folderOne, folderTwo],
      [hiddenAlpha, hiddenBeta],
    ],
    [[folderTwo], [folderOne], [hiddenBeta], [hiddenAlpha]],
    [[hiddenBeta], [folderTwo], [hiddenAlpha, folderOne]],
  ];

  for (const batches of schedules) {
    const snapshots = runStagedAndCompare(batches);
    assert.deepEqual(snapshots.at(-1).result, expectedFinal);
  }
});

test("preserves multiple entries from one source and keeps same-name unrelated skills separate", () => {
  const hiddenMirrorOne = listing(
    "catalog-a",
    "https://catalog-a.example.test/mirror/1",
    {
      contentHash: SHARED_HASH,
      summary: "First copy on catalog-a",
    },
  );
  const hiddenMirrorTwo = listing(
    "catalog-a",
    "https://catalog-a.example.test/mirror/2",
    {
      contentHash: SHARED_HASH,
      summary: "Second copy on catalog-a",
    },
  );
  const unrelatedSameName = listing(
    "catalog-a",
    "https://catalog-a.example.test/unrelated/deploy-helper",
    {
      repo: OTHER_REPO,
      path: "skills/deploy-helper",
      contentHash: OTHER_HASH,
      summary: "Unrelated skill with the same display name",
    },
  );
  const repoFolderOne = listing(
    "catalog-b",
    "https://catalog-b.example.test/skills/a",
    {
      repo: REPO,
      path: "skills/a",
      contentHash: SHARED_HASH,
      summary: "Primary folder for shared content",
    },
  );
  const repoFolderTwo = listing(
    "catalog-b",
    "https://catalog-b.example.test/skills/b",
    {
      repo: REPO,
      path: "skills/b",
      contentHash: SHARED_HASH,
      summary: "Competing folder with identical content",
    },
  );
  const hiddenUnrelatedNameOnly = listing(
    "catalog-c",
    "https://catalog-c.example.test/name-only/deploy-helper",
    {
      summary: "Same name without repo or content hash",
    },
  );

  const snapshots = runStagedAndCompare([
    [hiddenMirrorOne, hiddenMirrorTwo, unrelatedSameName],
    [repoFolderOne, hiddenUnrelatedNameOnly],
    [repoFolderTwo],
  ]);

  // Step 1: same-source mirrors merge with deduplicated site label; unrelated stays separate.
  const step1 = snapshots[0].result;
  assert.equal(step1.length, 2);
  const step1Shared = groupForUrl(step1, hiddenMirrorOne.listingUrl);
  assert.equal(step1Shared, groupForUrl(step1, hiddenMirrorTwo.listingUrl));
  assert.deepEqual(step1Shared.foundOn, ["catalog-a"]);
  assert.deepEqual(step1Shared.listings, [hiddenMirrorOne, hiddenMirrorTwo]);
  assert.equal(step1Shared.origin, null);

  const step1Unrelated = groupForUrl(step1, unrelatedSameName.listingUrl);
  assert.notEqual(step1Unrelated.id, step1Shared.id);
  assert.deepEqual(resolveMergedSkillOrigin(step1Unrelated), {
    status: "resolved",
    repo: OTHER_REPO,
    path: "skills/deploy-helper",
    foundOn: ["catalog-a"],
  });

  // Step 2: mirrors resolve to folder A; name-only and unrelated stay separate.
  const step2 = snapshots[1].result;
  assert.equal(step2.length, 3);
  const step2Promoted = groupForUrl(step2, hiddenMirrorOne.listingUrl);
  assert.equal(step2Promoted, groupForUrl(step2, hiddenMirrorTwo.listingUrl));
  assert.equal(step2Promoted, groupForUrl(step2, repoFolderOne.listingUrl));
  assert.deepEqual(step2Promoted.foundOn, ["catalog-a", "catalog-b"]);
  assert.deepEqual(resolveMergedSkillOrigin(step2Promoted), {
    status: "resolved",
    repo: REPO,
    path: "skills/a",
    foundOn: ["catalog-a", "catalog-b"],
  });
  assert.equal(
    step2Promoted.listings.length,
    3,
    "all constituent entries from catalog-a and catalog-b are preserved",
  );
  const step2NameOnly = groupForUrl(step2, hiddenUnrelatedNameOnly.listingUrl);
  assert.equal(step2NameOnly.origin, null);
  assert.notEqual(step2NameOnly.id, step2Promoted.id);
  assert.notEqual(
    step2NameOnly.id,
    groupForUrl(step2, unrelatedSameName.listingUrl).id,
  );

  // Step 3: competing folder splits both same-source mirrors into unresolved rows.
  const step3 = snapshots[2].result;
  assert.equal(step3.length, 6);
  for (const unresolvedItem of [
    hiddenMirrorOne,
    hiddenMirrorTwo,
    hiddenUnrelatedNameOnly,
  ]) {
    const group = groupForUrl(step3, unresolvedItem.listingUrl);
    assert.equal(group.origin, null);
    assert.deepEqual(group.listings, [unresolvedItem]);
    assert.deepEqual(resolveMergedSkillOrigin(group), {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: [unresolvedItem.source],
    });
  }
  assert.deepEqual(groupForUrl(step3, repoFolderOne.listingUrl).origin, {
    repo: REPO,
    path: "skills/a",
  });
  assert.deepEqual(groupForUrl(step3, repoFolderTwo.listingUrl).origin, {
    repo: REPO,
    path: "skills/b",
  });
  assert.deepEqual(groupForUrl(step3, unrelatedSameName.listingUrl).origin, {
    repo: OTHER_REPO,
    path: "skills/deploy-helper",
  });
});
