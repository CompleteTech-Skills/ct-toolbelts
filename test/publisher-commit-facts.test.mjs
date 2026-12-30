import test from "node:test";
import assert from "node:assert/strict";
import { KNOWN_PROVIDERS } from "../packages/core/src/publisher-identity.ts";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIP = "c".repeat(40);
const COMMIT_SHA256 = "d".repeat(64);

function found(overrides = {}) {
  return {
    status: "found",
    fullName: "anthropics/skills",
    owner: "anthropics",
    ownerId: 76263028,
    ownerKind: "organization",
    ...overrides,
  };
}

function memberEvidence(overrides = {}) {
  return {
    repository: "anthropics/skills",
    commit: COMMIT_A,
    membership: {
      status: "member",
      branch: "main",
      tip: TIP,
    },
    ...overrides,
  };
}

function trustInput(facts, overrides = {}) {
  return {
    itemId: "skill-1",
    version: "1.0.0",
    operation: "load",
    isNewItem: false,
    scan: "clean",
    source: null,
    ...facts.trustedItemFacts,
    ...overrides,
  };
}

test("official publisher with matching verified evidence keeps verdicts separate and never grants trust", async () => {
  const facts = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A.toUpperCase(),
      provider: "Anthropic",
    },
    async () => found(),
    memberEvidence({ repository: "github.com/ANTHROPICS/SKILLS" }),
  );

  assert.equal(facts.identity.status, "official");
  assert.equal(facts.identity.provider.id, "anthropic");
  assert.equal(facts.repository, "github.com/anthropics/skills");
  assert.equal(facts.movedFrom, null);
  assert.equal(facts.commit, COMMIT_A);
  assert.deepEqual(facts.membership, {
    status: "verified",
    repository: "github.com/anthropics/skills",
    commit: COMMIT_A,
    branch: "main",
    tip: TIP,
  });
  assert.deepEqual(facts.trustedItemFacts, {
    publisher: { status: "official", providerId: "anthropic" },
    commitOnDefaultBranch: true,
  });
  assert.deepEqual(facts.reasons, []);
  assert.equal(facts.grantsTrust, false);
  assert.ok(Object.isFrozen(facts.reasons));
  assert.ok(Object.isFrozen(facts.trustedItemFacts));
  assert.ok(Object.isFrozen(facts.trustedItemFacts.publisher));

  // No approval grants -> decideByTrust must not grant trust on its own.
  assert.equal(decideByTrust(trustInput(facts), []), null);
});

test("supports full 64-character SHA-256 commits", async () => {
  const tip256 = "e".repeat(64);
  const facts = await resolvePublisherCommitFacts(
    { repo: "github.com/anthropics/skills", commit: COMMIT_SHA256 },
    async () => found(),
    memberEvidence({
      commit: COMMIT_SHA256.toUpperCase(),
      membership: { status: "member", branch: "main", tip: tip256 },
    }),
  );

  assert.equal(facts.membership.status, "verified");
  assert.equal(facts.commit, COMMIT_SHA256);
  assert.equal(facts.trustedItemFacts.commitOnDefaultBranch, true);
  assert.equal(facts.grantsTrust, false);
});

test("same-organization rename preserves movedFrom and requires evidence for the resolved repo", async () => {
  const lookUp = async () =>
    found({
      fullName: "anthropics/agent-skills",
      owner: "anthropics",
      ownerId: 76263028,
      ownerKind: "organization",
    });

  // Evidence for the old name must not verify membership on the resolved name.
  const staleEvidence = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A,
      provider: "Anthropic",
    },
    lookUp,
    memberEvidence({ repository: "anthropics/skills" }),
  );
  assert.equal(staleEvidence.identity.status, "official");
  assert.equal(staleEvidence.movedFrom, "github.com/anthropics/skills");
  assert.equal(staleEvidence.repository, "github.com/anthropics/agent-skills");
  assert.equal(staleEvidence.membership.status, "unknown");
  assert.equal(staleEvidence.membership.cause, "repository-mismatch");
  assert.equal(staleEvidence.trustedItemFacts.commitOnDefaultBranch, false);
  assert.deepEqual(staleEvidence.trustedItemFacts.publisher, {
    status: "official",
    providerId: "anthropic",
  });
  assert.ok(
    staleEvidence.reasons.some(
      (r) =>
        r.includes("github.com/anthropics/skills") &&
        r.includes("github.com/anthropics/agent-skills"),
    ),
  );
  assert.equal(staleEvidence.grantsTrust, false);

  // Evidence for the resolved name and current commit verifies membership.
  const matched = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A,
      provider: "Anthropic",
    },
    lookUp,
    memberEvidence({ repository: "anthropics/agent-skills" }),
  );
  assert.equal(matched.identity.status, "official");
  assert.equal(matched.movedFrom, "github.com/anthropics/skills");
  assert.equal(matched.repository, "github.com/anthropics/agent-skills");
  assert.equal(matched.membership.status, "verified");
  assert.equal(matched.trustedItemFacts.commitOnDefaultBranch, true);
  assert.ok(matched.reasons.some((r) => /moved from/i.test(r)));
  assert.equal(matched.grantsTrust, false);
});

test("ownership transfer out of known org is unofficial and preserves movedFrom", async () => {
  const lookUp = async () =>
    found({
      fullName: "new-owner/skills",
      owner: "new-owner",
      ownerId: 424242,
      ownerKind: "organization",
    });

  // Even with verified evidence on the new repository, identity remains unofficial.
  const verifiedOnNew = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A,
      provider: "Anthropic",
    },
    lookUp,
    memberEvidence({ repository: "new-owner/skills" }),
  );
  assert.equal(verifiedOnNew.identity.status, "unofficial");
  assert.equal(verifiedOnNew.movedFrom, "github.com/anthropics/skills");
  assert.equal(verifiedOnNew.repository, "github.com/new-owner/skills");
  assert.equal(verifiedOnNew.membership.status, "verified");
  assert.deepEqual(verifiedOnNew.trustedItemFacts, {
    publisher: { status: "unofficial" },
    commitOnDefaultBranch: true,
  });
  assert.ok(verifiedOnNew.reasons.some((r) => /moved out/i.test(r)));
  assert.equal(verifiedOnNew.grantsTrust, false);

  // A provider grant for Anthropic must not allow this transferred repo.
  const providerGrant = {
    scope: "provider",
    scopeId: "anthropic",
    setting: "always-allow",
    grantedAt: "2026-01-01T00:00:00.000Z",
    grantedVersion: "1.0.0",
  };
  assert.equal(decideByTrust(trustInput(verifiedOnNew), [providerGrant]), null);

  // Stale evidence for the old repository must not verify membership.
  const stale = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A,
      provider: "Anthropic",
    },
    lookUp,
    memberEvidence({ repository: "anthropics/skills" }),
  );
  assert.equal(stale.identity.status, "unofficial");
  assert.equal(stale.membership.status, "unknown");
  assert.equal(stale.membership.cause, "repository-mismatch");
  assert.equal(stale.trustedItemFacts.commitOnDefaultBranch, false);
});

test("inconsistent listing attribution yields unofficial identity while keeping membership separate", async () => {
  const claimedAnthropic = await resolvePublisherCommitFacts(
    {
      repo: "github.com/someone-else/anthropic-skills",
      commit: COMMIT_A,
      provider: "Anthropic",
      official: { basis: "site badge" },
    },
    async () =>
      found({
        fullName: "someone-else/anthropic-skills",
        owner: "someone-else",
        ownerId: 123456,
        ownerKind: "organization",
      }),
    memberEvidence({ repository: "someone-else/anthropic-skills" }),
  );
  assert.equal(claimedAnthropic.identity.status, "unofficial");
  assert.equal(claimedAnthropic.membership.status, "verified");
  assert.deepEqual(claimedAnthropic.trustedItemFacts, {
    publisher: { status: "unofficial" },
    commitOnDefaultBranch: true,
  });
  assert.ok(claimedAnthropic.reasons.some((r) => /disagrees/i.test(r)));
  assert.equal(claimedAnthropic.grantsTrust, false);

  const wrongProviderOnKnownOrg = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A,
      provider: "OpenAI",
    },
    async () => found(),
    memberEvidence(),
  );
  assert.equal(wrongProviderOnKnownOrg.identity.status, "unofficial");
  assert.equal(wrongProviderOnKnownOrg.membership.status, "verified");
  assert.deepEqual(wrongProviderOnKnownOrg.trustedItemFacts.publisher, {
    status: "unofficial",
  });
  assert.ok(
    wrongProviderOnKnownOrg.reasons.some(
      (r) => /OpenAI/.test(r) && /disagrees/i.test(r),
    ),
  );
});

test("different revision or non-member commit keeps identity official and commitOnDefaultBranch false", async () => {
  const mismatch = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A,
      provider: "Anthropic",
    },
    async () => found(),
    memberEvidence({ commit: COMMIT_B }),
  );
  assert.equal(mismatch.identity.status, "official");
  assert.equal(mismatch.membership.status, "unknown");
  assert.equal(mismatch.membership.cause, "commit-mismatch");
  assert.deepEqual(mismatch.trustedItemFacts, {
    publisher: { status: "official", providerId: "anthropic" },
    commitOnDefaultBranch: false,
  });
  assert.ok(
    mismatch.reasons.some((r) => r.includes(COMMIT_A) && r.includes(COMMIT_B)),
  );

  const notMember = await resolvePublisherCommitFacts(
    {
      repo: "github.com/anthropics/skills",
      commit: COMMIT_A,
      provider: "Anthropic",
    },
    async () => found(),
    memberEvidence({
      membership: { status: "not-member", branch: "main", tip: TIP },
    }),
  );
  assert.equal(notMember.identity.status, "official");
  assert.equal(notMember.membership.status, "not-member");
  assert.equal(notMember.trustedItemFacts.commitOnDefaultBranch, false);
  assert.ok(
    notMember.reasons.some((r) => /not on the default branch/i.test(r)),
  );
  assert.equal(notMember.grantsTrust, false);
});

test("unavailable evidence and failed lookups explain uncertainty", async () => {
  for (const missing of [null, undefined]) {
    const facts = await resolvePublisherCommitFacts(
      { repo: "github.com/anthropics/skills", commit: COMMIT_A },
      async () => found(),
      missing,
    );
    assert.equal(facts.identity.status, "official");
    assert.equal(facts.membership.status, "unknown");
    assert.equal(facts.membership.cause, "missing-evidence");
    assert.equal(facts.trustedItemFacts.commitOnDefaultBranch, false);
    assert.ok(facts.reasons.some((r) => /unavailable/i.test(r)));
  }

  const rateLimited = await resolvePublisherCommitFacts(
    { repo: "github.com/anthropics/skills", commit: COMMIT_A },
    async () => found(),
    memberEvidence({
      membership: {
        status: "unknown",
        reason: "rate-limited",
        retryAt: 1700000000000,
      },
    }),
  );
  assert.equal(rateLimited.membership.status, "unknown");
  assert.equal(rateLimited.membership.cause, "rate-limited");
  assert.equal(rateLimited.membership.retryAt, 1700000000000);
  assert.equal(rateLimited.trustedItemFacts.commitOnDefaultBranch, false);
  assert.ok(rateLimited.reasons.some((r) => /rate-limited/i.test(r)));

  const lookupUnavailable = await resolvePublisherCommitFacts(
    { repo: "github.com/anthropics/skills", commit: COMMIT_A },
    async () => ({ status: "unavailable" }),
    memberEvidence(),
  );
  assert.equal(lookupUnavailable.identity.status, "unknown");
  assert.equal(lookupUnavailable.repository, null);
  assert.equal(lookupUnavailable.movedFrom, null);
  assert.equal(lookupUnavailable.membership.status, "unknown");
  assert.equal(lookupUnavailable.membership.cause, "unresolved-repository");
  assert.deepEqual(lookupUnavailable.trustedItemFacts, {
    publisher: { status: "unknown" },
    commitOnDefaultBranch: false,
  });
  assert.ok(lookupUnavailable.reasons.length >= 2);
});

test("invalid commits, malformed evidence, and look-alike owners fail closed", async () => {
  const badCommit = await resolvePublisherCommitFacts(
    { repo: "github.com/anthropics/skills", commit: "not-a-sha" },
    async () => found(),
    memberEvidence(),
  );
  assert.equal(badCommit.commit, null);
  assert.equal(badCommit.membership.status, "unknown");
  assert.equal(badCommit.membership.cause, "invalid-commit");
  assert.equal(badCommit.trustedItemFacts.commitOnDefaultBranch, false);

  const badEvidence = await resolvePublisherCommitFacts(
    { repo: "github.com/anthropics/skills", commit: COMMIT_A },
    async () => found(),
    memberEvidence({
      membership: { status: "member", branch: "", tip: "bad" },
    }),
  );
  assert.equal(badEvidence.membership.status, "unknown");
  assert.equal(badEvidence.membership.cause, "invalid-evidence");
  assert.equal(badEvidence.trustedItemFacts.commitOnDefaultBranch, false);

  const cyrillicOwner = "\u0430nthropics";
  const lookAlike = await resolvePublisherCommitFacts(
    {
      repo: "github.com/other/skills",
      commit: COMMIT_A,
      provider: "Anthropic",
    },
    async () =>
      found({
        fullName: `${cyrillicOwner}/skills`,
        owner: cyrillicOwner,
        ownerId: 76263028,
        ownerKind: "organization",
      }),
    memberEvidence({ repository: "anthropics/skills" }),
  );
  assert.equal(lookAlike.identity.status, "unofficial");
  assert.equal(lookAlike.membership.status, "unknown");
  assert.equal(lookAlike.membership.cause, "repository-mismatch");
  assert.equal(lookAlike.trustedItemFacts.commitOnDefaultBranch, false);
});

test("reuses KNOWN_PROVIDERS without editing it", () => {
  assert.ok(Object.isFrozen(KNOWN_PROVIDERS));
  assert.ok(KNOWN_PROVIDERS.some((p) => p.id === "anthropic"));
});
