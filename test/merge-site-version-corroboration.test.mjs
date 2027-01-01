import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergeSiteAgreement } from "../packages/core/src/merge-site-agreement.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";
import { compareMergedListingVersionAttribution } from "../packages/core/src/merge-version-attribution-transfer.ts";

const REPO = "github.com/example/skills";
const MAIN_PATH = "skills/formatter";
const CONTROL_PATH = "archive/formatter";
const SOURCES = ["alpha", "beta", "gamma"];

function listing(source, path, sourceVersion, row = "one") {
  return {
    source,
    name: "formatter",
    listingUrl: `https://${source}.example/${path}/${row}`,
    repo: REPO,
    path,
    ...(sourceVersion === undefined ? {} : { sourceVersion }),
  };
}

function refresh(claims, { reverse = false } = {}) {
  const rows = [];
  for (const source of SOURCES) {
    const version = claims[source];
    rows.push(listing(source, MAIN_PATH, version));
    if (source === "alpha" && version !== undefined) {
      rows.push(listing(source, MAIN_PATH, version, "duplicate"));
    }
    rows.push(listing(source, CONTROL_PATH, "control-v1"));
  }
  const merged = mergeListings(reverse ? rows.reverse() : rows);
  return {
    merged,
    main: describeMergedListingVersions(
      merged.find(({ origin }) => origin?.path === MAIN_PATH),
    ),
    control: describeMergedListingVersions(
      merged.find(({ origin }) => origin?.path === CONTROL_PATH),
    ),
  };
}

function assertStableMembership(snapshot) {
  assert.deepEqual(
    snapshot.merged.map(({ origin }) => origin?.path),
    [CONTROL_PATH, MAIN_PATH],
  );
  assert.deepEqual(
    snapshot.merged.map(({ foundOn }) => foundOn),
    [SOURCES, SOURCES],
  );
  const agreement = describeMergeSiteAgreement(snapshot.merged);
  assert.deepEqual(
    agreement.map(
      ({ firstSite, secondSite, sharedResultCount, sharedExactOrigins }) => ({
        firstSite,
        secondSite,
        sharedResultCount,
        sharedExactOrigins,
      }),
    ),
    [
      {
        firstSite: "alpha",
        secondSite: "beta",
        sharedResultCount: 2,
        sharedExactOrigins: [
          { repo: REPO, path: CONTROL_PATH },
          { repo: REPO, path: MAIN_PATH },
        ],
      },
      {
        firstSite: "alpha",
        secondSite: "gamma",
        sharedResultCount: 2,
        sharedExactOrigins: [
          { repo: REPO, path: CONTROL_PATH },
          { repo: REPO, path: MAIN_PATH },
        ],
      },
      {
        firstSite: "beta",
        secondSite: "gamma",
        sharedResultCount: 2,
        sharedExactOrigins: [
          { repo: REPO, path: CONTROL_PATH },
          { repo: REPO, path: MAIN_PATH },
        ],
      },
    ],
  );
}

function assertVersionWitnesses(disclosure, expected) {
  assert.deepEqual(
    disclosure.versions.map(
      ({ sourceVersion, sources, siteCount, listingCount }) => ({
        sourceVersion,
        sources,
        siteCount,
        listingCount,
      }),
    ),
    expected,
  );
  assert.deepEqual(disclosure.omittedSources, ["gamma"]);
}

test("version witnesses change while exact site membership stays constant", () => {
  const first = refresh({ alpha: "v1", beta: "v2", gamma: undefined });
  const exchanged = refresh(
    { alpha: "v2", beta: "v1", gamma: undefined },
    { reverse: true },
  );
  const restored = refresh({ alpha: "v1", beta: "v1", gamma: undefined });

  for (const snapshot of [first, exchanged, restored]) {
    assertStableMembership(snapshot);
    assert.deepEqual(snapshot.control.versions, [
      {
        sourceVersion: "control-v1",
        sources: SOURCES,
        siteCount: 3,
        listingCount: 3,
      },
    ]);
    assert.deepEqual(snapshot.control.omittedSources, []);
  }

  assertVersionWitnesses(first.main, [
    { sourceVersion: "v1", sources: ["alpha"], siteCount: 1, listingCount: 2 },
    { sourceVersion: "v2", sources: ["beta"], siteCount: 1, listingCount: 1 },
  ]);
  assertVersionWitnesses(exchanged.main, [
    { sourceVersion: "v1", sources: ["beta"], siteCount: 1, listingCount: 1 },
    { sourceVersion: "v2", sources: ["alpha"], siteCount: 1, listingCount: 2 },
  ]);
  assertVersionWitnesses(restored.main, [
    {
      sourceVersion: "v1",
      sources: ["alpha", "beta"],
      siteCount: 2,
      listingCount: 3,
    },
  ]);

  const exchange = compareMergedListingVersionAttribution(
    first.main,
    exchanged.main,
  );
  assert.equal(exchange.status, "comparable");
  assert.equal(exchange.sameSiteSet, true);
  assert.equal(exchange.sameVersionSet, true);
  assert.equal(exchange.attributionChanged, true);
  assert.deepEqual(exchange.switchedSites, ["alpha", "beta"]);
  assert.deepEqual(exchange.unchangedSites, ["gamma"]);
  assert.deepEqual(exchange.versionChanges, [
    {
      sourceVersion: "v1",
      beforeSources: ["alpha"],
      afterSources: ["beta"],
      addedSources: ["beta"],
      removedSources: ["alpha"],
      beforeSiteCount: 1,
      afterSiteCount: 1,
      beforeListingCount: 2,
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
      afterListingCount: 2,
    },
  ]);

  const agreementRestored = compareMergedListingVersionAttribution(
    exchanged.main,
    restored.main,
  );
  assert.equal(agreementRestored.status, "comparable");
  assert.equal(agreementRestored.sameSiteSet, true);
  assert.equal(agreementRestored.attributionChanged, true);
  assert.deepEqual(agreementRestored.switchedSites, ["alpha"]);
  assert.deepEqual(agreementRestored.versionChanges, [
    {
      sourceVersion: "v1",
      beforeSources: ["beta"],
      afterSources: ["alpha", "beta"],
      addedSources: ["alpha"],
      removedSources: [],
      beforeSiteCount: 1,
      afterSiteCount: 2,
      beforeListingCount: 1,
      afterListingCount: 3,
    },
    {
      sourceVersion: "v2",
      beforeSources: ["alpha"],
      afterSources: [],
      addedSources: [],
      removedSources: ["alpha"],
      beforeSiteCount: 1,
      afterSiteCount: 0,
      beforeListingCount: 2,
      afterListingCount: 0,
    },
  ]);

  const forward = refresh({ alpha: "v1", beta: "v2", gamma: undefined });
  const reordered = refresh(
    { alpha: "v1", beta: "v2", gamma: undefined },
    { reverse: true },
  );
  assert.deepEqual(forward.main, reordered.main);
});
