import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";
import {
  compareMergedListingVersionAttribution,
  compareVersionAttributionByOrigin,
} from "../packages/core/src/merge-version-attribution-transfer.ts";

const ORIGIN = { repo: "github.com/acme/skills", path: "pdf" };

const listing = (source, sourceVersion, overrides = {}) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}/shared-skill`,
  repo: ORIGIN.repo,
  path: ORIGIN.path,
  ...(sourceVersion === undefined ? {} : { sourceVersion }),
  ...overrides,
});

const disclose = (listings) =>
  mergeListings(listings).map((entry) => describeMergedListingVersions(entry));

test("detects two sites exchanging versions while keeping the same version and site sets", () => {
  const [before] = disclose([listing("alpha", "v1"), listing("beta", "v2")]);
  const [after] = disclose([listing("alpha", "v2"), listing("beta", "v1")]);

  const result = compareMergedListingVersionAttribution(before, after);
  assert.equal(result.status, "comparable");
  assert.deepEqual(result.origin, ORIGIN);
  assert.equal(result.sameVersionSet, true);
  assert.equal(result.sameSiteSet, true);
  assert.equal(result.attributionChanged, true);
  assert.deepEqual(result.switchedSites, ["alpha", "beta"]);
  assert.deepEqual(result.unchangedSites, []);
  assert.deepEqual(result.siteChanges, [
    {
      source: "alpha",
      kind: "switched_version",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: ["v1"],
      afterVersions: ["v2"],
      addedVersions: ["v2"],
      removedVersions: ["v1"],
      beforeOmitted: false,
      afterOmitted: false,
      mixedBefore: false,
      mixedAfter: false,
      omissionChanged: false,
    },
    {
      source: "beta",
      kind: "switched_version",
      presentBefore: true,
      presentAfter: true,
      beforeVersions: ["v2"],
      afterVersions: ["v1"],
      addedVersions: ["v1"],
      removedVersions: ["v2"],
      beforeOmitted: false,
      afterOmitted: false,
      mixedBefore: false,
      mixedAfter: false,
      omissionChanged: false,
    },
  ]);
  assert.deepEqual(result.versionChanges, [
    {
      sourceVersion: "v1",
      beforeSources: ["alpha"],
      afterSources: ["beta"],
      addedSources: ["beta"],
      removedSources: ["alpha"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 1,
      afterListingCount: 1,
    },
    {
      sourceVersion: "v2",
      beforeSources: ["beta"],
      afterSources: ["alpha"],
      addedSources: ["alpha"],
      removedSources: ["beta"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 1,
      afterListingCount: 1,
    },
  ]);
});

test("identifies started reporting, stopped reporting, and single-to-multiple changes", () => {
  const [before] = disclose([
    listing("alpha", undefined),
    listing("beta", "v1"),
    listing("gamma", "v1"),
    listing("delta", "v1"),
    listing("delta", "v2", { listingUrl: "https://delta/two" }),
  ]);
  const [after] = disclose([
    listing("alpha", "v1"),
    listing("beta", undefined),
    listing("gamma", "v1", { listingUrl: "https://gamma/one" }),
    listing("gamma", "v2", { listingUrl: "https://gamma/two" }),
    listing("delta", "v2"),
  ]);

  const result = compareMergedListingVersionAttribution(before, after);
  assert.equal(result.status, "comparable");
  assert.deepEqual(result.startedReportingVersionSites, ["alpha"]);
  assert.deepEqual(result.stoppedReportingVersionSites, ["beta"]);
  assert.deepEqual(result.singleToMultipleSites, ["gamma"]);
  assert.deepEqual(result.multipleToSingleSites, ["delta"]);
  assert.deepEqual(result.disappearedSites, []);
  assert.deepEqual(result.appearedSites, []);
});

test("separates site disappearance from omitted version information", () => {
  const [before] = disclose([
    listing("alpha", "v1"),
    listing("beta", "v1"),
    listing("gamma", "v1"),
  ]);
  const [after] = disclose([
    listing("beta", undefined),
    listing("gamma", "v1"),
    listing("delta", undefined),
  ]);

  const result = compareMergedListingVersionAttribution(before, after);
  assert.equal(result.status, "comparable");
  assert.equal(result.sameSiteSet, false);
  assert.deepEqual(result.disappearedSites, ["alpha"]);
  assert.deepEqual(result.stoppedReportingVersionSites, ["beta"]);
  assert.deepEqual(result.appearedSites, ["delta"]);
  assert.deepEqual(result.unchangedSites, ["gamma"]);

  const bySource = new Map(
    result.siteChanges.map((change) => [change.source, change]),
  );
  assert.equal(bySource.get("alpha").presentAfter, false);
  assert.equal(bySource.get("alpha").afterOmitted, false);
  assert.equal(bySource.get("beta").presentAfter, true);
  assert.equal(bySource.get("beta").afterOmitted, true);
  assert.equal(bySource.get("delta").presentBefore, false);
  assert.equal(bySource.get("delta").afterOmitted, true);
});

test("preserves cases where one site reports both known and unknown values", () => {
  const [before] = disclose([
    listing("alpha", "v1", { listingUrl: "https://alpha/one" }),
    listing("alpha", undefined, { listingUrl: "https://alpha/two" }),
    listing("beta", "v2"),
  ]);
  const [after] = disclose([
    listing("alpha", "v1", { listingUrl: "https://alpha/one" }),
    listing("beta", "v2", { listingUrl: "https://beta/one" }),
    listing("beta", undefined, { listingUrl: "https://beta/two" }),
  ]);

  const result = compareMergedListingVersionAttribution(before, after);
  assert.equal(result.status, "comparable");
  assert.equal(result.sameVersionSet, true);
  assert.equal(result.sameSiteSet, true);
  assert.equal(result.attributionChanged, true);
  assert.deepEqual(result.mixedSitesBefore, ["alpha"]);
  assert.deepEqual(result.mixedSitesAfter, ["beta"]);
  assert.deepEqual(result.omissionChangedSites, ["alpha", "beta"]);

  const bySource = new Map(
    result.siteChanges.map((change) => [change.source, change]),
  );
  assert.equal(bySource.get("alpha").kind, "omission_changed");
  assert.equal(bySource.get("alpha").mixedBefore, true);
  assert.equal(bySource.get("alpha").mixedAfter, false);
  assert.equal(bySource.get("beta").kind, "omission_changed");
  assert.equal(bySource.get("beta").mixedBefore, false);
  assert.equal(bySource.get("beta").mixedAfter, true);
});

test("tracks repeated listings via group listing counts without duplicating sites", () => {
  const [before] = disclose([
    listing("alpha", "v1", { listingUrl: "https://alpha/1" }),
    listing("alpha", "v1", { listingUrl: "https://alpha/2" }),
    listing("beta", "v1", { listingUrl: "https://beta/1" }),
  ]);
  const [after] = disclose([
    listing("alpha", "v1", { listingUrl: "https://alpha/1" }),
    listing("beta", "v1", { listingUrl: "https://beta/1" }),
    listing("beta", "v1", { listingUrl: "https://beta/2" }),
    listing("beta", "v1", { listingUrl: "https://beta/3" }),
  ]);

  const result = compareMergedListingVersionAttribution(before, after);
  assert.equal(result.status, "comparable");
  assert.equal(result.sameVersionSet, true);
  assert.equal(result.sameSiteSet, true);
  assert.equal(result.attributionChanged, false);
  assert.deepEqual(result.unchangedSites, ["alpha", "beta"]);
  assert.deepEqual(result.versionChanges, [
    {
      sourceVersion: "v1",
      beforeSources: ["alpha", "beta"],
      afterSources: ["alpha", "beta"],
      addedSources: [],
      removedSources: [],
      beforeSiteCount: 2,
      afterSiteCount: 2,
      beforeListingCount: 3,
      afterListingCount: 4,
    },
  ]);
});

test("refuses direct comparison when origins differ or are missing", () => {
  const [first] = disclose([listing("alpha", "v1")]);
  const [otherOrigin] = disclose([
    listing("alpha", "v1", { path: "other-path" }),
  ]);
  const [noOrigin] = disclose([
    {
      source: "alpha",
      name: "shared-skill",
      listingUrl: "https://alpha/hidden",
      sourceVersion: "v1",
    },
  ]);

  const mismatch = compareMergedListingVersionAttribution(first, otherOrigin);
  assert.equal(mismatch.status, "uncomparable");
  assert.equal(mismatch.reason, "origin_mismatch");

  const missing = compareMergedListingVersionAttribution(first, noOrigin);
  assert.equal(missing.status, "uncomparable");
  assert.equal(missing.reason, "missing_origin");
});

test("marks a split origin as uncomparable instead of picking one branch", () => {
  const [before] = disclose([listing("alpha", "v1"), listing("beta", "v2")]);
  const splitAfter = [
    describeMergedListingVersions(mergeListings([listing("alpha", "v1")])[0]),
    describeMergedListingVersions(mergeListings([listing("beta", "v2")])[0]),
  ];

  const comparison = compareVersionAttributionByOrigin([before], splitAfter);
  assert.equal(comparison.length, 1);
  assert.equal(comparison[0].status, "uncomparable");
  assert.equal(comparison[0].reason, "split_origin");
  assert.deepEqual(comparison[0].origin, ORIGIN);
  assert.equal(comparison[0].beforeIds.length, 1);
  assert.equal(comparison[0].afterIds.length, 2);
});

test("produces identical output regardless of reordered input pages", () => {
  const beforeItems = [
    listing("zeta", "v2"),
    listing("alpha", "v1"),
    listing("middle", undefined),
    listing("alpha", "v1", { path: "other" }),
    listing("beta", "v2", { path: "other" }),
  ];
  const afterItems = [
    listing("alpha", "v2"),
    listing("zeta", "v1"),
    listing("middle", "v1"),
    listing("beta", "v1", { path: "other" }),
    listing("alpha", "v2", { path: "other" }),
  ];

  const forward = compareVersionAttributionByOrigin(
    disclose(beforeItems),
    disclose(afterItems),
  );
  const reversed = compareVersionAttributionByOrigin(
    disclose([...beforeItems].reverse()).reverse(),
    disclose([...afterItems].reverse()).reverse(),
  );

  assert.deepEqual(forward, reversed);
  assert.equal(forward.length, 2);
  assert.equal(forward[0].status, "comparable");
  assert.equal(forward[1].status, "comparable");
});
