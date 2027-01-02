import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";
import { comparePublisherListings } from "../packages/core/src/publisher-listing-consensus.ts";

const ACME = Object.freeze({
  id: "acme",
  name: "Acme Labs",
  organization: "acme-labs",
  organizationId: 1001,
});

const BETA = Object.freeze({
  id: "beta",
  name: "Beta Tools",
  organization: "beta-tools",
  organizationId: 2002,
});

const DIRECTORY = Object.freeze([ACME, BETA]);

function found(overrides = {}) {
  return {
    status: "found",
    fullName: "acme-labs/sample-skill",
    owner: "acme-labs",
    ownerId: ACME.organizationId,
    ownerKind: "organization",
    ...overrides,
  };
}

function makeLookup(records) {
  return async (repo) => {
    const entry = records.get(repo);
    return entry ?? { status: "not-found" };
  };
}

test("accepts both supported fullName forms and ASCII case changes", async () => {
  const cases = [
    {
      label: "owner/repo exact case",
      repo: "github.com/acme-labs/sample-skill",
      record: found({
        fullName: "acme-labs/sample-skill",
        owner: "acme-labs",
      }),
      expectedRepo: "github.com/acme-labs/sample-skill",
    },
    {
      label: "github.com/owner/repo exact case",
      repo: "github.com/acme-labs/sample-skill",
      record: found({
        fullName: "github.com/acme-labs/sample-skill",
        owner: "acme-labs",
      }),
      expectedRepo: "github.com/acme-labs/sample-skill",
    },
    {
      label: "owner/repo with mixed case in fullName and owner",
      repo: "github.com/acme-labs/sample-skill",
      record: found({
        fullName: "Acme-Labs/Sample-Skill",
        owner: "ACME-LABS",
      }),
      expectedRepo: "github.com/Acme-Labs/Sample-Skill",
    },
    {
      label: "github.com/owner/repo with mixed case listing repo",
      repo: "github.com/ACME-LABS/SAMPLE-SKILL",
      record: found({
        fullName: "github.com/acme-labs/sample-skill",
        owner: "Acme-Labs",
      }),
      expectedRepo: "github.com/acme-labs/sample-skill",
    },
  ];

  for (const item of cases) {
    const verdict = await resolvePublisher(
      { repo: item.repo, provider: "Acme Labs" },
      makeLookup(new Map([[item.repo, item.record]])),
      DIRECTORY,
    );
    assert.equal(verdict.status, "official", item.label);
    assert.equal(verdict.provider.id, ACME.id, item.label);
    assert.equal(verdict.repository, item.expectedRepo, item.label);
    assert.equal(verdict.movedFrom, null, item.label);
  }
});

test("returns unknown for incomplete or malformed returned paths even when ownerId matches", async () => {
  const malformedFullNames = [
    "acme-labs",
    "acme-labs/",
    "github.com/acme-labs",
    "github.com/acme-labs/",
    "/sample-skill",
    "acme-labs/sample-skill/extra",
    "github.com/acme-labs/sample-skill/extra",
    "acme-labs/.",
    "acme-labs/..",
    "github.com/github.com/acme-labs/sample-skill",
    "GITHUB.COM/acme-labs/sample-skill",
    "https://github.com/acme-labs/sample-skill",
    " acme-labs/sample-skill ",
    "acme-labs/sample-skill\n",
    "\u0430cme-labs/sample-skill",
    `acme-labs/${"a".repeat(200)}`,
  ];

  for (const fullName of malformedFullNames) {
    const verdict = await resolvePublisher(
      {
        repo: "github.com/acme-labs/sample-skill",
        provider: "Acme Labs",
        official: { basis: "site badge" },
      },
      async () =>
        found({
          fullName,
          owner: ACME.organization,
          ownerId: ACME.organizationId,
          ownerKind: "organization",
        }),
      DIRECTORY,
    );
    assert.equal(verdict.status, "unknown", JSON.stringify(fullName));
    assert.match(verdict.reason, /malformed/i, JSON.stringify(fullName));
  }
});

test("returns unknown for contradictory owner details even when ownerId matches", async () => {
  const contradictions = [
    {
      label: "short fullName owner differs from owner field",
      fullName: "other-org/sample-skill",
      owner: ACME.organization,
    },
    {
      label: "canonical fullName owner differs from owner field",
      fullName: "github.com/other-org/sample-skill",
      owner: ACME.organization,
    },
    {
      label: "fullName matches directory while owner field names another org",
      fullName: "acme-labs/sample-skill",
      owner: "other-org",
    },
    {
      label: "owner field contains non-ASCII look-alike",
      fullName: "acme-labs/sample-skill",
      owner: "\u0430cme-labs",
    },
    {
      label: "owner field has trailing whitespace",
      fullName: "acme-labs/sample-skill",
      owner: "acme-labs ",
    },
  ];

  for (const item of contradictions) {
    const verdict = await resolvePublisher(
      {
        repo: "github.com/acme-labs/sample-skill",
        provider: "Acme Labs",
        official: { basis: "site badge" },
      },
      async () =>
        found({
          fullName: item.fullName,
          owner: item.owner,
          ownerId: ACME.organizationId,
          ownerKind: "organization",
        }),
      DIRECTORY,
    );
    assert.equal(verdict.status, "unknown", item.label);
    assert.match(verdict.reason, /inconsistent/i, item.label);
  }
});

test("preserves genuine transfers, renames, movedFrom, user ownership and conflicting claims", async () => {
  const renamed = await resolvePublisher(
    { repo: "github.com/acme-labs/old-skill", provider: "Acme Labs" },
    async () =>
      found({
        fullName: "acme-labs/new-skill",
        owner: "acme-labs",
      }),
    DIRECTORY,
  );
  assert.equal(renamed.status, "official");
  assert.equal(renamed.repository, "github.com/acme-labs/new-skill");
  assert.equal(renamed.movedFrom, "github.com/acme-labs/old-skill");

  const movedIn = await resolvePublisher(
    { repo: "github.com/old-org/sample-skill", provider: "Acme Labs" },
    async () =>
      found({
        fullName: "github.com/Acme-Labs/sample-skill",
        owner: "acme-labs",
      }),
    DIRECTORY,
  );
  assert.equal(movedIn.status, "official");
  assert.equal(movedIn.repository, "github.com/Acme-Labs/sample-skill");
  assert.equal(movedIn.movedFrom, "github.com/old-org/sample-skill");

  const movedOut = await resolvePublisher(
    {
      repo: "github.com/acme-labs/sample-skill",
      provider: "Acme Labs",
      official: { basis: "site badge" },
    },
    async () =>
      found({
        fullName: "community-org/sample-skill",
        owner: "community-org",
        ownerId: 3003,
        ownerKind: "organization",
      }),
    DIRECTORY,
  );
  assert.equal(movedOut.status, "unofficial");
  assert.equal(movedOut.organization, "community-org");
  assert.equal(movedOut.repository, "github.com/community-org/sample-skill");
  assert.equal(movedOut.movedFrom, "github.com/acme-labs/sample-skill");
  assert.match(movedOut.reason, /site badge/);

  const userOwned = await resolvePublisher(
    {
      repo: "github.com/alice/sample-skill",
      provider: "Acme Labs",
      official: { basis: "featured list" },
    },
    async () =>
      found({
        fullName: "alice/sample-skill",
        owner: "alice",
        ownerId: 4004,
        ownerKind: "user",
      }),
    DIRECTORY,
  );
  assert.equal(userOwned.status, "unofficial");
  assert.equal(userOwned.organization, null);
  assert.equal(userOwned.repository, "github.com/alice/sample-skill");
  assert.match(userOwned.reason, /featured list/);

  const conflictingClaim = await resolvePublisher(
    {
      repo: "github.com/acme-labs/sample-skill",
      provider: "Beta Tools",
    },
    async () =>
      found({
        fullName: "acme-labs/sample-skill",
        owner: "acme-labs",
      }),
    DIRECTORY,
  );
  assert.equal(conflictingClaim.status, "unofficial");
  assert.equal(conflictingClaim.organization, "acme-labs");
  assert.equal(
    conflictingClaim.repository,
    "github.com/acme-labs/sample-skill",
  );
  assert.match(conflictingClaim.reason, /disagrees/i);
});

test("handles ambiguous directory matches and unavailable lookups", async () => {
  const ambiguousDirectory = [
    ACME,
    {
      id: "acme-alt",
      name: "Acme Alt",
      organization: "acme-labs",
      organizationId: 9009,
    },
  ];

  const coherentAmbiguous = await resolvePublisher(
    { repo: "github.com/acme-labs/sample-skill", provider: "Acme Labs" },
    async () => found(),
    ambiguousDirectory,
  );
  assert.equal(coherentAmbiguous.status, "unofficial");

  const inconsistentAmbiguous = await resolvePublisher(
    { repo: "github.com/acme-labs/sample-skill", provider: "Acme Labs" },
    async () =>
      found({
        fullName: "other-org/sample-skill",
        owner: "acme-labs",
      }),
    ambiguousDirectory,
  );
  assert.equal(inconsistentAmbiguous.status, "unknown");

  const unavailable = await resolvePublisher(
    { repo: "github.com/acme-labs/sample-skill", provider: "Acme Labs" },
    async () => ({ status: "unavailable" }),
    DIRECTORY,
  );
  assert.equal(unavailable.status, "unknown");

  const notFound = await resolvePublisher(
    { repo: "github.com/acme-labs/sample-skill", provider: "Acme Labs" },
    async () => ({ status: "not-found" }),
    DIRECTORY,
  );
  assert.equal(notFound.status, "unknown");
});

test("comparePublisherListings propagates unknown for incoherent records and preserves advisory markers", async () => {
  const repo = "github.com/acme-labs/sample-skill";
  const listings = [
    {
      source: "alpha-dir",
      repo,
      provider: "Acme Labs",
      official: { basis: "site badge" },
    },
    {
      source: "beta-dir",
      repo,
      provider: "Beta Tools",
      official: { basis: "editor pick" },
    },
    {
      source: "gamma-dir",
      repo,
    },
  ];

  const contradictory = await comparePublisherListings(
    repo,
    listings,
    async () =>
      found({
        fullName: "other-org/sample-skill",
        owner: "acme-labs",
      }),
    DIRECTORY,
  );
  assert.equal(contradictory.verifiedOwner.status, "unknown");
  for (const item of contradictory.listings) {
    assert.equal(item.comparison, "unknown", item.source);
    assert.equal(item.verdict.status, "unknown", item.source);
  }
  assert.deepEqual(contradictory.listings[0].officialMarker, {
    basis: "site badge",
  });
  assert.deepEqual(contradictory.listings[1].officialMarker, {
    basis: "editor pick",
  });
  assert.equal(contradictory.listings[2].officialMarker, null);

  const coherent = await comparePublisherListings(
    repo,
    listings,
    async () =>
      found({
        fullName: "github.com/Acme-Labs/sample-skill",
        owner: "ACME-LABS",
      }),
    DIRECTORY,
  );
  assert.equal(coherent.verifiedOwner.status, "official");
  assert.equal(coherent.verifiedOwner.providerId, ACME.id);
  assert.equal(
    coherent.verifiedOwner.repository,
    "github.com/Acme-Labs/sample-skill",
  );
  assert.equal(coherent.listings[0].comparison, "agrees");
  assert.equal(coherent.listings[1].comparison, "disagrees");
  assert.equal(coherent.listings[2].comparison, "agrees");
  assert.deepEqual(coherent.listings[1].officialMarker, {
    basis: "editor pick",
  });
});
