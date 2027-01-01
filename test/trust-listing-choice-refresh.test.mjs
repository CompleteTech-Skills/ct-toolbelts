import test from "node:test";
import assert from "node:assert/strict";
import { decideByTrust } from "../packages/core/src/trust-levels.ts";
import { refreshTrustListingChoice } from "../packages/picker/src/trust-listing-choice-refresh.ts";
import { trustTargetFromPublisher } from "../packages/picker/src/trust-target-from-publisher.ts";
import { trustScopeReviewView } from "../packages/picker/src/trust-scope-review.ts";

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

function target(listings) {
  return trustTargetFromPublisher(input(listings));
}

test("refresh drops a departed source proposal and names the source that left", () => {
  const previous = target([listing("skills.sh"), listing("skillsmp")]);
  const result = refreshTrustListingChoice(
    previous,
    input([listing("skills.sh")]),
    {
      reviewId: ["review-7"],
      scope: ["source"],
      source: ["skillsmp"],
    },
  );
  assert.deepEqual(result.target.sources, ["skills.sh"]);
  assert.equal(result.selection.status, "invalid");
  assert.match(result.message, /skillsmp.*left/i);
});

test("refresh drops sources with non-member or mismatched revision facts", () => {
  const previous = target([listing("skills.sh"), listing("skillsmp")]);
  const nonMember = facts({
    membership: {
      status: "not-member",
      repository: REPO,
      commit: COMMIT,
      branch: "main",
    },
  });
  const wrongRevision = facts({ commit: "c".repeat(40) });
  const wrongMembershipRevision = facts({
    membership: {
      ...facts().membership,
      commit: "c".repeat(40),
    },
  });

  for (const invalidFacts of [
    nonMember,
    wrongRevision,
    wrongMembershipRevision,
  ]) {
    const result = refreshTrustListingChoice(
      previous,
      input([listing("skills.sh", invalidFacts), listing("skillsmp")]),
      {
        reviewId: ["review-7"],
        scope: ["source"],
        source: ["skills.sh"],
      },
    );
    assert.deepEqual(result.target.sources, ["skillsmp"]);
    assert.equal(result.selection.status, "invalid");
    assert.match(result.message, /skills\.sh.*left/i);
  }
});

test("refresh leaves no source proposal when every listing fact is unresolved", () => {
  const previous = target([listing("skills.sh")]);
  const unresolved = facts({
    membership: {
      status: "unknown",
      repository: REPO,
      commit: COMMIT,
      cause: "offline",
      reason: "unavailable",
    },
  });
  const result = refreshTrustListingChoice(
    previous,
    input([listing("skills.sh", unresolved)]),
    {
      reviewId: ["review-7"],
      scope: ["source"],
      source: ["skills.sh"],
    },
  );

  assert.deepEqual(result.target.sources, []);
  assert.equal(result.selection.status, "invalid");
  assert.match(result.message, /skills\.sh.*left/i);
  assert.match(result.message, /no listing source.*verified/i);
  assert.match(
    JSON.stringify(trustScopeReviewView(result.target)),
    /No listing source has verified/,
  );
});

test("refresh reports every departed source when the current listing is empty", () => {
  const previous = target([listing("skills.sh"), listing("skillsmp")]);
  const result = refreshTrustListingChoice(previous, input([]), {
    reviewId: ["review-7"],
    scope: ["source"],
    source: ["skills.sh"],
  });

  assert.deepEqual(result.target.sources, []);
  assert.deepEqual(result.target.provider, { status: "unknown" });
  assert.equal(result.selection.status, "invalid");
  assert.match(result.message, /skills\.sh, skillsmp left/i);
  assert.match(result.message, /no listing source.*verified/i);
});

test("duplicate provider labels do not transfer a proposal to a replacement identity", () => {
  const previous = target([listing("skills.sh")]);
  const replacement = facts({
    identity: {
      ...facts().identity,
      provider: { ...facts().identity.provider, id: "other-org" },
    },
    trustedItemFacts: {
      publisher: { status: "official", providerId: "other-org" },
      commitOnDefaultBranch: true,
    },
  });
  const result = refreshTrustListingChoice(
    previous,
    input([listing("skills.sh", replacement)]),
    { reviewId: ["review-7"], scope: ["provider"] },
  );
  assert.equal(result.selection.status, "invalid");
  assert.match(result.message, /Anthropic.*left/i);
  assert.deepEqual(result.target.provider, {
    status: "verified",
    id: "other-org",
    name: "Anthropic",
  });
});

test("unresolved ownership removes provider choice and reports the former provider", () => {
  const previous = target([listing("skills.sh")]);
  const unresolved = facts({
    identity: { status: "unknown", reason: "offline" },
    membership: {
      status: "unknown",
      repository: REPO,
      commit: COMMIT,
      cause: "offline",
      reason: "offline",
    },
  });
  const result = refreshTrustListingChoice(
    previous,
    input([listing("skills.sh", unresolved)]),
    {
      reviewId: ["review-7"],
      scope: ["provider"],
    },
  );
  assert.deepEqual(result.target.provider, { status: "unknown" });
  assert.equal(result.selection.status, "invalid");
  assert.match(result.message, /Anthropic.*left/i);
});

test("changed folder retires the old proposal and rebuilds exact choices", () => {
  const previous = target([listing("skills.sh")]);
  const result = refreshTrustListingChoice(
    previous,
    input([listing("skills.sh", facts(), { path: "skills/new-folder" })]),
    { reviewId: ["review-7"], scope: ["source"], source: ["skills.sh"] },
  );
  assert.equal(result.target.path, "skills/new-folder");
  assert.equal(result.selection.status, "invalid");
  assert.match(result.message, /folder.*changed/i);
});

test("current source keeps the strong warning, provider keeps ordinary confirmation, and failure stays paused", () => {
  const current = target([listing("skills.sh")]);
  const html = JSON.stringify(trustScopeReviewView(current));
  assert.match(html, /anyone can be listed/i);
  assert.match(html, /Confirm that you trust provider Anthropic\./);
  assert.equal(
    decideByTrust(
      {
        itemId: "review-item",
        version: COMMIT,
        operation: "load",
        isNewItem: true,
        scan: "failed",
        source: "skills.sh",
        publisher: { status: "official", providerId: "anthropic" },
        commitOnDefaultBranch: true,
      },
      [
        {
          valid: true,
          scope: "provider",
          scopeId: "anthropic",
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: "review-item", version: COMMIT }],
        },
      ],
    )?.outcome,
    "paused",
  );
});
