import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";
import { compareVersionAttributionByOrigin } from "../packages/core/src/merge-version-attribution-transfer.ts";

const repository = "github.com/example/skills";
const targetPath = "skills/shared-auditor";
const controlPath = "skills/other-auditor";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const sortedUnique = (values) => [...new Set(values)].sort(compare);

function originKey(origin) {
  return `${origin.repo}::${origin.path ?? ""}`;
}

function buildSnapshot(targetOverrides) {
  const baseTarget = [
    {
      source: "alpha",
      name: "auditor-alias",
      sourceVersion: "1.0.0",
      listingUrl: "https://alpha.example/skills/shared-auditor",
      repo: repository,
      path: targetPath,
    },
    {
      source: "beta",
      name: "shared-auditor",
      sourceVersion: "1.0.0",
      listingUrl: "https://beta.example/skills/shared-auditor",
      repo: repository,
      path: targetPath,
    },
    {
      source: "gamma",
      name: "shared-auditor",
      sourceVersion: "2.0.0",
      listingUrl: "https://gamma.example/skills/shared-auditor",
      repo: repository,
      path: targetPath,
    },
  ];

  const targetRows = baseTarget.map((row, index) => ({
    ...row,
    ...(targetOverrides ? targetOverrides[index] : {}),
  }));

  const controlRow = {
    source: "delta",
    name: "shared-auditor",
    sourceVersion: "1.0.0",
    listingUrl: "https://delta.example/skills/other-auditor",
    repo: repository,
    path: controlPath,
  };

  return [...targetRows, controlRow];
}

function inspectSnapshot(rows) {
  const merged = mergeListings(rows);
  const names = merged.map((group) => describeAlternateNameProvenance(group));
  const versions = merged.map((group) => describeMergedListingVersions(group));
  return { rows, merged, names, versions };
}

function expectedNameEntries(rows, canonicalName) {
  const byName = new Map();
  for (const row of rows) {
    const entry = byName.get(row.name) ?? {
      sources: [],
      listingUrls: [],
      listingCount: 0,
    };
    entry.sources.push(row.source);
    entry.listingUrls.push(row.listingUrl);
    entry.listingCount += 1;
    byName.set(row.name, entry);
  }
  return [...byName.entries()]
    .sort(([left], [right]) => compare(left, right))
    .map(([name, entry]) => ({
      name,
      isCanonical: name === canonicalName,
      sources: sortedUnique(entry.sources),
      listingCount: entry.listingCount,
      listingUrls: sortedUnique(entry.listingUrls),
    }));
}

function assertSnapshotMatchesRows(snapshot) {
  assert.equal(snapshot.merged.length, 2);

  const expectedOrigins = [
    { repo: repository, path: controlPath },
    { repo: repository, path: targetPath },
  ];
  const actualOrigins = snapshot.merged
    .map((group) => group.origin)
    .sort((left, right) => compare(originKey(left), originKey(right)));
  assert.deepEqual(actualOrigins, expectedOrigins);

  for (const group of snapshot.merged) {
    const groupRows = snapshot.rows.filter(
      (row) => row.repo === group.origin.repo && row.path === group.origin.path,
    );
    assert.deepEqual(
      group.foundOn,
      sortedUnique(groupRows.map((row) => row.source)),
    );
    assert.equal(group.listings.length, groupRows.length);

    const provenance = snapshot.names.find((item) => item.id === group.id);
    assert.ok(provenance);
    assert.deepEqual(provenance.origin, group.origin);
    assert.deepEqual(provenance.foundOn, group.foundOn);
    assert.deepEqual(
      provenance.names,
      expectedNameEntries(groupRows, group.name),
    );

    const versionDisclosure = snapshot.versions.find(
      (item) => item.id === group.id,
    );
    assert.ok(versionDisclosure);
    assert.deepEqual(versionDisclosure.origin, group.origin);
    assert.deepEqual(versionDisclosure.omittedSources, []);

    const expectedVersions = new Map();
    for (const row of groupRows) {
      const bucket = expectedVersions.get(row.sourceVersion) ?? {
        sources: [],
        listingCount: 0,
      };
      bucket.sources.push(row.source);
      bucket.listingCount += 1;
      expectedVersions.set(row.sourceVersion, bucket);
    }
    assert.deepEqual(
      versionDisclosure.versions,
      [...expectedVersions.entries()]
        .sort(([left], [right]) => compare(left, right))
        .map(([sourceVersion, bucket]) => {
          const sources = sortedUnique(bucket.sources);
          return {
            sourceVersion,
            sources,
            siteCount: sources.length,
            listingCount: bucket.listingCount,
          };
        }),
    );
  }
}

function assertAttributionMatchesRows(beforeSnapshot, afterSnapshot) {
  const comparison = compareVersionAttributionByOrigin(
    beforeSnapshot.versions,
    afterSnapshot.versions,
  );
  assert.equal(comparison.length, 2);

  for (const [path, expectedSources] of [
    [targetPath, ["alpha", "beta", "gamma"]],
    [controlPath, ["delta"]],
  ]) {
    const entry = comparison.find(
      (item) => item.origin?.repo === repository && item.origin?.path === path,
    );
    assert.ok(entry);
    assert.equal(entry.status, "comparable");
    assert.equal(entry.sameVersionSet, true);
    assert.equal(entry.sameSiteSet, true);

    const beforeRows = beforeSnapshot.rows.filter((row) => row.path === path);
    const afterRows = afterSnapshot.rows.filter((row) => row.path === path);

    assert.deepEqual(
      entry.siteChanges.map((change) => change.source),
      expectedSources,
    );

    const expectedSwitched = [];
    const expectedUnchanged = [];
    for (const source of expectedSources) {
      const beforeVersions = sortedUnique(
        beforeRows
          .filter((row) => row.source === source)
          .map((row) => row.sourceVersion),
      );
      const afterVersions = sortedUnique(
        afterRows
          .filter((row) => row.source === source)
          .map((row) => row.sourceVersion),
      );
      const change = entry.siteChanges.find((item) => item.source === source);
      assert.ok(change);
      assert.deepEqual(change.beforeVersions, beforeVersions);
      assert.deepEqual(change.afterVersions, afterVersions);
      if (beforeVersions.join("\0") === afterVersions.join("\0")) {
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

    for (const versionChange of entry.versionChanges) {
      const beforeSources = sortedUnique(
        beforeRows
          .filter((row) => row.sourceVersion === versionChange.sourceVersion)
          .map((row) => row.source),
      );
      const afterSources = sortedUnique(
        afterRows
          .filter((row) => row.sourceVersion === versionChange.sourceVersion)
          .map((row) => row.source),
      );
      assert.deepEqual(versionChange.beforeSources, beforeSources);
      assert.deepEqual(versionChange.afterSources, afterSources);
      assert.deepEqual(
        versionChange.addedSources,
        afterSources.filter((source) => !beforeSources.includes(source)),
      );
      assert.deepEqual(
        versionChange.removedSources,
        beforeSources.filter((source) => !afterSources.includes(source)),
      );
      assert.equal(versionChange.beforeSiteCount, beforeSources.length);
      assert.equal(versionChange.afterSiteCount, afterSources.length);
    }
  }

  return comparison;
}

test("rotating version claims among sources leaves alternate name provenance attached to the original sites", () => {
  const baseline = inspectSnapshot(buildSnapshot());
  assertSnapshotMatchesRows(baseline);

  const rotations = [
    [
      { sourceVersion: "2.0.0" },
      { sourceVersion: "1.0.0" },
      { sourceVersion: "1.0.0" },
    ],
    [
      { sourceVersion: "1.0.0" },
      { sourceVersion: "2.0.0" },
      { sourceVersion: "1.0.0" },
    ],
  ];

  const baselineTargetNames = baseline.names.find(
    (item) => item.origin.path === targetPath,
  );
  assert.ok(baselineTargetNames);

  for (const rotation of rotations) {
    const rotated = inspectSnapshot(buildSnapshot(rotation));
    assertSnapshotMatchesRows(rotated);

    const rotatedTargetNames = rotated.names.find(
      (item) => item.origin.path === targetPath,
    );
    assert.ok(rotatedTargetNames);
    assert.deepEqual(rotatedTargetNames.names, baselineTargetNames.names);

    const comparison = assertAttributionMatchesRows(baseline, rotated);
    const targetComparison = comparison.find(
      (item) => item.origin.path === targetPath,
    );
    const controlComparison = comparison.find(
      (item) => item.origin.path === controlPath,
    );
    assert.equal(targetComparison.attributionChanged, true);
    assert.equal(controlComparison.attributionChanged, false);
    assert.deepEqual(controlComparison.unchangedSites, ["delta"]);
  }

  const rotatedBack = inspectSnapshot(
    buildSnapshot([
      { sourceVersion: "1.0.0" },
      { sourceVersion: "1.0.0" },
      { sourceVersion: "2.0.0" },
    ]),
  );
  assertSnapshotMatchesRows(rotatedBack);
  const fullCycle = assertAttributionMatchesRows(baseline, rotatedBack);
  assert.equal(
    fullCycle.every((item) => item.attributionChanged === false),
    true,
  );
});

test("rotating only names updates alternate name provenance while version attribution stays unchanged", () => {
  const baseline = inspectSnapshot(buildSnapshot());
  assertSnapshotMatchesRows(baseline);

  const nameRotations = [
    [
      { name: "shared-auditor" },
      { name: "auditor-alias" },
      { name: "shared-auditor" },
    ],
    [
      { name: "shared-auditor" },
      { name: "shared-auditor" },
      { name: "auditor-alias" },
    ],
  ];

  for (const rotation of nameRotations) {
    const rotated = inspectSnapshot(buildSnapshot(rotation));
    assertSnapshotMatchesRows(rotated);

    const aliasEntry = rotated.names
      .find((item) => item.origin.path === targetPath)
      .names.find((entry) => entry.name === "auditor-alias");
    const canonicalEntry = rotated.names
      .find((item) => item.origin.path === targetPath)
      .names.find((entry) => entry.name === "shared-auditor");
    assert.ok(aliasEntry);
    assert.ok(canonicalEntry);
    assert.equal(aliasEntry.listingCount, 1);
    assert.equal(canonicalEntry.listingCount, 2);
    assert.equal(aliasEntry.sources.includes("delta"), false);
    assert.equal(canonicalEntry.sources.includes("delta"), false);

    const comparison = assertAttributionMatchesRows(baseline, rotated);
    for (const entry of comparison) {
      assert.equal(entry.attributionChanged, false);
      assert.deepEqual(entry.switchedSites, []);
    }
  }
});
