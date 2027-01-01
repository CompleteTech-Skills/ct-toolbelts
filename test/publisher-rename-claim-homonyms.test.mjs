import test from "node:test";
import assert from "node:assert/strict";
import {
  KNOWN_PROVIDERS,
  resolvePublisher,
} from "../packages/core/src/publisher-identity.ts";
import { comparePublisherListings } from "../packages/core/src/publisher-listing-consensus.ts";

const ALPHA = Object.freeze({
  id: "alpha",
  name: "Alpha Labs",
  organization: "alpha-labs",
  organizationId: 101001,
});

const BETA = Object.freeze({
  id: "beta",
  name: "Beta Studio",
  organization: "beta-studio",
  organizationId: 202002,
});

const PROVIDERS = Object.freeze([ALPHA, BETA]);

const ALPHA_ORIGINAL_REPO = "github.com/alpha-labs/skills";
const ALPHA_RENAMED_REPO = "github.com/alpha-labs/toolkit";
const BETA_REPO = "github.com/beta-studio/skills";
const OUTSIDER_HOMONYM_REPO = "github.com/gamma-community/skills";
const MISSING_OWNER_REPO = "github.com/alpha-labs/unobserved-skills";

function found(fullName, owner, ownerId, ownerKind = "organization") {
  return Object.freeze({
    status: "found",
    fullName,
    owner,
    ownerId,
    ownerKind,
  });
}

function makeLookup(entries) {
  const map = new Map(entries);
  return async (repo) => map.get(repo) ?? { status: "not-found" };
}

test("renamed homonym repository keeps unchanged provider identity separate", async () => {
  const snapshotBefore = structuredClone(KNOWN_PROVIDERS);

  const originalLookup = makeLookup([
    [
      ALPHA_ORIGINAL_REPO,
      found("alpha-labs/skills", "alpha-labs", ALPHA.organizationId),
    ],
    [
      BETA_REPO,
      found("beta-studio/skills", "beta-studio", BETA.organizationId),
    ],
  ]);

  const alphaBefore = await resolvePublisher(
    { repo: ALPHA_ORIGINAL_REPO, provider: ALPHA.name },
    originalLookup,
    PROVIDERS,
  );
  const betaBefore = await resolvePublisher(
    { repo: BETA_REPO, provider: BETA.name },
    originalLookup,
    PROVIDERS,
  );

  assert.deepEqual(alphaBefore, {
    status: "official",
    provider: ALPHA,
    repository: ALPHA_ORIGINAL_REPO,
    movedFrom: null,
  });
  assert.deepEqual(betaBefore, {
    status: "official",
    provider: BETA,
    repository: BETA_REPO,
    movedFrom: null,
  });

  const renamedLookup = makeLookup([
    [
      ALPHA_ORIGINAL_REPO,
      found("alpha-labs/toolkit", "alpha-labs", ALPHA.organizationId),
    ],
    [
      ALPHA_RENAMED_REPO,
      found("alpha-labs/toolkit", "alpha-labs", ALPHA.organizationId),
    ],
    [
      BETA_REPO,
      found("beta-studio/skills", "beta-studio", BETA.organizationId),
    ],
  ]);

  const alphaFromOldName = await resolvePublisher(
    {
      repo: ALPHA_ORIGINAL_REPO,
      provider: ALPHA.name,
      official: { basis: "legacy Alpha badge" },
    },
    renamedLookup,
    PROVIDERS,
  );
  const alphaFromNewName = await resolvePublisher(
    { repo: ALPHA_RENAMED_REPO, provider: ALPHA.name },
    renamedLookup,
    PROVIDERS,
  );
  const betaAfter = await resolvePublisher(
    { repo: BETA_REPO, provider: BETA.name },
    renamedLookup,
    PROVIDERS,
  );

  assert.deepEqual(alphaFromOldName, {
    status: "official",
    provider: ALPHA,
    repository: ALPHA_RENAMED_REPO,
    movedFrom: ALPHA_ORIGINAL_REPO,
  });
  assert.deepEqual(alphaFromNewName, {
    status: "official",
    provider: ALPHA,
    repository: ALPHA_RENAMED_REPO,
    movedFrom: null,
  });
  assert.deepEqual(betaAfter, betaBefore);

  assert.deepEqual(KNOWN_PROVIDERS, snapshotBefore);
});

test("contradictory provider markers and repository name matches alone do not settle the owner", async () => {
  const lookup = makeLookup([
    [
      ALPHA_ORIGINAL_REPO,
      found("alpha-labs/toolkit", "alpha-labs", ALPHA.organizationId),
    ],
    [
      ALPHA_RENAMED_REPO,
      found("alpha-labs/toolkit", "alpha-labs", ALPHA.organizationId),
    ],
    [
      BETA_REPO,
      found("beta-studio/skills", "beta-studio", BETA.organizationId),
    ],
    [
      OUTSIDER_HOMONYM_REPO,
      found("gamma-community/skills", "gamma-community", 303003),
    ],
  ]);

  const oldMarkerOnUnchangedHomonym = await resolvePublisher(
    {
      repo: BETA_REPO,
      provider: ALPHA.name,
      official: { basis: "stale Alpha listing marker" },
    },
    lookup,
    PROVIDERS,
  );
  assert.equal(oldMarkerOnUnchangedHomonym.status, "unofficial");
  assert.equal(oldMarkerOnUnchangedHomonym.organization, BETA.organization);
  assert.equal(oldMarkerOnUnchangedHomonym.repository, BETA_REPO);
  assert.equal(oldMarkerOnUnchangedHomonym.movedFrom, null);
  assert.match(oldMarkerOnUnchangedHomonym.reason, /Alpha Labs/);
  assert.match(oldMarkerOnUnchangedHomonym.reason, /disagrees/i);

  const wrongMarkerOnRenamedRepo = await resolvePublisher(
    {
      repo: ALPHA_RENAMED_REPO,
      provider: BETA.name,
      official: { basis: "misattributed Beta badge" },
    },
    lookup,
    PROVIDERS,
  );
  assert.equal(wrongMarkerOnRenamedRepo.status, "unofficial");
  assert.equal(wrongMarkerOnRenamedRepo.organization, ALPHA.organization);
  assert.equal(wrongMarkerOnRenamedRepo.repository, ALPHA_RENAMED_REPO);
  assert.equal(wrongMarkerOnRenamedRepo.movedFrom, null);
  assert.match(wrongMarkerOnRenamedRepo.reason, /Beta Studio/);
  assert.match(wrongMarkerOnRenamedRepo.reason, /disagrees/i);

  const outsiderSameShortName = await resolvePublisher(
    {
      repo: OUTSIDER_HOMONYM_REPO,
      provider: ALPHA.name,
      official: { basis: "shared repo name match" },
    },
    lookup,
    PROVIDERS,
  );
  assert.equal(outsiderSameShortName.status, "unofficial");
  assert.equal(outsiderSameShortName.organization, "gamma-community");
  assert.equal(outsiderSameShortName.repository, OUTSIDER_HOMONYM_REPO);
  assert.equal(outsiderSameShortName.movedFrom, null);
  assert.match(outsiderSameShortName.reason, /not a known provider/i);
  assert.match(outsiderSameShortName.reason, /Alpha Labs/);
  assert.match(outsiderSameShortName.reason, /official marker/i);

  // When the old repository name is reused by another organization, it is unofficial.
  const reusedNameLookup = makeLookup([
    [
      ALPHA_ORIGINAL_REPO,
      found("gamma-community/skills", "gamma-community", 303003),
    ],
    [
      BETA_REPO,
      found("beta-studio/skills", "beta-studio", BETA.organizationId),
    ],
  ]);
  const staleListingAfterReuse = await resolvePublisher(
    {
      repo: ALPHA_ORIGINAL_REPO,
      provider: ALPHA.name,
      official: { basis: "old Alpha marker" },
    },
    reusedNameLookup,
    PROVIDERS,
  );
  assert.equal(staleListingAfterReuse.status, "unofficial");
  assert.equal(staleListingAfterReuse.organization, "gamma-community");
  assert.equal(staleListingAfterReuse.repository, OUTSIDER_HOMONYM_REPO);
  assert.equal(staleListingAfterReuse.movedFrom, ALPHA_ORIGINAL_REPO);
  assert.match(staleListingAfterReuse.reason, /moved out/i);

  const betaStillOfficial = await resolvePublisher(
    { repo: BETA_REPO, provider: BETA.name },
    reusedNameLookup,
    PROVIDERS,
  );
  assert.equal(betaStillOfficial.status, "official");
  assert.deepEqual(betaStillOfficial.provider, BETA);
});

test("individual and batch evaluations agree under both input orders including a missing owner", async () => {
  const lookup = makeLookup([
    [
      ALPHA_ORIGINAL_REPO,
      found("alpha-labs/toolkit", "alpha-labs", ALPHA.organizationId),
    ],
    [
      ALPHA_RENAMED_REPO,
      found("alpha-labs/toolkit", "alpha-labs", ALPHA.organizationId),
    ],
    [
      BETA_REPO,
      found("beta-studio/skills", "beta-studio", BETA.organizationId),
    ],
    [
      OUTSIDER_HOMONYM_REPO,
      found("gamma-community/skills", "gamma-community", 303003),
    ],
    [
      MISSING_OWNER_REPO,
      {
        status: "found",
        fullName: "alpha-labs/unobserved-skills",
        owner: "alpha-labs",
        ownerKind: "organization",
      },
    ],
  ]);

  const listings = [
    {
      source: "alpha-current",
      repo: ALPHA_RENAMED_REPO,
      provider: ALPHA.name,
      listingUrl: "https://alpha.example/toolkit",
    },
    {
      source: "alpha-renamed-old-marker",
      repo: ALPHA_ORIGINAL_REPO,
      provider: ALPHA.name,
      official: { basis: "old Alpha marker" },
      listingUrl: "https://legacy.example/alpha-skills",
    },
    {
      source: "beta-homonym",
      repo: BETA_REPO,
      provider: BETA.name,
      listingUrl: "https://beta.example/skills",
    },
    {
      source: "beta-stale-alpha-marker",
      repo: BETA_REPO,
      provider: ALPHA.name,
      official: { basis: "stale Alpha marker" },
      listingUrl: "https://directory.example/confused-skills",
    },
    {
      source: "outsider-homonym",
      repo: OUTSIDER_HOMONYM_REPO,
      provider: ALPHA.name,
      official: { basis: "short name match" },
      listingUrl: "https://outsider.example/skills",
    },
    {
      source: "missing-owner-observation",
      repo: MISSING_OWNER_REPO,
      provider: ALPHA.name,
      official: { basis: "cached official label" },
      listingUrl: "https://missing.example/skills",
    },
  ];

  const individualForward = new Map();
  for (const item of listings) {
    individualForward.set(
      item.source,
      await resolvePublisher(item, lookup, PROVIDERS),
    );
  }
  const individualReverse = new Map();
  for (const item of [...listings].reverse()) {
    individualReverse.set(
      item.source,
      await resolvePublisher(item, lookup, PROVIDERS),
    );
  }

  const batchForward = await comparePublisherListings(
    ALPHA_RENAMED_REPO,
    listings,
    lookup,
    PROVIDERS,
  );
  const batchReverse = await comparePublisherListings(
    ALPHA_RENAMED_REPO,
    [...listings].reverse(),
    lookup,
    PROVIDERS,
  );

  assert.deepEqual(batchForward, batchReverse);
  assert.deepEqual(batchForward.verifiedOwner, {
    status: "official",
    providerId: ALPHA.id,
    providerName: ALPHA.name,
    repository: ALPHA_RENAMED_REPO,
  });

  const bySource = new Map(
    batchForward.listings.map((entry) => [entry.source, entry]),
  );
  assert.equal(bySource.size, listings.length);

  for (const item of listings) {
    const fwd = individualForward.get(item.source);
    const rev = individualReverse.get(item.source);
    const batch = bySource.get(item.source);

    assert.deepEqual(fwd, rev, item.source);
    assert.deepEqual(batch.verdict, fwd, item.source);
    assert.deepEqual(batch.officialMarker, item.official ?? null, item.source);
  }

  assert.equal(bySource.get("alpha-current").comparison, "agrees");
  assert.equal(bySource.get("alpha-renamed-old-marker").comparison, "agrees");
  assert.equal(
    bySource.get("alpha-renamed-old-marker").verdict.movedFrom,
    ALPHA_ORIGINAL_REPO,
  );
  assert.equal(bySource.get("beta-homonym").comparison, "disagrees");
  assert.equal(bySource.get("beta-homonym").verdict.status, "official");
  assert.deepEqual(bySource.get("beta-homonym").verdict.provider, BETA);
  assert.equal(bySource.get("beta-stale-alpha-marker").comparison, "disagrees");
  assert.equal(
    bySource.get("beta-stale-alpha-marker").verdict.status,
    "unofficial",
  );
  assert.equal(bySource.get("outsider-homonym").comparison, "disagrees");
  assert.equal(bySource.get("outsider-homonym").verdict.status, "unofficial");
  assert.equal(bySource.get("missing-owner-observation").comparison, "unknown");
  assert.equal(
    bySource.get("missing-owner-observation").verdict.status,
    "unknown",
  );
  assert.match(
    bySource.get("missing-owner-observation").verdict.reason,
    /incomplete owner details/i,
  );

  // Batch evaluation against the unchanged Beta repository also matches individual verdicts.
  const betaBatchForward = await comparePublisherListings(
    BETA_REPO,
    listings,
    lookup,
    PROVIDERS,
  );
  const betaBatchReverse = await comparePublisherListings(
    BETA_REPO,
    [...listings].reverse(),
    lookup,
    PROVIDERS,
  );
  assert.deepEqual(betaBatchForward, betaBatchReverse);
  assert.deepEqual(betaBatchForward.verifiedOwner, {
    status: "official",
    providerId: BETA.id,
    providerName: BETA.name,
    repository: BETA_REPO,
  });

  const betaBySource = new Map(
    betaBatchForward.listings.map((entry) => [entry.source, entry]),
  );
  assert.equal(betaBySource.get("beta-homonym").comparison, "agrees");
  assert.equal(betaBySource.get("alpha-current").comparison, "disagrees");
  assert.equal(
    betaBySource.get("alpha-renamed-old-marker").comparison,
    "disagrees",
  );
  assert.equal(
    betaBySource.get("beta-stale-alpha-marker").comparison,
    "disagrees",
  );
  assert.equal(betaBySource.get("outsider-homonym").comparison, "disagrees");
  assert.equal(
    betaBySource.get("missing-owner-observation").comparison,
    "unknown",
  );
});
