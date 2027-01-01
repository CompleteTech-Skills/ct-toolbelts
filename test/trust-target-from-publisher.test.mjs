import test from "node:test";
import assert from "node:assert/strict";
import { trustTargetFromPublisher } from "../packages/picker/src/trust-target-from-publisher.ts";
import { readTrustScopeSelection } from "../packages/picker/src/trust-scope-review.ts";

const COMMIT = "a".repeat(40);
const REPO = "github.com/anthropics/skills";

function facts(overrides = {}) {
  return {
    identity: {
      status: "official",
      provider: {
        id: "anthropic",
        name: "Anthropic",
        organization: "anthropics",
        organizationId: 76263028,
      },
      repository: REPO,
      movedFrom: null,
    },
    membership: {
      status: "verified",
      repository: REPO,
      commit: COMMIT,
      branch: "main",
      tip: "b".repeat(40),
    },
    movedFrom: null,
    repository: REPO,
    commit: COMMIT,
    trustedItemFacts: {
      publisher: { status: "official", providerId: "anthropic" },
      commitOnDefaultBranch: true,
    },
    reasons: [],
    grantsTrust: false,
    ...overrides,
  };
}

function listing(source, listingFacts = facts(), overrides = {}) {
  return {
    source,
    repo: REPO,
    path: "skills/review",
    commit: COMMIT,
    facts: listingFacts,
    ...overrides,
  };
}

function input(listings) {
  return {
    reviewId: "review-7",
    skillId: `${REPO}:skills/review/SKILL.md`,
    skillName: "Review helper",
    listings,
  };
}

test("builds verified provider from matching publisher and branch evidence, then reads the exact proposal", () => {
  const target = trustTargetFromPublisher(input([listing("skills.sh")]));
  assert.deepEqual(target.provider, {
    status: "verified",
    id: "anthropic",
    name: "Anthropic",
  });
  assert.equal(target.repo, REPO);
  assert.equal(target.path, "skills/review");
  assert.deepEqual(target.sources, ["skills.sh"]);
  assert.deepEqual(
    readTrustScopeSelection(
      { reviewId: ["review-7"], scope: ["provider"] },
      target,
    ),
    {
      status: "proposed",
      proposal: {
        reviewId: "review-7",
        scope: "provider",
        subjectId: "anthropic",
        subjectName: "Anthropic",
      },
    },
  );
});

test("normalizes repository and SHA casing across listings and publisher facts", () => {
  const uppercaseCommit = COMMIT.toUpperCase();
  const mixedCaseFacts = facts({
    identity: {
      ...facts().identity,
      repository: "github.com/Anthropics/Skills",
    },
    membership: {
      ...facts().membership,
      repository: "github.com/ANTHROPICS/skills",
      commit: uppercaseCommit,
    },
    repository: "github.com/Anthropics/Skills",
    commit: uppercaseCommit,
  });
  const target = trustTargetFromPublisher(
    input([
      listing("skills.sh", mixedCaseFacts),
      listing("skillsmp", facts(), {
        repo: "github.com/ANTHROPICS/skills",
        commit: uppercaseCommit,
      }),
    ]),
  );

  assert.deepEqual(target.provider, {
    status: "verified",
    id: "anthropic",
    name: "Anthropic",
  });
  assert.equal(target.repo, REPO);
});

test("unknown membership does not invent or expose a verified provider", () => {
  const unknownFacts = facts({
    membership: {
      status: "unknown",
      repository: REPO,
      commit: COMMIT,
      cause: "offline",
      reason: "unavailable",
    },
    trustedItemFacts: {
      publisher: { status: "official", providerId: "anthropic" },
      commitOnDefaultBranch: false,
    },
  });
  const target = trustTargetFromPublisher(
    input([listing("skills.sh", unknownFacts)]),
  );
  assert.deepEqual(target.provider, { status: "unknown" });
  assert.deepEqual(target.sources, []);
  assert.equal(
    readTrustScopeSelection(
      { reviewId: ["review-7"], scope: ["provider"] },
      target,
    ).status,
    "invalid",
  );
  assert.equal(
    readTrustScopeSelection(
      {
        reviewId: ["review-7"],
        scope: ["source"],
        source: ["skills.sh"],
      },
      target,
    ).status,
    "invalid",
  );
});

test("changed ownership and moved repository evidence keep provider unavailable", () => {
  const changed = facts({
    movedFrom: "github.com/old-owner/skills",
    repository: "github.com/new-owner/skills",
    identity: {
      status: "unofficial",
      organization: "new-owner",
      repository: "github.com/new-owner/skills",
      movedFrom: "github.com/old-owner/skills",
      reason: "owner changed",
    },
  });
  const target = trustTargetFromPublisher(
    input([
      listing("skills.sh", changed, { repo: "github.com/new-owner/skills" }),
    ]),
  );
  assert.deepEqual(target.provider, { status: "unknown" });
  assert.equal(target.repo, "github.com/new-owner/skills");
});

test("retains both source identities for two listings of the same exact skill", () => {
  const target = trustTargetFromPublisher(
    input([listing("skills.sh"), listing("skillsmp")]),
  );
  assert.deepEqual(target.sources, ["skills.sh", "skillsmp"]);
  const selected = readTrustScopeSelection(
    {
      reviewId: ["review-7"],
      scope: ["source"],
      source: ["skillsmp"],
    },
    target,
  );
  assert.equal(selected.status, "proposed");
  assert.equal(selected.proposal.subjectId, "skillsmp");
});

test("rejects listings that mix a skill's repository, path, revision, or source identity", () => {
  assert.throws(
    () =>
      trustTargetFromPublisher(
        input([
          listing("skills.sh"),
          listing("skillsmp", facts(), { path: "skills/other" }),
        ]),
      ),
    /same repository, path, and revision/,
  );
  assert.throws(
    () =>
      trustTargetFromPublisher(
        input([listing("skills.sh"), listing("skills.sh")]),
      ),
    /sources must be distinct/,
  );
  assert.throws(
    () =>
      trustTargetFromPublisher(
        input([
          listing("skills.sh"),
          listing("skillsmp", facts(), { commit: "c".repeat(40) }),
        ]),
      ),
    /same repository, path, and revision/,
  );
});

test("rejects duplicate source names even when the earlier listing is unverified", () => {
  const unknownMembership = facts({
    membership: {
      status: "unknown",
      repository: REPO,
      commit: COMMIT,
      cause: "offline",
      reason: "unavailable",
    },
  });

  assert.throws(
    () =>
      trustTargetFromPublisher(
        input([listing("skills.sh", unknownMembership), listing("skills.sh")]),
      ),
    /sources must be distinct/,
  );
});

test("rejects non-ASCII repository and commit identities before comparing listings", () => {
  assert.throws(
    () =>
      trustTargetFromPublisher(
        input([
          listing("skills.sh", facts(), {
            repo: "github.com/ünï/skills",
          }),
          listing("skillsmp", facts(), {
            repo: "github.com/ałpha/other",
          }),
        ]),
      ),
    /same repository, path, and revision/,
  );

  assert.throws(
    () =>
      trustTargetFromPublisher(
        input([
          listing("skills.sh", facts(), {
            commit: `${"a".repeat(39)}é`,
          }),
          listing("skillsmp", facts(), {
            commit: `${"a".repeat(39)}ø`,
          }),
        ]),
      ),
    /same repository, path, and revision/,
  );
});
