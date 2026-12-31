import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";
import { renderPublisherReviewAttribution } from "../packages/picker/src/publisher-review-attribution.ts";

const COMMIT = "a".repeat(40);
const TIP = "b".repeat(40);

function owner(fullName, name, ownerId, ownerKind = "organization") {
  return { status: "found", fullName, owner: name, ownerId, ownerKind };
}

function evidence(repository, overrides = {}) {
  return {
    repository,
    commit: COMMIT,
    membership: { status: "member", branch: "main", tip: TIP },
    ...overrides,
  };
}

async function facts({ repo, provider, lookup, membershipEvidence }) {
  return resolvePublisherCommitFacts(
    { repo, commit: COMMIT, provider },
    lookup,
    membershipEvidence,
  );
}

test("renders a same-owner rename and exact commit verification", async () => {
  const result = await facts({
    repo: "github.com/anthropics/old-skills",
    provider: "Anthropic",
    lookup: async () => owner("anthropics/new-skills", "anthropics", 76263028),
    membershipEvidence: evidence("anthropics/new-skills"),
  });

  const text = renderPublisherReviewAttribution([
    { path: "skills/reviewer", facts: result },
  ]);
  assert.match(text, /skills\/reviewer/);
  assert.match(text, /owner.*anthropics/i);
  assert.match(text, /previous location.*github\.com\/anthropics\/old-skills/i);
  assert.match(text, new RegExp(`${COMMIT}.*verified.*main`, "i"));
});

test("explains transfer, listing disagreement, unknown membership, retry, and shared revisions", async () => {
  const transferred = await facts({
    repo: "github.com/anthropics/tooling",
    provider: "Anthropic",
    lookup: async () => owner("new-owner/tooling", "new-owner", 4001),
    membershipEvidence: evidence("new-owner/tooling"),
  });
  const disagreement = await facts({
    repo: "github.com/someone-else/listed-skill",
    provider: "Anthropic",
    lookup: async () =>
      owner("someone-else/listed-skill", "someone-else", 4002),
    membershipEvidence: evidence("someone-else/listed-skill", {
      membership: {
        status: "unknown",
        reason: "rate-limited",
        retryAt: 1_800_000_000_000,
      },
    }),
  });
  const unknown = await facts({
    repo: "github.com/anthropics/unavailable-evidence",
    lookup: async () =>
      owner("anthropics/unavailable-evidence", "anthropics", 76263028),
    membershipEvidence: null,
  });
  const unavailableLookup = await facts({
    repo: "github.com/example/unavailable",
    lookup: async () => ({ status: "unavailable" }),
    membershipEvidence: evidence("example/unavailable"),
  });

  const text = renderPublisherReviewAttribution([
    { path: "skills/transferred", facts: transferred },
    { path: "skills/listing-conflict", facts: disagreement },
    { path: "skills/no-membership", facts: unknown },
    { path: "skills/lookup-unavailable", facts: unavailableLookup },
    { path: "skills/second-path", facts: transferred },
  ]);

  assert.match(
    text,
    /skills\/transferred[\s\S]*ownership.*changed|skills\/transferred[\s\S]*moved out/i,
  );
  assert.match(text, /listing-conflict[\s\S]*disagrees/i);
  assert.match(
    text,
    /listing-conflict[\s\S]*rate-limited[\s\S]*2027-01-15T08:00:00\.000Z/i,
  );
  assert.match(
    text,
    /no-membership[\s\S]*owner.*anthropics[\s\S]*membership.*unknown/i,
  );
  assert.match(
    text,
    /lookup-unavailable[\s\S]*owner: unknown[\s\S]*membership.*unknown/i,
  );
  assert.match(text, /skills\/second-path/);
  assert.equal(
    text.match(new RegExp(`Exact commit ${COMMIT}`, "g"))?.length,
    5,
  );
});

test("does not invent a retry date when the lookup supplied none", async () => {
  const result = await facts({
    repo: "github.com/anthropics/temporarily-offline",
    lookup: async () =>
      owner("anthropics/temporarily-offline", "anthropics", 76263028),
    membershipEvidence: evidence("anthropics/temporarily-offline", {
      membership: { status: "unknown", reason: "offline" },
    }),
  });
  const text = renderPublisherReviewAttribution([
    { path: "skills/offline", facts: result },
  ]);
  assert.match(text, /membership.*unknown/i);
  assert.doesNotMatch(text, /retry|203\d-/i);
});
