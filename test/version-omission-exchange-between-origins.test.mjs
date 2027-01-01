import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareVersionAttributionByOrigin } from "../packages/core/src/merge-version-attribution-transfer.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const NAME = "pdf-check";
const REPO = "github.com/example/toolbox";
const PATH_A = "skills/pdf-check";
const PATH_B = "templates/pdf-check";
const VERSION = "1.2.0";

function makeListing(source, path, sourceVersion, suffix = "") {
  const urlSuffix = suffix ? `#${suffix}` : "";
  return {
    source,
    name: NAME,
    listingUrl: `https://${source}.example/${path}${urlSuffix}`,
    repo: REPO,
    path,
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
  };
}

function makeSnapshot({ siteAOnPathA, siteAOnPathB }) {
  return [
    makeListing("site-a", PATH_A, siteAOnPathA),
    makeListing("site-b", PATH_A, VERSION),
    makeListing("site-c", PATH_A, VERSION, "versioned"),
    makeListing("site-c", PATH_A, undefined, "omitted"),
    makeListing("site-a", PATH_B, siteAOnPathB),
    makeListing("site-b", PATH_B, VERSION),
    makeListing("site-c", PATH_B, VERSION, "versioned"),
    makeListing("site-c", PATH_B, undefined, "omitted"),
  ];
}

const BEFORE = makeSnapshot({ siteAOnPathA: VERSION, siteAOnPathB: undefined });
const AFTER = makeSnapshot({ siteAOnPathA: undefined, siteAOnPathB: VERSION });

function originKey(origin) {
  return `${origin.repo}:${origin.path ?? ""}`;
}

function pipeline(listings) {
  const merged = mergeListings(listings);
  const disclosures = merged.map((entry) =>
    describeMergedListingVersions(entry),
  );
  return { merged, disclosures };
}

function comparisonByOrigin(entries) {
  return new Map(entries.map((entry) => [originKey(entry.origin), entry]));
}

function countBy(items, keyFn) {
  const counts = new Map();
  for (const item of items) {
    const key = keyFn(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Object.fromEntries(
    [...counts.entries()].sort(([a], [b]) => a.localeCompare(b)),
  );
}

function normalizeMembership(merged) {
  return merged
    .map((group) => ({
      origin: originKey(group.origin),
      name: group.name,
      foundOn: [...group.foundOn].sort(),
      members: group.listings
        .map((item) => ({
          source: item.source,
          listingUrl: item.listingUrl,
          sourceVersion: item.sourceVersion ?? null,
        }))
        .sort((a, b) =>
          `${a.source}|${a.listingUrl}|${a.sourceVersion ?? ""}`.localeCompare(
            `${b.source}|${b.listingUrl}|${b.sourceVersion ?? ""}`,
          ),
        ),
    }))
    .sort((a, b) => a.origin.localeCompare(b.origin));
}

function normalizeDisclosures(disclosures) {
  return disclosures
    .map((item) => ({
      origin: originKey(item.origin),
      name: item.name,
      versions: item.versions.map((group) => ({
        sourceVersion: group.sourceVersion,
        sources: [...group.sources],
        siteCount: group.siteCount,
        listingCount: group.listingCount,
      })),
      omittedSources: [...item.omittedSources],
    }))
    .sort((a, b) => a.origin.localeCompare(b.origin));
}

test("reports per-origin and per-site omission exchanges while global counts and version set stay fixed", () => {
  assert.equal(BEFORE.length, AFTER.length);
  assert.deepEqual(
    countBy(BEFORE, (item) => item.source),
    countBy(AFTER, (item) => item.source),
  );
  assert.deepEqual(
    countBy(BEFORE, (item) => item.sourceVersion ?? "<omitted>"),
    countBy(AFTER, (item) => item.sourceVersion ?? "<omitted>"),
  );
  assert.deepEqual(
    countBy(BEFORE, (item) => item.sourceVersion ?? "<omitted>"),
    { [VERSION]: 5, "<omitted>": 3 },
  );

  const beforeRun = pipeline(BEFORE);
  const afterRun = pipeline(AFTER);

  assert.equal(beforeRun.merged.length, 2);
  assert.equal(afterRun.merged.length, 2);
  for (const run of [beforeRun, afterRun]) {
    assert.deepEqual(
      run.merged.map((group) => group.foundOn),
      [
        ["site-a", "site-b", "site-c"],
        ["site-a", "site-b", "site-c"],
      ],
    );
    assert.deepEqual(
      run.merged.map((group) => group.listings.length),
      [4, 4],
    );
    for (const disclosure of run.disclosures) {
      assert.deepEqual(
        disclosure.versions.map((group) => group.sourceVersion),
        [VERSION],
      );
      assert.ok(disclosure.omittedSources.includes("site-c"));
    }
  }

  const compared = comparisonByOrigin(
    compareVersionAttributionByOrigin(
      beforeRun.disclosures,
      afterRun.disclosures,
    ),
  );
  assert.equal(compared.size, 2);

  const pathA = compared.get(`${REPO}:${PATH_A}`);
  assert.equal(pathA.status, "comparable");
  assert.equal(pathA.sameVersionSet, true);
  assert.equal(pathA.sameSiteSet, true);
  assert.equal(pathA.attributionChanged, true);
  assert.deepEqual(pathA.stoppedReportingVersionSites, ["site-a"]);
  assert.deepEqual(pathA.startedReportingVersionSites, []);
  assert.deepEqual(pathA.omissionChangedSites, []);
  assert.deepEqual(pathA.unchangedSites, ["site-b", "site-c"]);
  assert.deepEqual(pathA.mixedSitesBefore, ["site-c"]);
  assert.deepEqual(pathA.mixedSitesAfter, ["site-c"]);
  assert.deepEqual(pathA.siteChanges, [
    {
      source: "site-a",
      kind: "stopped_reporting_version",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: [VERSION],
      afterVersions: [],
      addedVersions: [],
      removedVersions: [VERSION],
      beforeOmitted: false,
      afterOmitted: true,
      mixedBefore: false,
      mixedAfter: false,
      omissionChanged: true,
    },
    {
      source: "site-b",
      kind: "unchanged",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: [VERSION],
      afterVersions: [VERSION],
      addedVersions: [],
      removedVersions: [],
      beforeOmitted: false,
      afterOmitted: false,
      mixedBefore: false,
      mixedAfter: false,
      omissionChanged: false,
    },
    {
      source: "site-c",
      kind: "unchanged",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: [VERSION],
      afterVersions: [VERSION],
      addedVersions: [],
      removedVersions: [],
      beforeOmitted: true,
      afterOmitted: true,
      mixedBefore: true,
      mixedAfter: true,
      omissionChanged: false,
    },
  ]);
  assert.deepEqual(pathA.versionChanges, [
    {
      sourceVersion: VERSION,
      beforeSources: ["site-a", "site-b", "site-c"],
      afterSources: ["site-b", "site-c"],
      addedSources: [],
      removedSources: ["site-a"],
      beforeSiteCount: 3,
      afterSiteCount: 2,
      beforeListingCount: 3,
      afterListingCount: 2,
    },
  ]);

  const pathB = compared.get(`${REPO}:${PATH_B}`);
  assert.equal(pathB.status, "comparable");
  assert.equal(pathB.sameVersionSet, true);
  assert.equal(pathB.sameSiteSet, true);
  assert.equal(pathB.attributionChanged, true);
  assert.deepEqual(pathB.startedReportingVersionSites, ["site-a"]);
  assert.deepEqual(pathB.stoppedReportingVersionSites, []);
  assert.deepEqual(pathB.omissionChangedSites, []);
  assert.deepEqual(pathB.unchangedSites, ["site-b", "site-c"]);
  assert.deepEqual(pathB.mixedSitesBefore, ["site-c"]);
  assert.deepEqual(pathB.mixedSitesAfter, ["site-c"]);
  assert.deepEqual(pathB.siteChanges, [
    {
      source: "site-a",
      kind: "started_reporting_version",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: [],
      afterVersions: [VERSION],
      addedVersions: [VERSION],
      removedVersions: [],
      beforeOmitted: true,
      afterOmitted: false,
      mixedBefore: false,
      mixedAfter: false,
      omissionChanged: true,
    },
    {
      source: "site-b",
      kind: "unchanged",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: [VERSION],
      afterVersions: [VERSION],
      addedVersions: [],
      removedVersions: [],
      beforeOmitted: false,
      afterOmitted: false,
      mixedBefore: false,
      mixedAfter: false,
      omissionChanged: false,
    },
    {
      source: "site-c",
      kind: "unchanged",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: [VERSION],
      afterVersions: [VERSION],
      addedVersions: [],
      removedVersions: [],
      beforeOmitted: true,
      afterOmitted: true,
      mixedBefore: true,
      mixedAfter: true,
      omissionChanged: false,
    },
  ]);
  assert.deepEqual(pathB.versionChanges, [
    {
      sourceVersion: VERSION,
      beforeSources: ["site-b", "site-c"],
      afterSources: ["site-a", "site-b", "site-c"],
      addedSources: ["site-a"],
      removedSources: [],
      beforeSiteCount: 2,
      afterSiteCount: 3,
      beforeListingCount: 2,
      afterListingCount: 3,
    },
  ]);
});

test("reversing input order preserves normalized membership, disclosures, and attribution comparisons", () => {
  const forwardBefore = pipeline(BEFORE);
  const forwardAfter = pipeline(AFTER);
  const reversedBefore = pipeline([...BEFORE].reverse());
  const reversedAfter = pipeline([...AFTER].reverse());

  assert.deepEqual(
    normalizeMembership(reversedBefore.merged),
    normalizeMembership(forwardBefore.merged),
  );
  assert.deepEqual(
    normalizeMembership(reversedAfter.merged),
    normalizeMembership(forwardAfter.merged),
  );
  assert.deepEqual(
    normalizeDisclosures(reversedBefore.disclosures),
    normalizeDisclosures(forwardBefore.disclosures),
  );
  assert.deepEqual(
    normalizeDisclosures(reversedAfter.disclosures),
    normalizeDisclosures(forwardAfter.disclosures),
  );
  assert.deepEqual(
    compareVersionAttributionByOrigin(
      reversedBefore.disclosures,
      reversedAfter.disclosures,
    ),
    compareVersionAttributionByOrigin(
      forwardBefore.disclosures,
      forwardAfter.disclosures,
    ),
  );
});

test("reversing time flips the direction of each omission and version attribution change", () => {
  const beforeRun = pipeline(BEFORE);
  const afterRun = pipeline(AFTER);
  const forward = comparisonByOrigin(
    compareVersionAttributionByOrigin(
      beforeRun.disclosures,
      afterRun.disclosures,
    ),
  );
  const backward = comparisonByOrigin(
    compareVersionAttributionByOrigin(
      afterRun.disclosures,
      beforeRun.disclosures,
    ),
  );

  for (const key of [`${REPO}:${PATH_A}`, `${REPO}:${PATH_B}`]) {
    const fwd = forward.get(key);
    const bwd = backward.get(key);
    assert.equal(bwd.status, "comparable");
    assert.equal(bwd.sameVersionSet, true);
    assert.equal(bwd.sameSiteSet, true);
    assert.equal(bwd.attributionChanged, true);
    assert.deepEqual(
      bwd.startedReportingVersionSites,
      fwd.stoppedReportingVersionSites,
    );
    assert.deepEqual(
      bwd.stoppedReportingVersionSites,
      fwd.startedReportingVersionSites,
    );
    assert.deepEqual(bwd.unchangedSites, fwd.unchangedSites);
    assert.deepEqual(bwd.mixedSitesBefore, fwd.mixedSitesAfter);
    assert.deepEqual(bwd.mixedSitesAfter, fwd.mixedSitesBefore);

    const bwdSiteA = bwd.siteChanges.find((item) => item.source === "site-a");
    const fwdSiteA = fwd.siteChanges.find((item) => item.source === "site-a");
    assert.equal(bwdSiteA.beforeOmitted, fwdSiteA.afterOmitted);
    assert.equal(bwdSiteA.afterOmitted, fwdSiteA.beforeOmitted);
    assert.deepEqual(bwdSiteA.addedVersions, fwdSiteA.removedVersions);
    assert.deepEqual(bwdSiteA.removedVersions, fwdSiteA.addedVersions);
    assert.equal(bwdSiteA.omissionChanged, true);

    const bwdVersion = bwd.versionChanges[0];
    const fwdVersion = fwd.versionChanges[0];
    assert.deepEqual(bwdVersion.beforeSources, fwdVersion.afterSources);
    assert.deepEqual(bwdVersion.afterSources, fwdVersion.beforeSources);
    assert.deepEqual(bwdVersion.addedSources, fwdVersion.removedSources);
    assert.deepEqual(bwdVersion.removedSources, fwdVersion.addedSources);
    assert.equal(bwdVersion.beforeSiteCount, fwdVersion.afterSiteCount);
    assert.equal(bwdVersion.afterSiteCount, fwdVersion.beforeSiteCount);
    assert.equal(bwdVersion.beforeListingCount, fwdVersion.afterListingCount);
    assert.equal(bwdVersion.afterListingCount, fwdVersion.beforeListingCount);
  }

  assert.deepEqual(
    backward.get(`${REPO}:${PATH_A}`).startedReportingVersionSites,
    ["site-a"],
  );
  assert.deepEqual(
    backward.get(`${REPO}:${PATH_B}`).stoppedReportingVersionSites,
    ["site-a"],
  );
});
