import test from "node:test";
import assert from "node:assert/strict";
import {
  KNOWN_PROVIDERS,
  resolvePublisher,
} from "../packages/core/src/publisher-identity.ts";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";

const COMMIT = "a".repeat(40);
const TIP = "b".repeat(40);
const INVALID_COMMIT = "not-a-full-sha";

const INITIAL_PROVIDERS = structuredClone(KNOWN_PROVIDERS);
const REVERSED_PROVIDERS = Object.freeze([...KNOWN_PROVIDERS].reverse());

function repoFor(owner, name = "skills") {
  return `github.com/${owner}/${name}`;
}

function ownerFound(
  owner,
  ownerId,
  name = "skills",
  ownerKind = "organization",
) {
  return Object.freeze({
    status: "found",
    fullName: `${owner}/${name}`,
    owner,
    ownerId,
    ownerKind,
  });
}

function memberEvidence(repository, commit = COMMIT) {
  return Object.freeze({
    repository,
    commit,
    membership: Object.freeze({
      status: "member",
      branch: "main",
      tip: TIP,
    }),
  });
}

function unknownEvidence(repository, reason = "offline", commit = COMMIT) {
  return Object.freeze({
    repository,
    commit,
    membership: Object.freeze({
      status: "unknown",
      reason,
    }),
  });
}

function makeLookup(expectedRepo, response) {
  return async (repo) => {
    assert.equal(repo, expectedRepo);
    return response;
  };
}

function assertProvidersUnchanged() {
  assert.equal(Object.isFrozen(KNOWN_PROVIDERS), true);
  for (const row of KNOWN_PROVIDERS) {
    assert.equal(Object.isFrozen(row), true);
  }
  assert.deepEqual(KNOWN_PROVIDERS, INITIAL_PROVIDERS);
}

async function evaluatePair(listing, lookUp, evidence, providers) {
  const identity = await resolvePublisher(listing, lookUp, providers);
  const facts = await resolvePublisherCommitFacts(
    listing,
    lookUp,
    evidence,
    providers,
  );
  assert.deepEqual(facts.identity, identity);
  assert.equal(facts.grantsTrust, false);
  return { identity, facts };
}

function buildScenarios(provider, index) {
  const other = KNOWN_PROVIDERS[(index + 1) % KNOWN_PROVIDERS.length];
  const baseRepo = repoFor(provider.organization);
  const renamedName = "skills-renamed";
  const renamedRepo = repoFor(provider.organization, renamedName);
  const otherRepo = repoFor(other.organization);
  const userLogin = `user-${provider.id}`;
  const userRepo = repoFor(userLogin);
  const userId = 900_000 + index;

  return {
    other,
    baseRepo,
    renamedRepo,
    otherRepo,
    userLogin,
    userRepo,
    listing: Object.freeze({
      repo: baseRepo,
      commit: COMMIT,
      provider: provider.name,
      official: Object.freeze({ basis: `directory-badge-${provider.id}` }),
    }),
    cases: [
      {
        name: "agreement",
        ownerResult: ownerFound(provider.organization, provider.organizationId),
        freshRepo: baseRepo,
        expected: {
          status: "official",
          organization: provider.organization,
          providerId: provider.id,
          repository: baseRepo,
          movedFrom: null,
        },
      },
      {
        name: "different reviewed organization",
        ownerResult: ownerFound(other.organization, other.organizationId),
        freshRepo: otherRepo,
        expected: {
          status: "unofficial",
          organization: other.organization,
          repository: otherRepo,
          movedFrom: baseRepo,
        },
      },
      {
        name: "ordinary user account",
        ownerResult: ownerFound(userLogin, userId, "skills", "user"),
        freshRepo: userRepo,
        expected: {
          status: "unofficial",
          organization: null,
          repository: userRepo,
          movedFrom: baseRepo,
        },
      },
      {
        name: "unavailable ownership",
        ownerResult: Object.freeze({ status: "unavailable" }),
        freshRepo: baseRepo,
        expected: {
          status: "unknown",
        },
      },
      {
        name: "renamed repository with same organization",
        ownerResult: ownerFound(
          provider.organization,
          provider.organizationId,
          renamedName,
        ),
        freshRepo: renamedRepo,
        expected: {
          status: "official",
          organization: provider.organization,
          providerId: provider.id,
          repository: renamedRepo,
          movedFrom: baseRepo,
        },
      },
    ],
  };
}

function assertVerdict(identity, expected, provider, other, userLogin) {
  assert.equal(identity.status, expected.status);
  if (expected.status === "official") {
    assert.deepEqual(identity.provider, {
      id: provider.id,
      name: provider.name,
      organization: provider.organization,
      organizationId: provider.organizationId,
    });
    assert.equal(identity.repository, expected.repository);
    assert.equal(identity.movedFrom, expected.movedFrom);
  } else if (expected.status === "unofficial") {
    assert.equal(identity.organization, expected.organization);
    assert.equal(identity.repository, expected.repository);
    assert.equal(identity.movedFrom, expected.movedFrom);
    assert.match(identity.reason, new RegExp(provider.name));
    assert.match(identity.reason, /disagrees/i);
    if (expected.organization === null) {
      assert.match(identity.reason, new RegExp(userLogin));
    } else {
      assert.match(identity.reason, new RegExp(other.organization));
    }
  } else {
    assert.match(identity.reason, /unavailable/i);
  }
}

test("matrix covers every reviewed provider across all ownership cases and unresolved commits", async (t) => {
  assert.ok(KNOWN_PROVIDERS.length >= 2);

  for (let index = 0; index < KNOWN_PROVIDERS.length; index += 1) {
    const provider = KNOWN_PROVIDERS[index];
    const scenario = buildScenarios(provider, index);

    await t.test(`provider ${provider.id}`, async () => {
      for (const item of scenario.cases) {
        const lookUp = makeLookup(scenario.baseRepo, item.ownerResult);

        // Verified branch evidence on the resolved repository.
        const verified = await evaluatePair(
          scenario.listing,
          lookUp,
          memberEvidence(item.freshRepo),
          KNOWN_PROVIDERS,
        );
        assertVerdict(
          verified.identity,
          item.expected,
          provider,
          scenario.other,
          scenario.userLogin,
        );

        if (item.expected.status === "unknown") {
          assert.equal(verified.facts.repository, null);
          assert.equal(verified.facts.movedFrom, null);
          assert.equal(verified.facts.membership.status, "unknown");
          assert.equal(
            verified.facts.membership.cause,
            "unresolved-repository",
          );
          assert.deepEqual(verified.facts.trustedItemFacts, {
            publisher: { status: "unknown" },
            commitOnDefaultBranch: false,
          });
        } else {
          assert.equal(verified.facts.repository, item.expected.repository);
          assert.equal(verified.facts.movedFrom, item.expected.movedFrom);
          assert.equal(verified.facts.membership.status, "verified");
          assert.equal(
            verified.facts.trustedItemFacts.commitOnDefaultBranch,
            true,
          );
          assert.deepEqual(
            verified.facts.trustedItemFacts.publisher,
            item.expected.status === "official"
              ? { status: "official", providerId: provider.id }
              : { status: "unofficial" },
          );
          if (item.expected.movedFrom !== null) {
            assert.ok(
              verified.facts.reasons.some((reason) =>
                reason.includes(item.expected.movedFrom),
              ),
              `expected movement reason for ${provider.id} (${item.name})`,
            );
          }
        }

        // Unresolved commit: missing evidence.
        const missing = await evaluatePair(
          scenario.listing,
          lookUp,
          null,
          KNOWN_PROVIDERS,
        );
        assert.equal(missing.facts.membership.status, "unknown");
        assert.equal(
          missing.facts.membership.cause,
          item.expected.status === "unknown"
            ? "unresolved-repository"
            : "missing-evidence",
        );
        assert.equal(
          missing.facts.trustedItemFacts.commitOnDefaultBranch,
          false,
        );

        // Unresolved commit: offline membership lookup.
        const offline = await evaluatePair(
          scenario.listing,
          lookUp,
          unknownEvidence(item.freshRepo, "offline"),
          KNOWN_PROVIDERS,
        );
        assert.equal(offline.facts.membership.status, "unknown");
        assert.equal(
          offline.facts.membership.cause,
          item.expected.status === "unknown"
            ? "unresolved-repository"
            : "offline",
        );
        assert.equal(
          offline.facts.trustedItemFacts.commitOnDefaultBranch,
          false,
        );

        // Unresolved commit: malformed commit SHA.
        const badCommit = await evaluatePair(
          { ...scenario.listing, commit: INVALID_COMMIT },
          lookUp,
          memberEvidence(item.freshRepo, INVALID_COMMIT),
          KNOWN_PROVIDERS,
        );
        assert.equal(badCommit.facts.commit, null);
        assert.equal(badCommit.facts.membership.status, "unknown");
        assert.equal(badCommit.facts.membership.cause, "invalid-commit");
        assert.equal(
          badCommit.facts.trustedItemFacts.commitOnDefaultBranch,
          false,
        );

        // Moved or renamed repository with stale evidence for the old location.
        if (item.expected.status !== "unknown" && item.expected.movedFrom) {
          const stale = await evaluatePair(
            scenario.listing,
            lookUp,
            memberEvidence(item.expected.movedFrom),
            KNOWN_PROVIDERS,
          );
          assert.equal(stale.facts.membership.status, "unknown");
          assert.equal(stale.facts.membership.cause, "repository-mismatch");
          assert.equal(
            stale.facts.trustedItemFacts.commitOnDefaultBranch,
            false,
          );
          assert.equal(stale.facts.movedFrom, item.expected.movedFrom);
        }

        // Reordering the reviewed provider list produces the same outcome.
        const reordered = await evaluatePair(
          scenario.listing,
          lookUp,
          memberEvidence(item.freshRepo),
          REVERSED_PROVIDERS,
        );
        assert.deepEqual(reordered, verified);
      }
    });
  }

  assertProvidersUnchanged();
});

test("isolates two folders of one repository across every reviewed provider and input order", async (t) => {
  for (let index = 0; index < KNOWN_PROVIDERS.length; index += 1) {
    const provider = KNOWN_PROVIDERS[index];
    const other = KNOWN_PROVIDERS[(index + 1) % KNOWN_PROVIDERS.length];
    const baseRepo = repoFor(provider.organization);
    const renamedRepo = repoFor(provider.organization, "skills-renamed");

    const alphaBadge = `alpha-${provider.id}-badge`;
    const betaBadge = `beta-${other.id}-badge`;

    const alpha = Object.freeze({
      folderId: "skills/alpha",
      listing: Object.freeze({
        repo: baseRepo,
        commit: COMMIT,
        provider: provider.name,
        official: Object.freeze({ basis: alphaBadge }),
      }),
      evidence: memberEvidence(baseRepo),
    });

    const beta = Object.freeze({
      folderId: "skills/beta",
      listing: Object.freeze({
        repo: baseRepo,
        commit: COMMIT,
        provider: other.name,
        official: Object.freeze({ basis: betaBadge }),
      }),
      evidence: null,
    });

    async function runOrder(folders, ownerResult, providers) {
      const lookUp = makeLookup(baseRepo, ownerResult);
      const out = new Map();
      for (const folder of folders) {
        out.set(
          folder.folderId,
          await evaluatePair(
            folder.listing,
            lookUp,
            folder.evidence,
            providers,
          ),
        );
      }
      return out;
    }

    await t.test(`two folders for ${provider.id}`, async () => {
      const ownerResult = ownerFound(
        provider.organization,
        provider.organizationId,
      );
      const forward = await runOrder(
        [alpha, beta],
        ownerResult,
        KNOWN_PROVIDERS,
      );
      const reverse = await runOrder(
        [beta, alpha],
        ownerResult,
        REVERSED_PROVIDERS,
      );

      assert.deepEqual(
        forward.get("skills/alpha"),
        reverse.get("skills/alpha"),
      );
      assert.deepEqual(forward.get("skills/beta"), reverse.get("skills/beta"));

      const alphaResult = forward.get("skills/alpha");
      assert.equal(alphaResult.identity.status, "official");
      assert.equal(alphaResult.identity.provider.id, provider.id);
      assert.equal(alphaResult.identity.repository, baseRepo);
      assert.equal(alphaResult.identity.movedFrom, null);
      assert.equal(alphaResult.facts.membership.status, "verified");
      assert.deepEqual(alphaResult.facts.trustedItemFacts, {
        publisher: { status: "official", providerId: provider.id },
        commitOnDefaultBranch: true,
      });

      const betaResult = forward.get("skills/beta");
      assert.equal(betaResult.identity.status, "unofficial");
      assert.equal(betaResult.identity.organization, provider.organization);
      assert.equal(betaResult.identity.repository, baseRepo);
      assert.equal(betaResult.identity.movedFrom, null);
      assert.match(betaResult.identity.reason, new RegExp(other.name));
      assert.match(betaResult.identity.reason, /disagrees/i);
      assert.doesNotMatch(betaResult.identity.reason, new RegExp(alphaBadge));
      assert.equal(betaResult.facts.membership.status, "unknown");
      assert.equal(betaResult.facts.membership.cause, "missing-evidence");
      assert.deepEqual(betaResult.facts.trustedItemFacts, {
        publisher: { status: "unofficial" },
        commitOnDefaultBranch: false,
      });

      // Same-organization rename keeps alpha official and beta unofficial with movement recorded.
      const renamedOwner = ownerFound(
        provider.organization,
        provider.organizationId,
        "skills-renamed",
      );
      const renamed = await runOrder(
        [
          { ...alpha, evidence: memberEvidence(renamedRepo) },
          { ...beta, evidence: memberEvidence(baseRepo) },
        ],
        renamedOwner,
        KNOWN_PROVIDERS,
      );
      assert.equal(renamed.get("skills/alpha").identity.status, "official");
      assert.equal(
        renamed.get("skills/alpha").identity.repository,
        renamedRepo,
      );
      assert.equal(renamed.get("skills/alpha").identity.movedFrom, baseRepo);
      assert.equal(
        renamed.get("skills/alpha").facts.membership.status,
        "verified",
      );

      assert.equal(renamed.get("skills/beta").identity.status, "unofficial");
      assert.equal(
        renamed.get("skills/beta").identity.organization,
        provider.organization,
      );
      assert.equal(renamed.get("skills/beta").identity.movedFrom, baseRepo);
      assert.equal(
        renamed.get("skills/beta").facts.membership.status,
        "unknown",
      );
      assert.equal(
        renamed.get("skills/beta").facts.membership.cause,
        "repository-mismatch",
      );
      assert.equal(
        renamed.get("skills/beta").facts.trustedItemFacts.commitOnDefaultBranch,
        false,
      );

      // Unavailable ownership leaves both folders unknown and unresolved.
      const unavailable = await runOrder(
        [alpha, beta],
        Object.freeze({ status: "unavailable" }),
        KNOWN_PROVIDERS,
      );
      for (const folderId of ["skills/alpha", "skills/beta"]) {
        const entry = unavailable.get(folderId);
        assert.equal(entry.identity.status, "unknown");
        assert.equal(entry.facts.repository, null);
        assert.equal(entry.facts.movedFrom, null);
        assert.equal(entry.facts.membership.status, "unknown");
        assert.equal(entry.facts.membership.cause, "unresolved-repository");
        assert.deepEqual(entry.facts.trustedItemFacts, {
          publisher: { status: "unknown" },
          commitOnDefaultBranch: false,
        });
      }
    });
  }

  assertProvidersUnchanged();
});
