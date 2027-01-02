import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { explainMergeOriginLabelConflicts } from "../packages/core/src/merge-origin-label-conflicts.ts";
import { compareVersionAttributionByOrigin } from "../packages/core/src/merge-version-attribution-transfer.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const REPO = "github.com/example-org/tool-skills";
const TARGET_PATH = "skills/audit-helper";
const NAMESAKE_PATH = "other/audit-helper";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const sortedUnique = (values) => [...new Set(values)].sort(compare);

function originKey(origin) {
  return `${origin.repo.toLowerCase()}::${origin.path ?? ""}`;
}

function row(source, name, path, sourceVersion, listingUrl, repo = REPO) {
  return {
    source,
    name,
    listingUrl,
    repo,
    path,
    sourceVersion,
  };
}

function namesakeRows() {
  return [
    row(
      "alpha",
      "Audit Helper",
      NAMESAKE_PATH,
      "1.0.0",
      "https://alpha.example/other/audit-helper",
    ),
    row(
      "delta",
      "audit-helper",
      NAMESAKE_PATH,
      "2.0.0",
      "https://delta.example/other/audit-helper",
    ),
  ];
}

function round1Rows() {
  return [
    row(
      "alpha",
      "audit-helper",
      TARGET_PATH,
      "1.0.0",
      "https://alpha.example/skills/audit-helper",
    ),
    row(
      "beta",
      "Audit Helper",
      TARGET_PATH,
      "2.0.0",
      "https://beta.example/skills/audit-helper-1",
    ),
    row(
      "beta",
      "Audit Helper",
      TARGET_PATH,
      "2.0.0",
      "https://beta.example/skills/audit-helper-2",
    ),
    row(
      "gamma",
      "audit_helper",
      TARGET_PATH,
      "3.0.0",
      "https://gamma.example/skills/audit-helper",
    ),
    ...namesakeRows(),
  ];
}

function round2Rows() {
  // Swap versions on beta and gamma while retaining all names and URLs.
  return [
    row(
      "alpha",
      "audit-helper",
      TARGET_PATH,
      "1.0.0",
      "https://alpha.example/skills/audit-helper",
    ),
    row(
      "beta",
      "Audit Helper",
      TARGET_PATH,
      "3.0.0",
      "https://beta.example/skills/audit-helper-1",
    ),
    row(
      "beta",
      "Audit Helper",
      TARGET_PATH,
      "3.0.0",
      "https://beta.example/skills/audit-helper-2",
    ),
    row(
      "gamma",
      "audit_helper",
      TARGET_PATH,
      "2.0.0",
      "https://gamma.example/skills/audit-helper",
    ),
    ...namesakeRows(),
  ];
}

function round3Rows() {
  // Keep round 2 versions; change just one alias on one repeated beta listing.
  return [
    row(
      "alpha",
      "audit-helper",
      TARGET_PATH,
      "1.0.0",
      "https://alpha.example/skills/audit-helper",
    ),
    row(
      "beta",
      "Audit Helper",
      TARGET_PATH,
      "3.0.0",
      "https://beta.example/skills/audit-helper-1",
    ),
    row(
      "beta",
      "audit-helper-alt",
      TARGET_PATH,
      "3.0.0",
      "https://beta.example/skills/audit-helper-2",
    ),
    row(
      "gamma",
      "audit_helper",
      TARGET_PATH,
      "2.0.0",
      "https://gamma.example/skills/audit-helper",
    ),
    ...namesakeRows(),
  ];
}

function runRound(rows) {
  const merged = mergeListings(rows);
  const mergedSnapshot = structuredClone(merged);
  const labelConflicts = explainMergeOriginLabelConflicts(merged);
  const disclosures = merged.map((entry) =>
    describeMergedListingVersions(entry),
  );
  assert.deepEqual(merged, mergedSnapshot);
  return { rows, merged, labelConflicts, disclosures };
}

function rowsForOrigin(rows, origin) {
  const key = originKey(origin);
  return rows.filter(
    (item) => originKey({ repo: item.repo, path: item.path }) === key,
  );
}

function reconstructAliases(rows, primaryName) {
  const primaryCounts = new Map();
  const aliasGroups = new Map();

  for (const item of rows) {
    if (item.name === primaryName) {
      primaryCounts.set(item.source, (primaryCounts.get(item.source) ?? 0) + 1);
      continue;
    }
    const refs = aliasGroups.get(item.name) ?? [];
    refs.push({ source: item.source, listingUrl: item.listingUrl });
    aliasGroups.set(item.name, refs);
  }

  const aliases = [...aliasGroups.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([name, rawRefs]) => {
      const listings = rawRefs
        .slice()
        .sort(
          (left, right) =>
            compare(left.source, right.source) ||
            compare(left.listingUrl, right.listingUrl),
        );
      const sourceCounts = new Map();
      for (const ref of listings) {
        sourceCounts.set(ref.source, (sourceCounts.get(ref.source) ?? 0) + 1);
      }
      const sources = sortedUnique(sourceCounts.keys());
      return {
        name,
        sources,
        siteCount: sources.length,
        listingCount: listings.length,
        repeatedWithinSite: [...sourceCounts.values()].some(
          (count) => count > 1,
        ),
        listingUrls: sortedUnique(listings.map((ref) => ref.listingUrl)),
        listings,
      };
    });

  return {
    foundOn: sortedUnique(rows.map((item) => item.source)),
    hasConflicts: aliases.length > 0,
    primarySources: sortedUnique(primaryCounts.keys()),
    primaryRepeatedWithinSite: [...primaryCounts.values()].some(
      (count) => count > 1,
    ),
    aliases,
  };
}

function reconstructVersionSiteSets(rows) {
  const groups = new Map();
  for (const item of rows) {
    const bucket = groups.get(item.sourceVersion) ?? {
      sources: new Set(),
      listingCount: 0,
    };
    bucket.sources.add(item.source);
    bucket.listingCount += 1;
    groups.set(item.sourceVersion, bucket);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([sourceVersion, bucket]) => {
      const sources = sortedUnique(bucket.sources);
      return {
        sourceVersion,
        sources,
        siteCount: sources.length,
        listingCount: bucket.listingCount,
      };
    });
}

function assertRoundMatchesIndependentReconstruction(round) {
  assert.equal(round.merged.length, 2);
  assert.equal(round.labelConflicts.length, 2);
  assert.equal(round.disclosures.length, 2);

  for (let index = 0; index < round.merged.length; index += 1) {
    const mergedEntry = round.merged[index];
    const conflict = round.labelConflicts[index];
    const disclosure = round.disclosures[index];
    const originRows = rowsForOrigin(round.rows, mergedEntry.origin);

    assert.equal(conflict.id, mergedEntry.id);
    assert.equal(disclosure.id, mergedEntry.id);
    assert.deepEqual(conflict.origin, mergedEntry.origin);
    assert.deepEqual(disclosure.origin, mergedEntry.origin);
    assert.equal(conflict.primaryName, mergedEntry.name);

    const expectedLabels = reconstructAliases(originRows, mergedEntry.name);
    assert.deepEqual(conflict.foundOn, expectedLabels.foundOn);
    assert.equal(conflict.hasConflicts, expectedLabels.hasConflicts);
    assert.deepEqual(conflict.primarySources, expectedLabels.primarySources);
    assert.equal(
      conflict.primaryRepeatedWithinSite,
      expectedLabels.primaryRepeatedWithinSite,
    );
    assert.deepEqual(conflict.aliases, expectedLabels.aliases);

    const expectedVersions = reconstructVersionSiteSets(originRows);
    assert.deepEqual(disclosure.versions, expectedVersions);
    assert.deepEqual(disclosure.omittedSources, []);
  }
}

function assertTransitionMatchesIndependentReconstruction(
  beforeRound,
  afterRound,
) {
  const comparison = compareVersionAttributionByOrigin(
    beforeRound.disclosures,
    afterRound.disclosures,
  );
  assert.equal(comparison.length, 2);

  for (const entry of comparison) {
    assert.equal(entry.status, "comparable");
    const key = originKey(entry.origin);

    const beforeConflict = beforeRound.labelConflicts.find(
      (item) => originKey(item.origin) === key,
    );
    const afterConflict = afterRound.labelConflicts.find(
      (item) => originKey(item.origin) === key,
    );
    assert.ok(beforeConflict);
    assert.ok(afterConflict);
    assert.equal(entry.beforeId, beforeConflict.id);
    assert.equal(entry.afterId, afterConflict.id);

    const beforeRows = rowsForOrigin(beforeRound.rows, entry.origin);
    const afterRows = rowsForOrigin(afterRound.rows, entry.origin);

    const beforeVersions = reconstructVersionSiteSets(beforeRows);
    const afterVersions = reconstructVersionSiteSets(afterRows);
    const allVersions = sortedUnique([
      ...beforeVersions.map((group) => group.sourceVersion),
      ...afterVersions.map((group) => group.sourceVersion),
    ]);
    const beforeVersionMap = new Map(
      beforeVersions.map((group) => [group.sourceVersion, group]),
    );
    const afterVersionMap = new Map(
      afterVersions.map((group) => [group.sourceVersion, group]),
    );

    const expectedVersionChanges = allVersions.map((sourceVersion) => {
      const b = beforeVersionMap.get(sourceVersion);
      const a = afterVersionMap.get(sourceVersion);
      const beforeSources = b?.sources ?? [];
      const afterSources = a?.sources ?? [];
      const beforeSet = new Set(beforeSources);
      const afterSet = new Set(afterSources);
      return {
        sourceVersion,
        beforeSources,
        afterSources,
        addedSources: afterSources.filter((s) => !beforeSet.has(s)),
        removedSources: beforeSources.filter((s) => !afterSet.has(s)),
        beforeSiteCount: beforeSources.length,
        afterSiteCount: afterSources.length,
        beforeListingCount: b?.listingCount ?? 0,
        afterListingCount: a?.listingCount ?? 0,
      };
    });

    assert.deepEqual(entry.versionChanges, expectedVersionChanges);

    const allSites = sortedUnique([
      ...beforeRows.map((item) => item.source),
      ...afterRows.map((item) => item.source),
    ]);
    assert.deepEqual(
      entry.siteChanges.map((change) => change.source),
      allSites,
    );

    const expectedSwitched = [];
    const expectedUnchanged = [];
    for (const source of allSites) {
      const bVers = sortedUnique(
        beforeRows
          .filter((item) => item.source === source)
          .map((item) => item.sourceVersion),
      );
      const aVers = sortedUnique(
        afterRows
          .filter((item) => item.source === source)
          .map((item) => item.sourceVersion),
      );
      const change = entry.siteChanges.find((item) => item.source === source);
      assert.deepEqual(change.beforeVersions, bVers);
      assert.deepEqual(change.afterVersions, aVers);
      if (bVers.join("\0") === aVers.join("\0")) {
        assert.equal(change.kind, "unchanged");
        expectedUnchanged.push(source);
      } else {
        assert.equal(change.kind, "switched_version");
        expectedSwitched.push(source);
      }
    }

    assert.deepEqual(entry.switchedSites, expectedSwitched);
    assert.deepEqual(entry.unchangedSites, expectedUnchanged);
    assert.equal(entry.attributionChanged, expectedSwitched.length > 0);
  }

  return comparison;
}

function byPath(items, path) {
  const found = items.find((item) => item.origin?.path === path);
  assert.ok(found, `expected entry for path ${path}`);
  return found;
}

test("swapping versions on two sites keeps aliases and URL pairs on their original sites and folders", () => {
  const round1 = runRound(round1Rows());
  const round2 = runRound(round2Rows());

  assertRoundMatchesIndependentReconstruction(round1);
  assertRoundMatchesIndependentReconstruction(round2);

  const target1 = byPath(round1.labelConflicts, TARGET_PATH);
  const target2 = byPath(round2.labelConflicts, TARGET_PATH);
  const namesake1 = byPath(round1.labelConflicts, NAMESAKE_PATH);
  const namesake2 = byPath(round2.labelConflicts, NAMESAKE_PATH);

  assert.equal(target1.primaryName, "audit-helper");
  assert.deepEqual(target1.foundOn, ["alpha", "beta", "gamma"]);
  assert.equal(target1.hasConflicts, true);
  assert.deepEqual(target1.primarySources, ["alpha"]);
  assert.deepEqual(target2.aliases, target1.aliases);
  assert.deepEqual(namesake2.aliases, namesake1.aliases);

  const betaAlias = target2.aliases.find(
    (alias) => alias.name === "Audit Helper",
  );
  assert.deepEqual(betaAlias, {
    name: "Audit Helper",
    sources: ["beta"],
    siteCount: 1,
    listingCount: 2,
    repeatedWithinSite: true,
    listingUrls: [
      "https://beta.example/skills/audit-helper-1",
      "https://beta.example/skills/audit-helper-2",
    ],
    listings: [
      {
        source: "beta",
        listingUrl: "https://beta.example/skills/audit-helper-1",
      },
      {
        source: "beta",
        listingUrl: "https://beta.example/skills/audit-helper-2",
      },
    ],
  });

  // The namesake keeps its own primary name and alias, separate from target.
  assert.equal(namesake2.primaryName, "Audit Helper");
  assert.deepEqual(namesake2.primarySources, ["alpha"]);
  assert.deepEqual(namesake2.aliases, [
    {
      name: "audit-helper",
      sources: ["delta"],
      siteCount: 1,
      listingCount: 1,
      repeatedWithinSite: false,
      listingUrls: ["https://delta.example/other/audit-helper"],
      listings: [
        {
          source: "delta",
          listingUrl: "https://delta.example/other/audit-helper",
        },
      ],
    },
  ]);

  const comparison = assertTransitionMatchesIndependentReconstruction(
    round1,
    round2,
  );
  const targetComparison = byPath(comparison, TARGET_PATH);
  const namesakeComparison = byPath(comparison, NAMESAKE_PATH);

  assert.equal(targetComparison.sameVersionSet, true);
  assert.equal(targetComparison.sameSiteSet, true);
  assert.equal(targetComparison.attributionChanged, true);
  assert.deepEqual(targetComparison.switchedSites, ["beta", "gamma"]);
  assert.deepEqual(targetComparison.unchangedSites, ["alpha"]);
  assert.deepEqual(targetComparison.versionChanges, [
    {
      sourceVersion: "1.0.0",
      beforeSources: ["alpha"],
      afterSources: ["alpha"],
      addedSources: [],
      removedSources: [],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 1,
      afterListingCount: 1,
    },
    {
      sourceVersion: "2.0.0",
      beforeSources: ["beta"],
      afterSources: ["gamma"],
      addedSources: ["gamma"],
      removedSources: ["beta"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 2,
      afterListingCount: 1,
    },
    {
      sourceVersion: "3.0.0",
      beforeSources: ["gamma"],
      afterSources: ["beta"],
      addedSources: ["beta"],
      removedSources: ["gamma"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 1,
      afterListingCount: 2,
    },
  ]);

  assert.equal(namesakeComparison.sameVersionSet, true);
  assert.equal(namesakeComparison.sameSiteSet, true);
  assert.equal(namesakeComparison.attributionChanged, false);
  assert.deepEqual(namesakeComparison.switchedSites, []);
  assert.deepEqual(namesakeComparison.unchangedSites, ["alpha", "delta"]);
});

test("changing one alias after the version swap updates only that alias without altering version attribution", () => {
  const round1 = runRound(round1Rows());
  const round2 = runRound(round2Rows());
  const round3 = runRound(round3Rows());

  assertRoundMatchesIndependentReconstruction(round3);

  const target3 = byPath(round3.labelConflicts, TARGET_PATH);
  const namesake2 = byPath(round2.labelConflicts, NAMESAKE_PATH);
  const namesake3 = byPath(round3.labelConflicts, NAMESAKE_PATH);

  assert.deepEqual(target3.aliases, [
    {
      name: "Audit Helper",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
      repeatedWithinSite: false,
      listingUrls: ["https://beta.example/skills/audit-helper-1"],
      listings: [
        {
          source: "beta",
          listingUrl: "https://beta.example/skills/audit-helper-1",
        },
      ],
    },
    {
      name: "audit-helper-alt",
      sources: ["beta"],
      siteCount: 1,
      listingCount: 1,
      repeatedWithinSite: false,
      listingUrls: ["https://beta.example/skills/audit-helper-2"],
      listings: [
        {
          source: "beta",
          listingUrl: "https://beta.example/skills/audit-helper-2",
        },
      ],
    },
    {
      name: "audit_helper",
      sources: ["gamma"],
      siteCount: 1,
      listingCount: 1,
      repeatedWithinSite: false,
      listingUrls: ["https://gamma.example/skills/audit-helper"],
      listings: [
        {
          source: "gamma",
          listingUrl: "https://gamma.example/skills/audit-helper",
        },
      ],
    },
  ]);
  assert.deepEqual(namesake3.aliases, namesake2.aliases);

  const aliasOnlyComparison = assertTransitionMatchesIndependentReconstruction(
    round2,
    round3,
  );
  for (const entry of aliasOnlyComparison) {
    assert.equal(entry.sameVersionSet, true);
    assert.equal(entry.sameSiteSet, true);
    assert.equal(entry.attributionChanged, false);
    assert.deepEqual(entry.switchedSites, []);
  }

  const swapOnlyTarget = byPath(
    compareVersionAttributionByOrigin(round1.disclosures, round2.disclosures),
    TARGET_PATH,
  );
  const swapPlusAliasTarget = byPath(
    assertTransitionMatchesIndependentReconstruction(round1, round3),
    TARGET_PATH,
  );
  assert.deepEqual(
    swapPlusAliasTarget.versionChanges,
    swapOnlyTarget.versionChanges,
  );
  assert.deepEqual(
    swapPlusAliasTarget.switchedSites,
    swapOnlyTarget.switchedSites,
  );
  assert.deepEqual(
    swapPlusAliasTarget.unchangedSites,
    swapOnlyTarget.unchangedSites,
  );
});

test("reversed input ordering produces identical alias conflict and version attribution outputs", () => {
  const forward1 = runRound(round1Rows());
  const forward2 = runRound(round2Rows());
  const forward3 = runRound(round3Rows());

  const reversed1 = runRound([...round1Rows()].reverse());
  const reversed2 = runRound([...round2Rows()].reverse());
  const reversed3 = runRound([...round3Rows()].reverse());

  assert.deepEqual(reversed1.labelConflicts, forward1.labelConflicts);
  assert.deepEqual(reversed2.labelConflicts, forward2.labelConflicts);
  assert.deepEqual(reversed3.labelConflicts, forward3.labelConflicts);
  assert.deepEqual(
    compareVersionAttributionByOrigin(
      reversed1.disclosures,
      reversed2.disclosures,
    ),
    compareVersionAttributionByOrigin(
      forward1.disclosures,
      forward2.disclosures,
    ),
  );
  assert.deepEqual(
    compareVersionAttributionByOrigin(
      reversed2.disclosures,
      reversed3.disclosures,
    ),
    compareVersionAttributionByOrigin(
      forward2.disclosures,
      forward3.disclosures,
    ),
  );
});
