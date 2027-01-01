import assert from "node:assert/strict";
import test from "node:test";
import { disambiguateMergedListingNames } from "../packages/core/src/merge-name-disambiguation.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { compareVersionAttributionByOrigin } from "../packages/core/src/merge-version-attribution-transfer.ts";
import { describeMergedListingVersions } from "../packages/core/src/merged-listing-version-disclosure.ts";

const NAME = "guide";
const SHARED_REPO = "github.com/example/guides";
const DISTINCT_REPO = "github.com/other/guides";

function row(source, repo, path, sourceVersion) {
  return {
    source,
    name: NAME,
    listingUrl: `https://${source}.example/${repo.split("/").at(-1)}/${path}`,
    repo,
    path,
    sourceVersion,
  };
}

const alphaRows = (alphaVersion, betaVersion) => [
  row("site-alpha", SHARED_REPO, "skills/guide", alphaVersion),
  row("site-beta", SHARED_REPO, "skills/guide", betaVersion),
];
const betaRows = (alphaVersion, betaVersion) => [
  row("site-alpha", SHARED_REPO, "templates/guide", alphaVersion),
  row("site-beta", SHARED_REPO, "templates/guide", betaVersion),
];
const gammaRows = () => [
  row("site-gamma", DISTINCT_REPO, "templates/guide", "v1"),
  row("site-delta", DISTINCT_REPO, "templates/guide", "v1"),
];

const stages = [
  {
    name: "initial",
    listings: [
      ...alphaRows("v1", "v1"),
      ...betaRows("v2", "v2"),
      ...gammaRows(),
    ],
  },
  {
    name: "versions exchanged",
    listings: [
      ...alphaRows("v2", "v1"),
      ...betaRows("v1", "v2"),
      ...gammaRows(),
    ],
  },
  {
    name: "third namesake dropped",
    listings: [...alphaRows("v2", "v1"), ...betaRows("v1", "v2")],
  },
  {
    name: "third namesake restored in reverse site order",
    listings: [
      ...alphaRows("v2", "v1"),
      ...betaRows("v1", "v2"),
      ...gammaRows().reverse(),
    ],
  },
];

function originKey(origin) {
  return `${origin.repo}:${origin.path}`;
}

function resultsFor(stage) {
  const merged = mergeListings(stage.listings);
  return {
    merged,
    disclosures: merged.map(describeMergedListingVersions),
    labelled: disambiguateMergedListingNames(merged),
  };
}

function disclosureByOrigin(disclosures) {
  return new Map(disclosures.map((item) => [originKey(item.origin), item]));
}

function labelByOrigin(labelled) {
  return new Map(labelled.map((item) => [originKey(item.origin), item.label]));
}

function claims(disclosure) {
  return disclosure.versions
    .flatMap((version) =>
      version.sources.map((source) => [source, version.sourceVersion]),
    )
    .sort(([left], [right]) => left.localeCompare(right));
}

test("version exchanges preserve origins and labels follow the current result set", () => {
  const results = stages.map(resultsFor);
  const initial = disclosureByOrigin(results[0].disclosures);
  const exchanged = disclosureByOrigin(results[1].disclosures);
  const dropped = disclosureByOrigin(results[2].disclosures);
  const restored = disclosureByOrigin(results[3].disclosures);

  assert.equal(results[0].merged.length, 3);
  assert.deepEqual(
    results[0].merged.map((item) => item.listings.length).sort(),
    [2, 2, 2],
    "each folder group combines only its own two site listings",
  );
  assert.deepEqual(claims(initial.get(`${SHARED_REPO}:skills/guide`)), [
    ["site-alpha", "v1"],
    ["site-beta", "v1"],
  ]);
  assert.deepEqual(claims(initial.get(`${SHARED_REPO}:templates/guide`)), [
    ["site-alpha", "v2"],
    ["site-beta", "v2"],
  ]);
  assert.deepEqual(claims(initial.get(`${DISTINCT_REPO}:templates/guide`)), [
    ["site-delta", "v1"],
    ["site-gamma", "v1"],
  ]);
  assert.equal(
    initial.get(`${SHARED_REPO}:skills/guide`).versions[0].sourceVersion,
    "v1",
    "equal version strings in distinct origins remain separate claims",
  );

  for (let index = 0; index < results.length - 1; index += 1) {
    const comparison = compareVersionAttributionByOrigin(
      results[index].disclosures,
      results[index + 1].disclosures,
    );
    const byOrigin = new Map(
      comparison
        .filter((entry) => entry.origin !== null)
        .map((entry) => [originKey(entry.origin), entry]),
    );

    if (index === 0) {
      assert.equal(
        byOrigin.get(`${SHARED_REPO}:skills/guide`).status,
        "comparable",
      );
      assert.deepEqual(
        byOrigin.get(`${SHARED_REPO}:skills/guide`).switchedSites,
        ["site-alpha"],
      );
      assert.deepEqual(
        byOrigin.get(`${SHARED_REPO}:templates/guide`).switchedSites,
        ["site-alpha"],
      );
      assert.equal(
        byOrigin.get(`${DISTINCT_REPO}:templates/guide`).status,
        "comparable",
      );
    } else if (index === 1) {
      assert.equal(
        byOrigin.get(`${SHARED_REPO}:skills/guide`).status,
        "comparable",
      );
      assert.equal(
        byOrigin.get(`${SHARED_REPO}:templates/guide`).status,
        "comparable",
      );
      assert.equal(
        byOrigin.get(`${DISTINCT_REPO}:templates/guide`).reason,
        "origin_removed",
      );
    } else {
      assert.equal(
        byOrigin.get(`${SHARED_REPO}:skills/guide`).status,
        "comparable",
      );
      assert.equal(
        byOrigin.get(`${SHARED_REPO}:templates/guide`).status,
        "comparable",
      );
      assert.equal(
        byOrigin.get(`${DISTINCT_REPO}:templates/guide`).reason,
        "origin_added",
      );
    }
  }

  assert.deepEqual(claims(exchanged.get(`${SHARED_REPO}:skills/guide`)), [
    ["site-alpha", "v2"],
    ["site-beta", "v1"],
  ]);
  assert.deepEqual(claims(exchanged.get(`${SHARED_REPO}:templates/guide`)), [
    ["site-alpha", "v1"],
    ["site-beta", "v2"],
  ]);
  assert.equal(dropped.size, 2);
  assert.equal(restored.size, 3);
  assert.deepEqual(claims(restored.get(`${DISTINCT_REPO}:templates/guide`)), [
    ["site-delta", "v1"],
    ["site-gamma", "v1"],
  ]);

  assert.deepEqual(
    [...labelByOrigin(results[0].labelled)],
    [
      [`${SHARED_REPO}:skills/guide`, "guide — skills/guide"],
      [
        `${SHARED_REPO}:templates/guide`,
        "guide — templates/guide (github.com/example/guides)",
      ],
      [
        `${DISTINCT_REPO}:templates/guide`,
        "guide — templates/guide (github.com/other/guides)",
      ],
    ],
  );
  assert.deepEqual(
    [...labelByOrigin(results[2].labelled)],
    [
      [`${SHARED_REPO}:skills/guide`, "guide — skills/guide"],
      [`${SHARED_REPO}:templates/guide`, "guide — templates/guide"],
    ],
  );
  assert.deepEqual(
    labelByOrigin(results[3].labelled),
    labelByOrigin(results[0].labelled),
    "restored labels are recalculated from the restored result set",
  );
  assert.deepEqual(
    results[3].merged.at(-1).listings.map((item) => item.source),
    ["site-delta", "site-gamma"],
    "reverse input site order does not change the merged listing order",
  );
});
