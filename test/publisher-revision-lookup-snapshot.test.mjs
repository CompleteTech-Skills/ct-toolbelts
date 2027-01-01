import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIP_A = "c".repeat(40);
const TIP_B = "d".repeat(40);
const ORIGINAL_REPO = "github.com/anthropics/skills";
const MOVED_REPO = "github.com/anthropics/agent-skills";

function found(fullName) {
  return {
    status: "found",
    fullName,
    owner: "anthropics",
    ownerId: 76263028,
    ownerKind: "organization",
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("publisher and membership facts stay bound to each lookup revision", async () => {
  const lookups = [];
  const skill = {
    repo: ORIGINAL_REPO,
    commit: COMMIT_A,
    provider: "Anthropic",
    official: { basis: "reviewed listing" },
  };
  const evidence = {
    repository: ORIGINAL_REPO,
    commit: COMMIT_A,
    membership: { status: "member", branch: "main", tip: TIP_A },
  };
  const lookUp = (repo) => {
    assert.equal(repo, ORIGINAL_REPO);
    const pending = deferred();
    lookups.push(pending);
    return pending.promise;
  };

  const first = resolvePublisherCommitFacts(skill, lookUp, evidence);
  assert.equal(lookups.length, 1);

  // Refresh the same listing and nested evidence objects while lookup one waits.
  skill.commit = COMMIT_B;
  skill.provider = "Another provider";
  skill.official.basis = "refreshed marker";
  evidence.repository = ORIGINAL_REPO;
  evidence.commit = COMMIT_B;
  evidence.membership.branch = "release";
  evidence.membership.tip = TIP_B;

  const second = resolvePublisherCommitFacts(skill, lookUp, evidence);
  assert.equal(lookups.length, 2);

  const secondBaseline = {
    identity: {
      status: "unofficial",
      organization: "anthropics",
      repository: MOVED_REPO,
      movedFrom: ORIGINAL_REPO,
      reason:
        'Listing provider "Another provider" disagrees with repository owner "anthropics" (Anthropic).',
    },
    membership: {
      status: "unknown",
      repository: MOVED_REPO,
      commit: COMMIT_B,
      cause: "repository-mismatch",
      reason: `Repository moved from "${ORIGINAL_REPO}" to "${MOVED_REPO}", so default-branch evidence for "${ORIGINAL_REPO}" does not match the resolved repository.`,
    },
    movedFrom: ORIGINAL_REPO,
    repository: MOVED_REPO,
    commit: COMMIT_B,
    trustedItemFacts: {
      publisher: { status: "unofficial" },
      commitOnDefaultBranch: false,
    },
    grantsTrust: false,
  };
  lookups[1].resolve(found("anthropics/agent-skills"));
  const secondFacts = await second;
  assert.deepEqual(
    {
      identity: secondFacts.identity,
      membership: secondFacts.membership,
      movedFrom: secondFacts.movedFrom,
      repository: secondFacts.repository,
      commit: secondFacts.commit,
      trustedItemFacts: secondFacts.trustedItemFacts,
      grantsTrust: secondFacts.grantsTrust,
    },
    secondBaseline,
  );

  const firstBaseline = {
    identity: {
      status: "official",
      provider: {
        id: "anthropic",
        name: "Anthropic",
        organization: "anthropics",
        organizationId: 76263028,
      },
      repository: ORIGINAL_REPO,
      movedFrom: null,
    },
    membership: {
      status: "verified",
      repository: ORIGINAL_REPO,
      commit: COMMIT_A,
      branch: "main",
      tip: TIP_A,
    },
    movedFrom: null,
    repository: ORIGINAL_REPO,
    commit: COMMIT_A,
    trustedItemFacts: {
      publisher: { status: "official", providerId: "anthropic" },
      commitOnDefaultBranch: true,
    },
    grantsTrust: false,
  };
  lookups[0].resolve(found("anthropics/skills"));
  const firstFacts = await first;
  assert.deepEqual(
    {
      identity: firstFacts.identity,
      membership: firstFacts.membership,
      movedFrom: firstFacts.movedFrom,
      repository: firstFacts.repository,
      commit: firstFacts.commit,
      trustedItemFacts: firstFacts.trustedItemFacts,
      grantsTrust: firstFacts.grantsTrust,
    },
    firstBaseline,
  );
});

test("malformed evidence keeps failing closed before and after repository lookup", async () => {
  const invalidEvidenceValues = ["x", 5, [], {}];

  for (const evidence of invalidEvidenceValues) {
    const facts = await resolvePublisherCommitFacts(
      { repo: ORIGINAL_REPO, commit: COMMIT_A },
      async () => found("anthropics/skills"),
      evidence,
    );
    assert.equal(facts.membership.status, "unknown");
    assert.equal(facts.membership.cause, "invalid-evidence");
    assert.equal(facts.trustedItemFacts.commitOnDefaultBranch, false);
    assert.equal(facts.grantsTrust, false);
  }

  for (const membership of [undefined, null, [], "member", 5]) {
    const facts = await resolvePublisherCommitFacts(
      { repo: ORIGINAL_REPO, commit: COMMIT_A },
      async () => found("anthropics/skills"),
      { repository: ORIGINAL_REPO, commit: COMMIT_A, membership },
    );
    assert.equal(facts.membership.status, "unknown");
    assert.equal(facts.membership.cause, "invalid-evidence");
    assert.equal(facts.trustedItemFacts.commitOnDefaultBranch, false);
    assert.equal(facts.grantsTrust, false);
  }

  const badCommit = await resolvePublisherCommitFacts(
    { repo: ORIGINAL_REPO, commit: "bad" },
    async () => found("anthropics/skills"),
    "x",
  );
  assert.equal(badCommit.membership.cause, "invalid-commit");

  const unresolved = await resolvePublisherCommitFacts(
    { repo: ORIGINAL_REPO, commit: COMMIT_A },
    async () => ({ status: "unavailable" }),
    "x",
  );
  assert.equal(unresolved.membership.cause, "unresolved-repository");
});
