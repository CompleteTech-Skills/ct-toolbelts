import test from "node:test";
import assert from "node:assert/strict";
import {
  KNOWN_PROVIDERS,
  resolvePublisher,
} from "../packages/core/src/publisher-identity.ts";

function mixAsciiCase(value) {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (ch >= "a" && ch <= "z") {
      out += i % 2 === 0 ? ch.toUpperCase() : ch;
    } else if (ch >= "A" && ch <= "Z") {
      out += i % 2 === 1 ? ch.toLowerCase() : ch;
    } else {
      out += ch;
    }
  }
  return out;
}

function ownerRecord(provider, repoName = "synthetic-skill", overrides = {}) {
  return {
    status: "found",
    fullName: `${provider.organization}/${repoName}`,
    owner: provider.organization,
    ownerId: provider.organizationId,
    ownerKind: "organization",
    ...overrides,
  };
}

function createMapLookup(entries) {
  const calls = [];
  const table = new Map(entries);
  const lookUp = async (repo) => {
    calls.push(repo);
    if (!table.has(repo)) {
      return { status: "not-found" };
    }
    const value = table.get(repo);
    if (typeof value === "function") {
      return value(repo);
    }
    return value;
  };
  return { lookUp, calls };
}

test("reviewed provider table has distinct frozen rows with unique identities", () => {
  assert.ok(Object.isFrozen(KNOWN_PROVIDERS));
  assert.ok(KNOWN_PROVIDERS.length > 0);

  const ids = new Set();
  const names = new Set();
  const organizations = new Set();
  const organizationIds = new Set();

  for (const row of KNOWN_PROVIDERS) {
    assert.ok(Object.isFrozen(row));
    assert.equal(typeof row.id, "string");
    assert.equal(typeof row.name, "string");
    assert.equal(typeof row.organization, "string");
    assert.equal(typeof row.organizationId, "number");
    assert.ok(row.id.length > 0);
    assert.ok(row.name.length > 0);
    assert.ok(row.organization.length > 0);
    assert.ok(Number.isSafeInteger(row.organizationId));
    assert.ok(row.organizationId > 0);

    const idKey = row.id.toLowerCase();
    const nameKey = row.name.toLowerCase();
    const orgKey = row.organization.toLowerCase();

    assert.equal(ids.has(idKey), false, `duplicate id: ${row.id}`);
    assert.equal(names.has(nameKey), false, `duplicate name: ${row.name}`);
    assert.equal(
      organizations.has(orgKey),
      false,
      `duplicate organization: ${row.organization}`,
    );
    assert.equal(
      organizationIds.has(row.organizationId),
      false,
      `duplicate organizationId: ${row.organizationId}`,
    );

    ids.add(idKey);
    names.add(nameKey);
    organizations.add(orgKey);
    organizationIds.add(row.organizationId);
  }
});

test("every reviewed provider accepts its documented claim forms with exact owner and id", async () => {
  for (const provider of KNOWN_PROVIDERS) {
    const repo = `github.com/${provider.organization}/synthetic-skill`;
    const { lookUp, calls } = createMapLookup([[repo, ownerRecord(provider)]]);

    const claims = [
      undefined,
      "",
      "   ",
      provider.id,
      provider.name,
      provider.organization,
    ];

    for (const claim of claims) {
      const verdict = await resolvePublisher({ repo, provider: claim }, lookUp);
      assert.equal(
        verdict.status,
        "official",
        `${provider.id} with claim ${String(claim)}`,
      );
      assert.deepEqual(verdict.provider, provider);
      assert.ok(Object.isFrozen(verdict.provider));
      assert.equal(verdict.repository, repo);
      assert.equal(verdict.movedFrom, null);
    }

    assert.equal(calls.length, claims.length);
  }
});

test("every reviewed provider accepts mixed ASCII case for claims, repo, and lookup owner", async () => {
  for (const provider of KNOWN_PROVIDERS) {
    const repoOwner = mixAsciiCase(provider.organization);
    const repo = `github.com/${repoOwner}/Synthetic-Skill`;
    const lookupOwner = provider.organization.toUpperCase();
    const lookupFullName = `${lookupOwner}/Synthetic-Skill`;

    const { lookUp } = createMapLookup([
      [
        repo,
        ownerRecord(provider, "Synthetic-Skill", {
          fullName: lookupFullName,
          owner: lookupOwner,
        }),
      ],
    ]);

    const mixedClaims = [
      mixAsciiCase(provider.id),
      mixAsciiCase(provider.name),
      mixAsciiCase(provider.organization),
    ];

    for (const claim of mixedClaims) {
      const verdict = await resolvePublisher({ repo, provider: claim }, lookUp);
      assert.equal(
        verdict.status,
        "official",
        `${provider.id} mixed case claim ${claim}`,
      );
      assert.deepEqual(verdict.provider, provider);
      assert.equal(verdict.repository, `github.com/${lookupFullName}`);
      assert.equal(verdict.movedFrom, null);
    }
  }
});

test("crossing every reviewed provider claim with every other reviewed owner stays unofficial", async () => {
  for (const actual of KNOWN_PROVIDERS) {
    const repo = `github.com/${actual.organization}/synthetic-skill`;
    const { lookUp } = createMapLookup([[repo, ownerRecord(actual)]]);

    for (const claimed of KNOWN_PROVIDERS) {
      if (claimed.id === actual.id) continue;

      const claims = [
        claimed.id,
        claimed.name,
        claimed.organization,
        mixAsciiCase(claimed.name),
      ];

      for (const claim of claims) {
        const verdict = await resolvePublisher(
          {
            repo,
            provider: claim,
            official: { basis: "synthetic directory badge" },
          },
          lookUp,
        );
        assert.equal(
          verdict.status,
          "unofficial",
          `owner=${actual.id} claimed=${claim}`,
        );
        assert.equal(verdict.organization, actual.organization);
        assert.equal(verdict.repository, repo);
        assert.equal(verdict.movedFrom, null);
        assert.match(verdict.reason, /disagrees/i);
        assert.ok(
          verdict.reason.includes(claim),
          `reason should mention "${claim}": ${verdict.reason}`,
        );
      }
    }
  }
});

test("matching login with wrong numeric organizationId is unofficial for every provider", async () => {
  for (const provider of KNOWN_PROVIDERS) {
    const repo = `github.com/${provider.organization}/synthetic-skill`;
    const wrongId = provider.organizationId + 1;
    const { lookUp } = createMapLookup([
      [repo, ownerRecord(provider, "synthetic-skill", { ownerId: wrongId })],
    ]);

    for (const claim of [provider.id, provider.name, provider.organization]) {
      const verdict = await resolvePublisher(
        {
          repo,
          provider: claim,
          official: { basis: "synthetic site badge" },
        },
        lookUp,
      );
      assert.equal(
        verdict.status,
        "unofficial",
        `${provider.id} wrong id with claim ${claim}`,
      );
      assert.equal(verdict.organization, provider.organization);
      assert.equal(verdict.repository, repo);
      assert.equal(verdict.movedFrom, null);
      assert.match(verdict.reason, new RegExp(String(wrongId)));
      assert.match(verdict.reason, new RegExp(String(provider.organizationId)));
      assert.match(verdict.reason, /synthetic site badge/);
    }
  }
});

test("same login reported as a personal user account is unofficial for every provider", async () => {
  for (const provider of KNOWN_PROVIDERS) {
    const repo = `github.com/${provider.organization}/synthetic-skill`;
    const { lookUp } = createMapLookup([
      [repo, ownerRecord(provider, "synthetic-skill", { ownerKind: "user" })],
    ]);

    for (const claim of [
      undefined,
      provider.id,
      provider.name,
      provider.organization,
    ]) {
      const verdict = await resolvePublisher(
        {
          repo,
          provider: claim,
          official: { basis: "synthetic profile badge" },
        },
        lookUp,
      );
      assert.equal(
        verdict.status,
        "unofficial",
        `${provider.id} user account with claim ${String(claim)}`,
      );
      assert.equal(verdict.organization, null);
      assert.equal(verdict.repository, repo);
      assert.equal(verdict.movedFrom, null);
      assert.match(verdict.reason, /user/i);
      assert.match(verdict.reason, /synthetic profile badge/);
    }
  }
});

test("renamed repositories preserve provider identity only when resolved owner agrees", async () => {
  for (let i = 0; i < KNOWN_PROVIDERS.length; i += 1) {
    const provider = KNOWN_PROVIDERS[i];
    const other = KNOWN_PROVIDERS[(i + 1) % KNOWN_PROVIDERS.length];
    const oldRepo = `github.com/${provider.organization}/old-synthetic-skill`;
    const newRepo = `github.com/${provider.organization}/new-synthetic-skill`;
    const externalOldRepo = "github.com/synthetic-origin/old-skill";

    const { lookUp } = createMapLookup([
      [oldRepo, ownerRecord(provider, "new-synthetic-skill")],
      [externalOldRepo, ownerRecord(provider, "adopted-synthetic-skill")],
    ]);

    const sameOrgRename = await resolvePublisher(
      { repo: oldRepo, provider: provider.name },
      lookUp,
    );
    assert.equal(sameOrgRename.status, "official");
    assert.deepEqual(sameOrgRename.provider, provider);
    assert.equal(sameOrgRename.repository, newRepo);
    assert.equal(sameOrgRename.movedFrom, oldRepo);

    const renameWithConflict = await resolvePublisher(
      {
        repo: oldRepo,
        provider: other.name,
        official: { basis: "synthetic rename badge" },
      },
      lookUp,
    );
    assert.equal(renameWithConflict.status, "unofficial");
    assert.equal(renameWithConflict.organization, provider.organization);
    assert.equal(renameWithConflict.repository, newRepo);
    assert.equal(renameWithConflict.movedFrom, oldRepo);
    assert.match(renameWithConflict.reason, /disagrees/i);
    assert.ok(renameWithConflict.reason.includes(other.name));

    const movedIn = await resolvePublisher(
      { repo: externalOldRepo, provider: provider.organization },
      lookUp,
    );
    assert.equal(movedIn.status, "official");
    assert.deepEqual(movedIn.provider, provider);
    assert.equal(
      movedIn.repository,
      `github.com/${provider.organization}/adopted-synthetic-skill`,
    );
    assert.equal(movedIn.movedFrom, externalOldRepo);

    const movedOutRepo = `github.com/${provider.organization}/transferred-synthetic-skill`;
    const { lookUp: movedOutLookUp } = createMapLookup([
      [movedOutRepo, ownerRecord(other, "transferred-synthetic-skill")],
    ]);
    const movedOut = await resolvePublisher(
      {
        repo: movedOutRepo,
        provider: provider.name,
        official: { basis: "stale synthetic badge" },
      },
      movedOutLookUp,
    );
    assert.equal(movedOut.status, "unofficial");
    assert.equal(movedOut.organization, other.organization);
    assert.equal(
      movedOut.repository,
      `github.com/${other.organization}/transferred-synthetic-skill`,
    );
    assert.equal(movedOut.movedFrom, movedOutRepo);
    assert.match(movedOut.reason, /disagrees/i);
    assert.ok(movedOut.reason.includes(provider.name));
    assert.ok(movedOut.reason.includes(other.organization));

    const movedToExternalRepo = `github.com/${provider.organization}/external-synthetic-skill`;
    const { lookUp: externalLookUp } = createMapLookup([
      [
        movedToExternalRepo,
        {
          status: "found",
          fullName: "synthetic-external/external-synthetic-skill",
          owner: "synthetic-external",
          ownerId: 900002,
          ownerKind: "organization",
        },
      ],
    ]);
    const movedToExternal = await resolvePublisher(
      {
        repo: movedToExternalRepo,
        provider: provider.name,
        official: { basis: "stale synthetic badge" },
      },
      externalLookUp,
    );
    assert.equal(movedToExternal.status, "unofficial");
    assert.equal(movedToExternal.organization, "synthetic-external");
    assert.equal(
      movedToExternal.repository,
      "github.com/synthetic-external/external-synthetic-skill",
    );
    assert.equal(movedToExternal.movedFrom, movedToExternalRepo);
    assert.match(movedToExternal.reason, /moved out/i);
    assert.match(movedToExternal.reason, /stale synthetic badge/);
  }
});

test("unavailable lookups and official markers never supply missing ownership", async () => {
  for (const provider of KNOWN_PROVIDERS) {
    const repo = `github.com/${provider.organization}/synthetic-skill`;
    const failureModes = [
      { status: "unavailable" },
      { status: "not-found" },
      () => Promise.reject(new Error("offline test failure")),
    ];

    for (const outcome of failureModes) {
      const { lookUp, calls } = createMapLookup([[repo, outcome]]);
      const verdict = await resolvePublisher(
        {
          repo,
          provider: provider.name,
          official: { basis: "synthetic official marker" },
        },
        lookUp,
      );
      assert.equal(verdict.status, "unknown");
      assert.ok(verdict.reason.length > 0);
      assert.deepEqual(calls, [repo]);
    }
  }

  let uncalled = 0;
  const neverCalled = async () => {
    uncalled += 1;
    return ownerRecord(KNOWN_PROVIDERS[0]);
  };
  for (const repo of [undefined, "invalid/repo-name"]) {
    const verdict = await resolvePublisher(
      {
        repo,
        provider: KNOWN_PROVIDERS[0].name,
        official: { basis: "synthetic official marker" },
      },
      neverCalled,
    );
    assert.equal(verdict.status, "unknown");
    assert.ok(verdict.reason.length > 0);
  }
  assert.equal(uncalled, 0);

  const nonReviewedRepo = "github.com/synthetic-community/helper-skill";
  const { lookUp: communityLookUp } = createMapLookup([
    [
      nonReviewedRepo,
      {
        status: "found",
        fullName: "synthetic-community/helper-skill",
        owner: "synthetic-community",
        ownerId: 900001,
        ownerKind: "organization",
      },
    ],
  ]);
  const communityVerdict = await resolvePublisher(
    {
      repo: nonReviewedRepo,
      official: { basis: "synthetic site badge" },
    },
    communityLookUp,
  );
  assert.equal(communityVerdict.status, "unofficial");
  assert.equal(communityVerdict.organization, "synthetic-community");
  assert.equal(communityVerdict.repository, nonReviewedRepo);
  assert.equal(communityVerdict.movedFrom, null);
  assert.match(communityVerdict.reason, /synthetic site badge/);
});
