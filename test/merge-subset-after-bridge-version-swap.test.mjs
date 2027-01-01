import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";
import {
  FIRST_RELEASE_SOURCES,
  analyzeSourceSubsetCoverage,
} from "../packages/core/src/merge-source-subset-coverage.ts";

const SHARED_NAME = "fixture-bridge-skill";
const REPO_A = "github.com/example-alpha/skills";
const REPO_B = "github.com/example-beta/skills";
const SHARED_PATH = "skills/fixture-bridge-skill";
const SAME_REPO = "github.com/example-shared/skills";
const FOLDER_A = "collections/alpha/fixture-bridge-skill";
const FOLDER_B = "collections/beta/fixture-bridge-skill";

const REV_A1 = "sha256:fixture-a1";
const REV_B1 = "sha256:fixture-b1";
const REV_SHARED = "sha256:fixture-shared";
const REV_A2 = "sha256:fixture-a2";
const REV_B2 = "sha256:fixture-b2";

const SITE_ORIGIN_A = "skillsmp";
const SITE_ORIGIN_B = "skills.sh";
const SITE_BRIDGE = "skills-directory";
const SITE_REPEAT_A = "agentskill.sh";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const originKey = (repo, path) => JSON.stringify([repo.toLowerCase(), path]);

const compareOrigins = (left, right) =>
  compare(left.repo, right.repo) || compare(left.path, right.path);

const listingIdentity = (item) =>
  JSON.stringify([
    item.source,
    item.name,
    item.listingUrl,
    item.repo ?? null,
    item.path ?? null,
    item.refAndPath ?? null,
    item.contentHash ?? null,
  ]);

const listing = (source, listingUrl, overrides = {}) => ({
  source,
  name: SHARED_NAME,
  listingUrl,
  ...overrides,
});

function classifyOrigin(group) {
  const resolved = resolveMergedSkillOrigin(group);
  if (resolved.status === "resolved") {
    return {
      kind: "resolved",
      repo: resolved.repo,
      path: resolved.path,
      key: originKey(resolved.repo, resolved.path),
      foundOn: resolved.foundOn,
    };
  }
  if (
    resolved.reason === "multiple-repositories" ||
    resolved.reason === "multiple-folders" ||
    resolved.reason === "unresolved-branch-path"
  ) {
    return {
      kind: "ambiguous",
      reason: resolved.reason,
      foundOn: resolved.foundOn,
    };
  }
  return {
    kind: "unknown",
    reason: resolved.reason,
    foundOn: resolved.foundOn,
  };
}

function findSubset(report, sources) {
  const expected = [...sources].sort(compare).join("|");
  const entry = report.subsets.find(
    (item) => item.sources.join("|") === expected,
  );
  assert.ok(entry, `Missing subset for [${sources.join(", ")}]`);
  return entry;
}

function findGroupByUrl(groups, listingUrl) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(
    matches.length,
    1,
    `Expected exactly one group containing ${listingUrl}`,
  );
  return matches[0];
}

function zeroCounts() {
  return {
    skillsmp: 0,
    "skills.sh": 0,
    "skills-directory": 0,
    "agentskill.sh": 0,
  };
}

function countBySource(items) {
  const counts = zeroCounts();
  for (const item of items) counts[item.source] += 1;
  return counts;
}

function assertReportMatchesDirectMerge(batch, label) {
  const report = analyzeSourceSubsetCoverage(batch);
  const sortedSources = [...FIRST_RELEASE_SOURCES].sort(compare);

  assert.deepEqual(report.sources, sortedSources, `${label}: sources`);
  assert.equal(report.subsets.length, 16, `${label}: subset count`);
  assert.equal(report.excludedRowCount, 0, `${label}: excludedRowCount`);
  assert.deepEqual(report.excludedSources, [], `${label}: excludedSources`);

  const baselineGroups = mergeListings(batch);
  const baselineClasses = baselineGroups.map(classifyOrigin);
  const baselineResolved = baselineClasses
    .filter((entry) => entry.kind === "resolved")
    .map(({ repo, path }) => ({ repo, path }))
    .sort(compareOrigins);
  const baselineResolvedKeys = new Set(
    baselineResolved.map(({ repo, path }) => originKey(repo, path)),
  );
  const baselineSourceCounts = countBySource(batch);

  assert.equal(
    report.baseline.rawRowCount,
    batch.length,
    `${label}: baseline rawRowCount`,
  );
  assert.equal(
    report.baseline.distinctResultCount,
    baselineGroups.length,
    `${label}: baseline distinctResultCount`,
  );
  assert.equal(
    report.baseline.resolvedOriginCount,
    baselineResolved.length,
    `${label}: baseline resolvedOriginCount`,
  );
  assert.equal(
    report.baseline.ambiguousResultCount,
    baselineClasses.filter((entry) => entry.kind === "ambiguous").length,
    `${label}: baseline ambiguousResultCount`,
  );
  assert.equal(
    report.baseline.unknownOriginResultCount,
    baselineClasses.filter((entry) => entry.kind === "unknown").length,
    `${label}: baseline unknownOriginResultCount`,
  );
  assert.deepEqual(
    report.baseline.resolvedOrigins,
    baselineResolved,
    `${label}: baseline resolvedOrigins`,
  );
  assert.deepEqual(
    report.baseline.sourceRowCounts,
    baselineSourceCounts,
    `${label}: baseline sourceRowCounts`,
  );
  assert.deepEqual(
    report.baseline.emptySources,
    sortedSources.filter((source) => baselineSourceCounts[source] === 0),
    `${label}: baseline emptySources`,
  );

  for (const group of baselineGroups) {
    assert.deepEqual(
      group.foundOn,
      [...new Set(group.listings.map((item) => item.source))].sort(compare),
      `${label}: baseline foundOn`,
    );
  }

  const baselineKindByListing = new Map();
  for (let i = 0; i < baselineGroups.length; i += 1) {
    const kind = baselineClasses[i].kind;
    for (const item of baselineGroups[i].listings) {
      baselineKindByListing.set(listingIdentity(item), kind);
    }
  }

  for (const subset of report.subsets) {
    const tag = `${label} [${subset.sources.join(",")}]`;
    const subsetSet = new Set(subset.sources);
    const subsetListings = batch.filter((item) => subsetSet.has(item.source));
    const directGroups = mergeListings(subsetListings);
    const directClasses = directGroups.map(classifyOrigin);
    const directSourceCounts = countBySource(subsetListings);

    assert.equal(
      subset.rawRowCount,
      subsetListings.length,
      `${tag}: rawRowCount`,
    );
    assert.equal(
      subset.rawRowDelta,
      subsetListings.length - batch.length,
      `${tag}: rawRowDelta`,
    );
    assert.equal(
      subset.distinctResultCount,
      directGroups.length,
      `${tag}: distinctResultCount`,
    );
    assert.equal(
      subset.distinctResultDelta,
      directGroups.length - baselineGroups.length,
      `${tag}: distinctResultDelta`,
    );

    const resolvedCount = directClasses.filter(
      (entry) => entry.kind === "resolved",
    ).length;
    const ambiguousCount = directClasses.filter(
      (entry) => entry.kind === "ambiguous",
    ).length;
    const unknownCount = directClasses.filter(
      (entry) => entry.kind === "unknown",
    ).length;

    assert.equal(
      subset.resolvedOriginCount,
      resolvedCount,
      `${tag}: resolvedOriginCount`,
    );
    assert.equal(
      subset.ambiguousResultCount,
      ambiguousCount,
      `${tag}: ambiguousResultCount`,
    );
    assert.equal(
      subset.unknownOriginResultCount,
      unknownCount,
      `${tag}: unknownOriginResultCount`,
    );
    assert.equal(
      subset.distinctResultCount,
      resolvedCount + ambiguousCount + unknownCount,
      `${tag}: partition sum`,
    );
    assert.deepEqual(
      subset.sourceRowCounts,
      directSourceCounts,
      `${tag}: sourceRowCounts`,
    );
    assert.deepEqual(
      subset.emptySourcesInSubset,
      subset.sources.filter((source) => directSourceCounts[source] === 0),
      `${tag}: emptySourcesInSubset`,
    );

    const directResolvedKeys = new Set(
      directClasses
        .filter((entry) => entry.kind === "resolved")
        .map((entry) => entry.key),
    );
    const expectedRetained = baselineResolved.filter((origin) =>
      directResolvedKeys.has(originKey(origin.repo, origin.path)),
    );
    const expectedLost = baselineResolved.filter(
      (origin) => !directResolvedKeys.has(originKey(origin.repo, origin.path)),
    );
    assert.deepEqual(
      subset.retainedOrigins,
      expectedRetained,
      `${tag}: retainedOrigins`,
    );
    assert.deepEqual(subset.lostOrigins, expectedLost, `${tag}: lostOrigins`);
    assert.equal(
      subset.vanishedOrigins.length +
        subset.newlyAmbiguousOrigins.length +
        subset.newlyUnknownOrigins.length,
      subset.lostOrigins.length,
      `${tag}: lost origin accounting`,
    );

    const subsetGroupByListing = new Map();
    let expectedReclassified = 0;
    for (let i = 0; i < directGroups.length; i += 1) {
      const group = directGroups[i];
      const cls = directClasses[i];
      assert.deepEqual(
        group.foundOn,
        [...new Set(group.listings.map((item) => item.source))].sort(compare),
        `${tag}: direct foundOn`,
      );
      for (const item of group.listings) {
        const key = listingIdentity(item);
        subsetGroupByListing.set(key, i);
        if (
          (item.repo === undefined || item.path === undefined) &&
          baselineKindByListing.get(key) !== cls.kind
        ) {
          expectedReclassified += 1;
        }
      }
    }
    assert.equal(
      subset.reclassifiedHiddenRowCount,
      expectedReclassified,
      `${tag}: reclassifiedHiddenRowCount`,
    );

    const expectedVanished = [];
    const expectedAmbiguous = [];
    const expectedUnknown = [];
    for (let i = 0; i < baselineGroups.length; i += 1) {
      const baseCls = baselineClasses[i];
      if (baseCls.kind !== "resolved") continue;
      if (directResolvedKeys.has(baseCls.key)) continue;

      const survivingIndices = [
        ...new Set(
          baselineGroups[i].listings
            .map((item) => subsetGroupByListing.get(listingIdentity(item)))
            .filter((idx) => idx !== undefined),
        ),
      ].sort((a, b) => a - b);

      const exact = { repo: baseCls.repo, path: baseCls.path };
      if (survivingIndices.length === 0) {
        expectedVanished.push(exact);
        continue;
      }

      const survivingSources = [
        ...new Set(
          survivingIndices.flatMap((idx) => directGroups[idx].foundOn),
        ),
      ].sort(compare);
      const amb = survivingIndices
        .map((idx) => directClasses[idx])
        .find((entry) => entry.kind === "ambiguous");
      if (amb !== undefined) {
        expectedAmbiguous.push({
          ...exact,
          reason: amb.reason,
          survivingSources,
        });
      } else {
        const unk = survivingIndices
          .map((idx) => directClasses[idx])
          .find((entry) => entry.kind === "unknown");
        expectedUnknown.push({
          ...exact,
          reason: unk ? unk.reason : "no-original-repository",
          survivingSources,
        });
      }
    }

    assert.deepEqual(
      subset.vanishedOrigins,
      expectedVanished.sort(compareOrigins),
      `${tag}: vanishedOrigins`,
    );
    assert.deepEqual(
      subset.newlyAmbiguousOrigins,
      expectedAmbiguous.sort(compareOrigins),
      `${tag}: newlyAmbiguousOrigins`,
    );
    assert.deepEqual(
      subset.newlyUnknownOrigins,
      expectedUnknown.sort(compareOrigins),
      `${tag}: newlyUnknownOrigins`,
    );

    assert.ok(
      baselineResolvedKeys.size >= expectedRetained.length,
      `${tag}: retained origins subset of baseline`,
    );
  }

  // Order-invariance check across reversed and rotated inputs.
  assert.deepEqual(
    analyzeSourceSubsetCoverage([...batch].reverse()),
    report,
    `${label}: reversed input`,
  );
  assert.deepEqual(
    analyzeSourceSubsetCoverage([batch[2], batch[0], batch[3], batch[1]]),
    report,
    `${label}: rotated input`,
  );

  return { report, baselineGroups };
}

function makeSnapshot(repoA, pathA, repoB, pathB, revA, revB, revBridge) {
  return [
    listing(SITE_ORIGIN_A, "https://skillsmp.example/fixture/origin-a", {
      repo: repoA,
      path: pathA,
      contentHash: revA,
    }),
    listing(SITE_ORIGIN_B, "https://skills-sh.example/fixture/origin-b", {
      repo: repoB,
      path: pathB,
      contentHash: revB,
    }),
    listing(SITE_BRIDGE, "https://skills-directory.example/fixture/bridge", {
      contentHash: revBridge,
    }),
    listing(SITE_REPEAT_A, "https://agentskill-sh.example/fixture/repeat-a", {
      repo: repoA,
      path: pathA,
      contentHash: revA,
    }),
  ];
}

function verifySwapScenario(label, repoA, pathA, repoB, pathB) {
  const originA = { repo: repoA, path: pathA };
  const originB = { repo: repoB, path: pathB };
  const expectedOrigins = [originA, originB].sort(compareOrigins);

  const before = makeSnapshot(
    repoA,
    pathA,
    repoB,
    pathB,
    REV_A1,
    REV_B1,
    REV_A1,
  );
  const shared = makeSnapshot(
    repoA,
    pathA,
    repoB,
    pathB,
    REV_SHARED,
    REV_SHARED,
    REV_SHARED,
  );
  const after = makeSnapshot(
    repoA,
    pathA,
    repoB,
    pathB,
    REV_A2,
    REV_B2,
    REV_B2,
  );

  // Before swap: pathless bridge listing attaches to origin A.
  const { report: beforeReport, baselineGroups: beforeGroups } =
    assertReportMatchesDirectMerge(before, `${label} before`);
  assert.equal(beforeReport.baseline.distinctResultCount, 2);
  assert.equal(beforeReport.baseline.resolvedOriginCount, 2);
  assert.equal(beforeReport.baseline.unknownOriginResultCount, 0);
  assert.deepEqual(beforeReport.baseline.resolvedOrigins, expectedOrigins);

  const beforeA = findGroupByUrl(
    beforeGroups,
    "https://skillsmp.example/fixture/origin-a",
  );
  const beforeB = findGroupByUrl(
    beforeGroups,
    "https://skills-sh.example/fixture/origin-b",
  );
  assert.deepEqual(beforeA.foundOn, [
    SITE_REPEAT_A,
    SITE_BRIDGE,
    SITE_ORIGIN_A,
  ]);
  assert.deepEqual(beforeB.foundOn, [SITE_ORIGIN_B]);
  assert.deepEqual(
    findGroupByUrl(
      beforeGroups,
      "https://skills-directory.example/fixture/bridge",
    ).id,
    beforeA.id,
  );

  // Repeating site (agentskill.sh) keeps origin A resolved and keeps the bridge attached.
  const beforeRepeatWithBridge = findSubset(beforeReport, [
    SITE_REPEAT_A,
    SITE_BRIDGE,
  ]);
  assert.equal(beforeRepeatWithBridge.distinctResultCount, 1);
  assert.equal(beforeRepeatWithBridge.resolvedOriginCount, 1);
  assert.equal(beforeRepeatWithBridge.unknownOriginResultCount, 0);
  assert.equal(beforeRepeatWithBridge.reclassifiedHiddenRowCount, 0);
  assert.deepEqual(beforeRepeatWithBridge.retainedOrigins, [originA]);
  assert.deepEqual(beforeRepeatWithBridge.vanishedOrigins, [originB]);

  // Dropping both origin A sites leaves bridge unresolved against origin B.
  const beforeBWithBridge = findSubset(beforeReport, [
    SITE_ORIGIN_B,
    SITE_BRIDGE,
  ]);
  assert.equal(beforeBWithBridge.distinctResultCount, 2);
  assert.equal(beforeBWithBridge.resolvedOriginCount, 1);
  assert.equal(beforeBWithBridge.unknownOriginResultCount, 1);
  assert.equal(beforeBWithBridge.reclassifiedHiddenRowCount, 1);
  assert.deepEqual(beforeBWithBridge.retainedOrigins, [originB]);
  assert.deepEqual(beforeBWithBridge.newlyUnknownOrigins, [
    {
      ...originA,
      reason: "no-original-repository",
      survivingSources: [SITE_BRIDGE],
    },
  ]);

  // Shared revision: identical content at both origins keeps bridge ambiguous/unresolved.
  const { report: sharedReport, baselineGroups: sharedGroups } =
    assertReportMatchesDirectMerge(shared, `${label} shared`);
  assert.equal(sharedReport.baseline.distinctResultCount, 3);
  assert.equal(sharedReport.baseline.resolvedOriginCount, 2);
  assert.equal(sharedReport.baseline.unknownOriginResultCount, 1);
  assert.deepEqual(sharedReport.baseline.resolvedOrigins, expectedOrigins);

  const sharedA = findGroupByUrl(
    sharedGroups,
    "https://skillsmp.example/fixture/origin-a",
  );
  const sharedB = findGroupByUrl(
    sharedGroups,
    "https://skills-sh.example/fixture/origin-b",
  );
  const sharedBridge = findGroupByUrl(
    sharedGroups,
    "https://skills-directory.example/fixture/bridge",
  );
  assert.equal(new Set([sharedA.id, sharedB.id, sharedBridge.id]).size, 3);
  assert.deepEqual(sharedA.foundOn, [SITE_REPEAT_A, SITE_ORIGIN_A]);
  assert.deepEqual(sharedB.foundOn, [SITE_ORIGIN_B]);
  assert.deepEqual(sharedBridge.foundOn, [SITE_BRIDGE]);
  assert.deepEqual(resolveMergedSkillOrigin(sharedBridge), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: [SITE_BRIDGE],
  });

  // Dropping only one copy of origin A still leaves both origins present, so bridge stays unmerged.
  for (const dropOneA of [
    [SITE_REPEAT_A, SITE_ORIGIN_B, SITE_BRIDGE],
    [SITE_ORIGIN_A, SITE_ORIGIN_B, SITE_BRIDGE],
  ]) {
    const entry = findSubset(sharedReport, dropOneA);
    assert.equal(entry.distinctResultCount, 3);
    assert.equal(entry.resolvedOriginCount, 2);
    assert.equal(entry.unknownOriginResultCount, 1);
    assert.equal(entry.reclassifiedHiddenRowCount, 0);
  }

  // Dropping the competing origin resolves the bridge to whichever origin survives.
  for (const singleOriginWithBridge of [
    [SITE_ORIGIN_A, SITE_BRIDGE],
    [SITE_REPEAT_A, SITE_BRIDGE],
    [SITE_ORIGIN_B, SITE_BRIDGE],
  ]) {
    const entry = findSubset(sharedReport, singleOriginWithBridge);
    assert.equal(entry.distinctResultCount, 1);
    assert.equal(entry.resolvedOriginCount, 1);
    assert.equal(entry.unknownOriginResultCount, 0);
    assert.equal(entry.reclassifiedHiddenRowCount, 1);
  }

  // After swap: pathless bridge listing attaches to origin B instead of origin A.
  const { report: afterReport, baselineGroups: afterGroups } =
    assertReportMatchesDirectMerge(after, `${label} after`);
  assert.equal(afterReport.baseline.distinctResultCount, 2);
  assert.equal(afterReport.baseline.resolvedOriginCount, 2);
  assert.equal(afterReport.baseline.unknownOriginResultCount, 0);
  assert.deepEqual(afterReport.baseline.resolvedOrigins, expectedOrigins);

  const afterA = findGroupByUrl(
    afterGroups,
    "https://skillsmp.example/fixture/origin-a",
  );
  const afterB = findGroupByUrl(
    afterGroups,
    "https://skills-sh.example/fixture/origin-b",
  );
  assert.deepEqual(afterA.foundOn, [SITE_REPEAT_A, SITE_ORIGIN_A]);
  assert.deepEqual(afterB.foundOn, [SITE_BRIDGE, SITE_ORIGIN_B]);
  assert.deepEqual(
    findGroupByUrl(
      afterGroups,
      "https://skills-directory.example/fixture/bridge",
    ).id,
    afterB.id,
  );

  // Repeating site no longer resolves the bridge because the bridge now matches origin B.
  const afterRepeatWithBridge = findSubset(afterReport, [
    SITE_REPEAT_A,
    SITE_BRIDGE,
  ]);
  assert.equal(afterRepeatWithBridge.distinctResultCount, 2);
  assert.equal(afterRepeatWithBridge.resolvedOriginCount, 1);
  assert.equal(afterRepeatWithBridge.unknownOriginResultCount, 1);
  assert.equal(afterRepeatWithBridge.reclassifiedHiddenRowCount, 1);
  assert.deepEqual(afterRepeatWithBridge.retainedOrigins, [originA]);
  assert.deepEqual(afterRepeatWithBridge.newlyUnknownOrigins, [
    {
      ...originB,
      reason: "no-original-repository",
      survivingSources: [SITE_BRIDGE],
    },
  ]);

  // Origin B with bridge stays merged and resolved.
  const afterBWithBridge = findSubset(afterReport, [
    SITE_ORIGIN_B,
    SITE_BRIDGE,
  ]);
  assert.equal(afterBWithBridge.distinctResultCount, 1);
  assert.equal(afterBWithBridge.resolvedOriginCount, 1);
  assert.equal(afterBWithBridge.unknownOriginResultCount, 0);
  assert.equal(afterBWithBridge.reclassifiedHiddenRowCount, 0);
  assert.deepEqual(afterBWithBridge.retainedOrigins, [originB]);
  assert.deepEqual(afterBWithBridge.vanishedOrigins, [originA]);
}

await test("merge-subset-after-bridge-version-swap", async (t) => {
  await t.test(
    "tracks subset coverage when a pathless bridge swaps between two distinct repositories",
    () => {
      verifySwapScenario(
        "distinct-repos",
        REPO_A,
        SHARED_PATH,
        REPO_B,
        SHARED_PATH,
      );
    },
  );

  await t.test(
    "tracks subset coverage when a pathless bridge swaps between two folders in the same repository",
    () => {
      verifySwapScenario(
        "same-repo-folders",
        SAME_REPO,
        FOLDER_A,
        SAME_REPO,
        FOLDER_B,
      );
    },
  );
});
