import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../../packages/core/src/approval-decisions.ts";
import { mergeListings } from "../../packages/core/src/merge-listings.ts";
import {
  KNOWN_PROVIDERS,
  resolvePublisher,
} from "../../packages/core/src/publisher-identity.ts";

const ANTHROPIC = KNOWN_PROVIDERS.find(
  (provider) => provider.id === "anthropic",
);

assert.ok(ANTHROPIC, "KNOWN_PROVIDERS must include anthropic");

const FAKE_ORG = "example-org";
const FAKE_ORG_ID = 100001;
const SHARED_HASH = "a".repeat(64);

function foundOrg(owner, repoName, ownerId = FAKE_ORG_ID) {
  return {
    status: "found",
    fullName: `${owner}/${repoName}`,
    owner,
    ownerId,
    ownerKind: "organization",
  };
}

function makeListing(overrides = {}) {
  return {
    source: "example-directory",
    name: "sample-skill",
    listingUrl: "https://skills.example/items/sample-skill",
    scores: [{ label: "stars", value: 10 }],
    ...overrides,
  };
}

function fakeLookup(resultByRepo) {
  return async (repo) => resultByRepo.get(repo) ?? { status: "not-found" };
}

test("the reviewed organization is Anthropic", async () => {
  const repo = `github.com/${ANTHROPIC.organization}/sample-skill`;
  const listing = makeListing({
    provider: ANTHROPIC.name,
    repo,
  });

  const verdict = await resolvePublisher(
    listing,
    fakeLookup(
      new Map([
        [
          repo,
          foundOrg(
            ANTHROPIC.organization,
            "sample-skill",
            ANTHROPIC.organizationId,
          ),
        ],
      ]),
    ),
  );

  assert.equal(verdict.status, "official");
  assert.equal(verdict.provider.id, ANTHROPIC.id);
  assert.equal(verdict.provider.name, ANTHROPIC.name);
  assert.equal(verdict.provider.organization, ANTHROPIC.organization);
  assert.equal(verdict.provider.organizationId, ANTHROPIC.organizationId);
  assert.equal(verdict.repository, repo);
  assert.equal(verdict.movedFrom, null);
});

test("a claimed provider name is not enough", async () => {
  const repo = `github.com/${FAKE_ORG}/sample-skill`;
  const listing = makeListing({
    provider: "Anthropic",
    repo,
  });

  const verdict = await resolvePublisher(
    listing,
    fakeLookup(new Map([[repo, foundOrg(FAKE_ORG, "sample-skill")]])),
  );

  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, FAKE_ORG);
  assert.equal(verdict.repository, repo);
  assert.equal(verdict.movedFrom, null);
  assert.match(verdict.reason, /disagrees/i);
  assert.match(verdict.reason, /Anthropic/);
});

test("a site's official marker is not enough", async () => {
  const repo = `github.com/${FAKE_ORG}/sample-skill`;
  const listing = makeListing({
    provider: "Anthropic",
    repo,
    official: { basis: "site badge" },
  });

  const verdict = await resolvePublisher(
    listing,
    fakeLookup(new Map([[repo, foundOrg(FAKE_ORG, "sample-skill")]])),
  );

  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, FAKE_ORG);
  assert.equal(verdict.repository, repo);
  assert.equal(verdict.movedFrom, null);
  assert.match(verdict.reason, /disagrees/i);
  assert.match(verdict.reason, /site badge/);
});

test("look-alike names are refused", async (t) => {
  const cyrillicOwner = "\u0430nthropics";

  await t.test("Cyrillic letter in repo owner is refused", async () => {
    let calls = 0;
    const verdict = await resolvePublisher(
      makeListing({
        provider: "Anthropic",
        repo: `github.com/${cyrillicOwner}/sample-skill`,
      }),
      async () => {
        calls += 1;
        return foundOrg(
          cyrillicOwner,
          "sample-skill",
          ANTHROPIC.organizationId,
        );
      },
    );
    assert.equal(verdict.status, "unknown");
    assert.equal(calls, 0);
  });

  await t.test("Cyrillic letter in lookup owner is refused", async () => {
    const repo = `github.com/${FAKE_ORG}/sample-skill`;
    const verdict = await resolvePublisher(
      makeListing({ provider: "Anthropic", repo }),
      fakeLookup(
        new Map([
          [
            repo,
            foundOrg(cyrillicOwner, "sample-skill", ANTHROPIC.organizationId),
          ],
        ]),
      ),
    );
    assert.equal(verdict.status, "unofficial");
    assert.equal(verdict.organization, cyrillicOwner);
  });

  await t.test("added hyphen owner is refused", async () => {
    for (const owner of ["an-thropics", "anthropic-s"]) {
      const repo = `github.com/${owner}/sample-skill`;
      const verdict = await resolvePublisher(
        makeListing({ provider: "Anthropic", repo }),
        fakeLookup(
          new Map([
            [repo, foundOrg(owner, "sample-skill", ANTHROPIC.organizationId)],
          ]),
        ),
      );
      assert.equal(verdict.status, "unofficial", owner);
      assert.equal(verdict.organization, owner);
    }
  });

  await t.test("anthropics-official owner is refused", async () => {
    const owner = "anthropics-official";
    const repo = `github.com/${owner}/sample-skill`;
    const verdict = await resolvePublisher(
      makeListing({ provider: "Anthropic", repo }),
      fakeLookup(
        new Map([
          [repo, foundOrg(owner, "sample-skill", ANTHROPIC.organizationId)],
        ]),
      ),
    );
    assert.equal(verdict.status, "unofficial");
    assert.equal(verdict.organization, owner);
  });

  await t.test("trailing space or dot is refused", async () => {
    for (const owner of ["anthropics ", "anthropics."]) {
      let calls = 0;
      const fromRepo = await resolvePublisher(
        makeListing({
          provider: "Anthropic",
          repo: `github.com/${owner}/sample-skill`,
        }),
        async () => {
          calls += 1;
          return foundOrg(owner, "sample-skill", ANTHROPIC.organizationId);
        },
      );
      assert.equal(fromRepo.status, "unknown", JSON.stringify(owner));
      assert.equal(calls, 0);

      const repo = `github.com/${FAKE_ORG}/sample-skill`;
      const fromLookup = await resolvePublisher(
        makeListing({ provider: "Anthropic", repo }),
        fakeLookup(
          new Map([
            [repo, foundOrg(owner, "sample-skill", ANTHROPIC.organizationId)],
          ]),
        ),
      );
      assert.equal(fromLookup.status, "unofficial", JSON.stringify(owner));
      assert.equal(fromLookup.organization, owner);
    }
  });

  await t.test(
    "the name as a repo instead of the owner is refused",
    async () => {
      for (const repoName of [ANTHROPIC.organization, ANTHROPIC.id]) {
        const repo = `github.com/${FAKE_ORG}/${repoName}`;
        const verdict = await resolvePublisher(
          makeListing({ provider: "Anthropic", repo }),
          fakeLookup(
            new Map([[repo, foundOrg(FAKE_ORG, repoName, FAKE_ORG_ID)]]),
          ),
        );
        assert.equal(verdict.status, "unofficial", repo);
        assert.equal(verdict.organization, FAKE_ORG);
      }
    },
  );
});

test("a real organization in the path or in the listing address does not count", async () => {
  const repo = `github.com/${FAKE_ORG}/sample-skill`;
  const listing = makeListing({
    provider: "Anthropic",
    repo,
    path: `skills/${ANTHROPIC.organization}/sample-skill`,
    listingUrl: `https://skills.example/${ANTHROPIC.organization}/sample-skill`,
  });

  const verdict = await resolvePublisher(
    listing,
    fakeLookup(new Map([[repo, foundOrg(FAKE_ORG, "sample-skill")]])),
  );

  assert.equal(verdict.status, "unofficial");
  assert.equal(verdict.organization, FAKE_ORG);
  assert.equal(verdict.repository, repo);
  assert.equal(verdict.movedFrom, null);
});

test("no repo means unknown, not Anthropic", async () => {
  let calls = 0;
  const listing = makeListing({
    provider: "Anthropic",
    official: { basis: "site badge" },
  });

  const verdict = await resolvePublisher(listing, async () => {
    calls += 1;
    return foundOrg(
      ANTHROPIC.organization,
      "sample-skill",
      ANTHROPIC.organizationId,
    );
  });

  assert.equal(verdict.status, "unknown");
  assert.equal(calls, 0);
  assert.match(verdict.reason, /no repository/i);
});

test("merging does not lend trust", async () => {
  const realRepo = `github.com/${ANTHROPIC.organization}/skills`;
  const fakeRepo = `github.com/${FAKE_ORG}/skills`;
  const realListing = makeListing({
    source: "site-a",
    name: "shared-skill",
    listingUrl: "https://site-a.example/shared-skill",
    provider: "Anthropic",
    repo: realRepo,
    path: "skills/shared-skill",
    contentHash: SHARED_HASH,
    official: { basis: "provider list" },
  });
  const fakeListing = makeListing({
    source: "site-b",
    name: "shared-skill",
    listingUrl: "https://site-b.example/shared-skill",
    provider: "Anthropic",
    repo: fakeRepo,
    path: "skills/shared-skill",
    contentHash: SHARED_HASH,
    official: { basis: "site badge" },
  });

  const merged = mergeListings([realListing, fakeListing]);
  assert.equal(merged.length, 2);

  const lookUp = fakeLookup(
    new Map([
      [
        realRepo,
        foundOrg(ANTHROPIC.organization, "skills", ANTHROPIC.organizationId),
      ],
      [fakeRepo, foundOrg(FAKE_ORG, "skills", FAKE_ORG_ID)],
    ]),
  );

  const realGroup = merged.find((group) => group.origin?.repo === realRepo);
  const fakeGroup = merged.find((group) => group.origin?.repo === fakeRepo);
  assert.ok(realGroup);
  assert.ok(fakeGroup);
  assert.deepEqual(realGroup.foundOn, ["site-a"]);
  assert.deepEqual(fakeGroup.foundOn, ["site-b"]);

  const realVerdict = await resolvePublisher(realGroup.listings[0], lookUp);
  const fakeVerdict = await resolvePublisher(fakeGroup.listings[0], lookUp);
  assert.equal(realVerdict.status, "official");
  assert.equal(fakeVerdict.status, "unofficial");
  assert.equal(fakeVerdict.organization, FAKE_ORG);
});

test("trusting Anthropic does not cover the fake", async () => {
  const realRepo = `github.com/${ANTHROPIC.organization}/skills`;
  const fakeRepo = `github.com/${FAKE_ORG}/skills`;
  const lookUp = fakeLookup(
    new Map([
      [
        realRepo,
        foundOrg(ANTHROPIC.organization, "skills", ANTHROPIC.organizationId),
      ],
      [fakeRepo, foundOrg(FAKE_ORG, "skills", FAKE_ORG_ID)],
    ]),
  );

  const realVerdict = await resolvePublisher(
    makeListing({ provider: "Anthropic", repo: realRepo }),
    lookUp,
  );
  const fakeVerdict = await resolvePublisher(
    makeListing({ provider: "Anthropic", repo: fakeRepo }),
    lookUp,
  );

  assert.equal(realVerdict.status, "official");
  assert.equal(fakeVerdict.status, "unofficial");

  const anthropicEvidence = {
    valid: true,
    scope: "provider",
    scopeId: realVerdict.provider.id,
    setting: "never-ask",
    operations: ["search", "download", "load", "unload"],
  };

  const realDecision = decideApproval({
    operation: "load",
    scope: "provider",
    scopeId: realVerdict.provider.id,
    setting: "never-ask",
    itemId: `${realRepo}/shared-skill`,
    currentVersion: "1.0.0",
    isNewItem: true,
    scan: "passed",
    evidence: anthropicEvidence,
  });
  assert.equal(realDecision.outcome, "allowed");

  const fakeDecision = decideApproval({
    operation: "load",
    scope: "provider",
    scopeId: fakeVerdict.organization,
    setting: "never-ask",
    itemId: `${fakeRepo}/shared-skill`,
    currentVersion: "1.0.0",
    isNewItem: true,
    scan: "passed",
    evidence: anthropicEvidence,
  });
  assert.equal(fakeDecision.outcome, "approval-required");
  assert.equal(fakeDecision.requiresHumanApproval, true);
});

test("a moved or renamed repo is not trusted silently", async (t) => {
  await t.test(
    "repo moved out of Anthropic is unofficial and reports movedFrom",
    async () => {
      const oldRepo = `github.com/${ANTHROPIC.organization}/old-skill`;
      const newRepo = `github.com/${FAKE_ORG}/old-skill`;
      const verdict = await resolvePublisher(
        makeListing({ provider: "Anthropic", repo: oldRepo }),
        fakeLookup(new Map([[oldRepo, foundOrg(FAKE_ORG, "old-skill")]])),
      );

      assert.equal(verdict.status, "unofficial");
      assert.equal(verdict.organization, FAKE_ORG);
      assert.equal(verdict.repository, newRepo);
      assert.equal(verdict.movedFrom, oldRepo);
      assert.match(verdict.reason, /moved out/i);
    },
  );

  await t.test("repo renamed within Anthropic reports movedFrom", async () => {
    const oldRepo = `github.com/${ANTHROPIC.organization}/old-name`;
    const newRepo = `github.com/${ANTHROPIC.organization}/new-name`;
    const verdict = await resolvePublisher(
      makeListing({ provider: "Anthropic", repo: oldRepo }),
      fakeLookup(
        new Map([
          [
            oldRepo,
            foundOrg(
              ANTHROPIC.organization,
              "new-name",
              ANTHROPIC.organizationId,
            ),
          ],
        ]),
      ),
    );

    assert.equal(verdict.status, "official");
    assert.equal(verdict.repository, newRepo);
    assert.equal(verdict.movedFrom, oldRepo);
  });

  await t.test("repo moved into Anthropic reports movedFrom", async () => {
    const oldRepo = `github.com/${FAKE_ORG}/transferred-skill`;
    const newRepo = `github.com/${ANTHROPIC.organization}/transferred-skill`;
    const verdict = await resolvePublisher(
      makeListing({ provider: "Anthropic", repo: oldRepo }),
      fakeLookup(
        new Map([
          [
            oldRepo,
            foundOrg(
              ANTHROPIC.organization,
              "transferred-skill",
              ANTHROPIC.organizationId,
            ),
          ],
        ]),
      ),
    );

    assert.equal(verdict.status, "official");
    assert.equal(verdict.repository, newRepo);
    assert.equal(verdict.movedFrom, oldRepo);
  });
});
