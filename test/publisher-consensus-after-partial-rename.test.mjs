import test from "node:test";
import assert from "node:assert/strict";
import { comparePublisherListings } from "../packages/core/src/publisher-listing-consensus.ts";
import { KNOWN_PROVIDERS } from "../packages/core/src/publisher-identity.ts";

const makeOwner = (organization, organizationId, repo) => ({
  status: "found",
  fullName: repo,
  owner: organization,
  ownerId: organizationId,
  ownerKind: "organization",
});

const makeListing = (source, repo, skill, extra = {}) => ({
  source,
  repo: `github.com/${repo}`,
  listingUrl: `https://${source}.example/${skill}`,
  ...extra,
});

const makeLookUp = (observations) => async (repo) => {
  const result = observations[repo];
  if (result instanceof Error) throw result;
  return result ?? { status: "not-found" };
};

const SYNTHETIC_PROVIDERS = Object.freeze([
  Object.freeze({
    id: "northwind",
    name: "Northwind",
    organization: "northwind-org",
    organizationId: 100001,
  }),
  Object.freeze({
    id: "southvale",
    name: "Southvale",
    organization: "southvale-org",
    organizationId: 100002,
  }),
]);

const NEW_REPO = "github.com/northwind-org/new-toolkit";
const OLD_REPO = "github.com/northwind-org/old-toolkit";
const LEGACY_REPO = "github.com/northwind-org/legacy-toolkit";
const ARCHIVED_REPO = "github.com/northwind-org/archived-toolkit";

const newRepoOwner = makeOwner(
  "northwind-org",
  100001,
  "northwind-org/new-toolkit",
);

test("attributes confirmed same-owner rename across two skills while rejecting contradictory claims", async () => {
  const listings = [
    makeListing(
      "alpha-site",
      "northwind-org/new-toolkit",
      "northwind/first-skill",
      {
        provider: "Northwind",
        official: { basis: "site badge" },
      },
    ),
    makeListing(
      "beta-site",
      "northwind-org/old-toolkit",
      "northwind/first-skill",
      {
        provider: "Northwind",
      },
    ),
    makeListing(
      "gamma-site",
      "northwind-org/new-toolkit",
      "northwind/second-skill",
    ),
    makeListing(
      "delta-site",
      "northwind-org/old-toolkit",
      "northwind/second-skill",
      {
        provider: "Southvale",
        official: { basis: "self-declared official" },
      },
    ),
  ];

  const lookUp = makeLookUp({
    [NEW_REPO]: newRepoOwner,
    [OLD_REPO]: newRepoOwner,
  });

  const forward = await comparePublisherListings(
    NEW_REPO,
    listings,
    lookUp,
    SYNTHETIC_PROVIDERS,
  );
  const reverse = await comparePublisherListings(
    NEW_REPO,
    [...listings].reverse(),
    lookUp,
    SYNTHETIC_PROVIDERS,
  );

  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward.verifiedOwner, {
    status: "official",
    providerId: "northwind",
    providerName: "Northwind",
    repository: NEW_REPO,
  });
  assert.deepEqual(
    forward.listings.map(({ source, comparison, verdict, officialMarker }) => ({
      source,
      comparison,
      status: verdict.status,
      repository: verdict.status === "unknown" ? null : verdict.repository,
      movedFrom: verdict.status === "unknown" ? null : verdict.movedFrom,
      officialMarker,
    })),
    [
      {
        source: "alpha-site",
        comparison: "agrees",
        status: "official",
        repository: NEW_REPO,
        movedFrom: null,
        officialMarker: { basis: "site badge" },
      },
      {
        source: "beta-site",
        comparison: "agrees",
        status: "official",
        repository: NEW_REPO,
        movedFrom: OLD_REPO,
        officialMarker: null,
      },
      {
        source: "delta-site",
        comparison: "disagrees",
        status: "unofficial",
        repository: NEW_REPO,
        movedFrom: OLD_REPO,
        officialMarker: { basis: "self-declared official" },
      },
      {
        source: "gamma-site",
        comparison: "agrees",
        status: "official",
        repository: NEW_REPO,
        movedFrom: null,
        officialMarker: null,
      },
    ],
  );
});

test("flags transfer to another owner as disagreement despite contradictory official markers", async () => {
  const listings = [
    makeListing(
      "alpha-site",
      "northwind-org/new-toolkit",
      "northwind/first-skill",
    ),
    makeListing(
      "beta-site",
      "northwind-org/old-toolkit",
      "northwind/first-skill",
      {
        provider: "Northwind",
        official: { basis: "directory verified" },
      },
    ),
    makeListing(
      "gamma-site",
      "northwind-org/new-toolkit",
      "northwind/second-skill",
    ),
    makeListing(
      "delta-site",
      "northwind-org/legacy-toolkit",
      "northwind/second-skill",
      {
        provider: "Northwind",
        official: { basis: "legacy badge" },
      },
    ),
  ];

  const lookUp = makeLookUp({
    [NEW_REPO]: newRepoOwner,
    [OLD_REPO]: makeOwner("southvale-org", 100002, "southvale-org/old-toolkit"),
    [LEGACY_REPO]: makeOwner(
      "outsider-org",
      900003,
      "outsider-org/legacy-toolkit",
    ),
  });

  const result = await comparePublisherListings(
    NEW_REPO,
    listings,
    lookUp,
    SYNTHETIC_PROVIDERS,
  );

  assert.deepEqual(
    result.listings.map(({ source, comparison, verdict, officialMarker }) => ({
      source,
      comparison,
      status: verdict.status,
      organization:
        verdict.status === "unofficial" ? verdict.organization : null,
      movedFrom: verdict.status === "unofficial" ? verdict.movedFrom : null,
      officialMarker,
    })),
    [
      {
        source: "alpha-site",
        comparison: "agrees",
        status: "official",
        organization: null,
        movedFrom: null,
        officialMarker: null,
      },
      {
        source: "beta-site",
        comparison: "disagrees",
        status: "unofficial",
        organization: "southvale-org",
        movedFrom: OLD_REPO,
        officialMarker: { basis: "directory verified" },
      },
      {
        source: "delta-site",
        comparison: "disagrees",
        status: "unofficial",
        organization: "outsider-org",
        movedFrom: LEGACY_REPO,
        officialMarker: { basis: "legacy badge" },
      },
      {
        source: "gamma-site",
        comparison: "agrees",
        status: "official",
        organization: null,
        movedFrom: null,
        officialMarker: null,
      },
    ],
  );

  const beta = result.listings.find((row) => row.source === "beta-site");
  assert.equal(beta.verdict.status, "unofficial");
  assert.match(
    beta.verdict.reason,
    /Listing provider "Northwind" disagrees with repository owner "southvale-org"/,
  );

  const delta = result.listings.find((row) => row.source === "delta-site");
  assert.equal(delta.verdict.status, "unofficial");
  assert.match(
    delta.verdict.reason,
    /moved out of known provider organization/i,
  );
  assert.match(delta.verdict.reason, /outsider-org/);
  assert.match(delta.verdict.reason, /legacy badge/);
});

test("keeps stale listings uncertain when lookup for the old address is missing or unavailable", async () => {
  const listings = [
    makeListing(
      "alpha-site",
      "northwind-org/new-toolkit",
      "northwind/first-skill",
    ),
    makeListing(
      "beta-site",
      "northwind-org/old-toolkit",
      "northwind/first-skill",
      {
        provider: "Northwind",
        official: { basis: "cached badge" },
      },
    ),
    makeListing(
      "gamma-site",
      "northwind-org/archived-toolkit",
      "northwind/second-skill",
      {
        official: { basis: "stale badge" },
      },
    ),
    makeListing(
      "delta-site",
      "northwind-org/new-toolkit",
      "northwind/second-skill",
    ),
  ];

  const lookUp = makeLookUp({
    [NEW_REPO]: newRepoOwner,
    [OLD_REPO]: { status: "not-found" },
    [ARCHIVED_REPO]: { status: "unavailable" },
  });

  const result = await comparePublisherListings(
    NEW_REPO,
    listings,
    lookUp,
    SYNTHETIC_PROVIDERS,
  );

  assert.deepEqual(
    result.listings.map(({ source, comparison, verdict, officialMarker }) => ({
      source,
      comparison,
      status: verdict.status,
      reason: verdict.status === "unknown" ? verdict.reason : null,
      officialMarker,
    })),
    [
      {
        source: "alpha-site",
        comparison: "agrees",
        status: "official",
        reason: null,
        officialMarker: null,
      },
      {
        source: "beta-site",
        comparison: "unknown",
        status: "unknown",
        reason: "Repository was not found.",
        officialMarker: { basis: "cached badge" },
      },
      {
        source: "delta-site",
        comparison: "agrees",
        status: "official",
        reason: null,
        officialMarker: null,
      },
      {
        source: "gamma-site",
        comparison: "unknown",
        status: "unknown",
        reason: "Repository lookup is unavailable.",
        officialMarker: { basis: "stale badge" },
      },
    ],
  );
});

test("reports only remaining listings cleanly after the old listing disappears", async () => {
  const updatedFirst = makeListing(
    "alpha-site",
    "northwind-org/new-toolkit",
    "northwind/first-skill",
  );
  const updatedSecond = makeListing(
    "gamma-site",
    "northwind-org/new-toolkit",
    "northwind/second-skill",
  );

  const scenarios = [
    {
      name: "confirmed same-owner rename",
      oldListing: makeListing(
        "beta-site",
        "northwind-org/old-toolkit",
        "northwind/first-skill",
      ),
      observations: {
        [NEW_REPO]: newRepoOwner,
        [OLD_REPO]: newRepoOwner,
      },
      expectedOldComparison: "agrees",
    },
    {
      name: "transfer to another owner",
      oldListing: makeListing(
        "beta-site",
        "northwind-org/old-toolkit",
        "northwind/first-skill",
        {
          provider: "Northwind",
          official: { basis: "outdated marker" },
        },
      ),
      observations: {
        [NEW_REPO]: newRepoOwner,
        [OLD_REPO]: makeOwner(
          "southvale-org",
          100002,
          "southvale-org/old-toolkit",
        ),
      },
      expectedOldComparison: "disagrees",
    },
    {
      name: "missing lookup for old address",
      oldListing: makeListing(
        "beta-site",
        "northwind-org/old-toolkit",
        "northwind/first-skill",
        {
          provider: "Northwind",
          official: { basis: "outdated marker" },
        },
      ),
      observations: {
        [NEW_REPO]: newRepoOwner,
        [OLD_REPO]: { status: "not-found" },
      },
      expectedOldComparison: "unknown",
    },
  ];

  for (const scenario of scenarios) {
    const lookUp = makeLookUp(scenario.observations);
    const before = await comparePublisherListings(
      NEW_REPO,
      [updatedFirst, scenario.oldListing, updatedSecond],
      lookUp,
      SYNTHETIC_PROVIDERS,
    );
    const after = await comparePublisherListings(
      NEW_REPO,
      [updatedFirst, updatedSecond],
      lookUp,
      SYNTHETIC_PROVIDERS,
    );

    assert.equal(
      before.listings.find((row) => row.source === "beta-site")?.comparison,
      scenario.expectedOldComparison,
      scenario.name,
    );
    assert.deepEqual(after.verifiedOwner, before.verifiedOwner, scenario.name);
    assert.deepEqual(
      after.listings,
      before.listings.filter((row) => row.source !== "beta-site"),
      scenario.name,
    );
    assert.ok(
      after.listings.every(
        (row) =>
          row.comparison === "agrees" &&
          row.verdict.status === "official" &&
          row.verdict.movedFrom === null,
      ),
      scenario.name,
    );
  }
});

test("leaves all comparisons unknown when the reference repo lookup is missing", async () => {
  const listings = [
    makeListing(
      "alpha-site",
      "northwind-org/new-toolkit",
      "northwind/first-skill",
    ),
    makeListing(
      "beta-site",
      "northwind-org/old-toolkit",
      "northwind/first-skill",
      {
        official: { basis: "site badge" },
      },
    ),
  ];

  const result = await comparePublisherListings(
    OLD_REPO,
    listings,
    makeLookUp({
      [NEW_REPO]: newRepoOwner,
      [OLD_REPO]: { status: "not-found" },
    }),
    SYNTHETIC_PROVIDERS,
  );

  assert.deepEqual(result.verifiedOwner, {
    status: "unknown",
    reason: "Repository was not found.",
  });
  assert.deepEqual(
    result.listings.map(({ source, comparison, verdict }) => ({
      source,
      comparison,
      status: verdict.status,
    })),
    [
      { source: "alpha-site", comparison: "unknown", status: "official" },
      { source: "beta-site", comparison: "unknown", status: "unknown" },
    ],
  );
});

test("does not mutate the synthetic directory, default directory, or listings input", async () => {
  const providersCopy = structuredClone(SYNTHETIC_PROVIDERS);
  const knownCopy = structuredClone(KNOWN_PROVIDERS);
  const listings = [
    makeListing(
      "alpha-site",
      "northwind-org/new-toolkit",
      "northwind/first-skill",
    ),
    makeListing(
      "beta-site",
      "northwind-org/old-toolkit",
      "northwind/first-skill",
    ),
  ];
  const listingsCopy = structuredClone(listings);

  await comparePublisherListings(
    NEW_REPO,
    listings,
    makeLookUp({
      [NEW_REPO]: newRepoOwner,
      [OLD_REPO]: newRepoOwner,
    }),
    SYNTHETIC_PROVIDERS,
  );

  assert.deepEqual(SYNTHETIC_PROVIDERS, providersCopy);
  assert.deepEqual(KNOWN_PROVIDERS, knownCopy);
  assert.deepEqual(listings, listingsCopy);
});
