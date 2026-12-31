import test from "node:test";
import assert from "node:assert/strict";
import {
  KNOWN_PROVIDERS,
  resolvePublisher,
} from "../packages/core/src/publisher-identity.ts";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";

const REPO = "github.com/anthropics/multi-skills";
const COMMIT = "1".repeat(40);
const TIP = "2".repeat(40);

const INITIAL_PROVIDERS = structuredClone(KNOWN_PROVIDERS);

const ANTHROPIC_OWNER = Object.freeze({
  status: "found",
  fullName: "anthropics/multi-skills",
  owner: "anthropics",
  ownerId: 76263028,
  ownerKind: "organization",
});

const OPENAI_OWNER = Object.freeze({
  status: "found",
  fullName: "openai/multi-skills",
  owner: "openai",
  ownerId: 14957082,
  ownerKind: "organization",
});

const COMMUNITY_OWNER = Object.freeze({
  status: "found",
  fullName: "community-lab/multi-skills",
  owner: "community-lab",
  ownerId: 401001,
  ownerKind: "organization",
});

const UNAVAILABLE_OWNER = Object.freeze({ status: "unavailable" });

function memberEvidence(repository = "anthropics/multi-skills") {
  return Object.freeze({
    repository,
    commit: COMMIT,
    membership: Object.freeze({
      status: "member",
      branch: "main",
      tip: TIP,
    }),
  });
}

function makeFolder(folderId, { provider, official, evidence }) {
  const listing = { repo: REPO, commit: COMMIT };
  if (provider !== undefined) listing.provider = provider;
  if (official !== undefined) listing.official = Object.freeze({ ...official });
  return Object.freeze({
    folderId,
    listing: Object.freeze(listing),
    evidence,
  });
}

async function evaluateFolders(folders, ownerObservation) {
  const lookUp = async (repo) => {
    assert.equal(repo, REPO);
    return ownerObservation;
  };
  const results = new Map();
  for (const folder of folders) {
    const identity = await resolvePublisher(folder.listing, lookUp);
    const facts = await resolvePublisherCommitFacts(
      folder.listing,
      lookUp,
      folder.evidence,
    );
    assert.deepEqual(facts.identity, identity);
    assert.equal(facts.grantsTrust, false);
    results.set(folder.folderId, { identity, facts });
  }
  return results;
}

async function evaluateBothOrders(first, second, ownerObservation) {
  const forward = await evaluateFolders([first, second], ownerObservation);
  const reverse = await evaluateFolders([second, first], ownerObservation);
  assert.deepEqual(
    forward.get(first.folderId),
    reverse.get(first.folderId),
    `verdict for ${first.folderId} must not depend on folder order`,
  );
  assert.deepEqual(
    forward.get(second.folderId),
    reverse.get(second.folderId),
    `verdict for ${second.folderId} must not depend on folder order`,
  );
  return forward;
}

function assertProvidersUnchanged() {
  assert.equal(Object.isFrozen(KNOWN_PROVIDERS), true);
  for (const entry of KNOWN_PROVIDERS) {
    assert.equal(Object.isFrozen(entry), true);
  }
  assert.deepEqual(KNOWN_PROVIDERS, INITIAL_PROVIDERS);
}

test("keeps per-folder verdicts attached to each claim when owner evidence is fixed", async () => {
  const alpha = makeFolder("skills/alpha", {
    provider: "Anthropic",
    official: { basis: "alpha-badge" },
    evidence: memberEvidence(),
  });
  const betaMatching = makeFolder("skills/beta", {
    provider: "Anthropic",
    official: { basis: "beta-badge" },
    evidence: memberEvidence(),
  });

  const baseline = await evaluateBothOrders(
    alpha,
    betaMatching,
    ANTHROPIC_OWNER,
  );
  for (const folderId of ["skills/alpha", "skills/beta"]) {
    const { identity, facts } = baseline.get(folderId);
    assert.equal(identity.status, "official");
    assert.equal(identity.provider.id, "anthropic");
    assert.equal(identity.repository, REPO);
    assert.equal(identity.movedFrom, null);
    assert.equal(facts.membership.status, "verified");
    assert.deepEqual(facts.trustedItemFacts, {
      publisher: { status: "official", providerId: "anthropic" },
      commitOnDefaultBranch: true,
    });
  }

  // Change only beta's claimed provider and listing marker; alpha and owner stay fixed.
  const betaDisagreeing = makeFolder("skills/beta", {
    provider: "OpenAI",
    official: { basis: "beta-openai-badge" },
    evidence: memberEvidence(),
  });

  const diverged = await evaluateBothOrders(
    alpha,
    betaDisagreeing,
    ANTHROPIC_OWNER,
  );

  const alphaResult = diverged.get("skills/alpha");
  assert.equal(alphaResult.identity.status, "official");
  assert.equal(alphaResult.identity.provider.id, "anthropic");
  assert.deepEqual(alphaResult.facts.trustedItemFacts, {
    publisher: { status: "official", providerId: "anthropic" },
    commitOnDefaultBranch: true,
  });

  const betaResult = diverged.get("skills/beta");
  assert.equal(betaResult.identity.status, "unofficial");
  assert.equal(betaResult.identity.organization, "anthropics");
  assert.match(betaResult.identity.reason, /OpenAI/);
  assert.match(betaResult.identity.reason, /disagrees/i);
  assert.doesNotMatch(betaResult.identity.reason, /alpha-badge/);
  assert.equal(betaResult.facts.membership.status, "verified");
  assert.deepEqual(betaResult.facts.trustedItemFacts, {
    publisher: { status: "unofficial" },
    commitOnDefaultBranch: true,
  });

  // Change only beta to an unlisted provider claim and marker.
  const betaUnlisted = makeFolder("skills/beta", {
    provider: "Acme Tools",
    official: { basis: "beta-acme-badge" },
    evidence: memberEvidence(),
  });

  const unlisted = await evaluateBothOrders(
    alpha,
    betaUnlisted,
    ANTHROPIC_OWNER,
  );
  assert.equal(unlisted.get("skills/alpha").identity.status, "official");
  assert.equal(unlisted.get("skills/beta").identity.status, "unofficial");
  assert.match(unlisted.get("skills/beta").identity.reason, /Acme Tools/);

  // Remove beta's provider claim and marker while flipping alpha to disagree.
  const alphaDisagreeing = makeFolder("skills/alpha", {
    provider: "GitHub",
    official: { basis: "alpha-github-badge" },
    evidence: memberEvidence(),
  });
  const betaNoClaim = makeFolder("skills/beta", {
    provider: undefined,
    official: undefined,
    evidence: memberEvidence(),
  });

  const flipped = await evaluateBothOrders(
    alphaDisagreeing,
    betaNoClaim,
    ANTHROPIC_OWNER,
  );
  assert.equal(flipped.get("skills/alpha").identity.status, "unofficial");
  assert.match(flipped.get("skills/alpha").identity.reason, /GitHub/);
  assert.equal(flipped.get("skills/beta").identity.status, "official");
  assert.equal(flipped.get("skills/beta").identity.provider.id, "anthropic");

  assertProvidersUnchanged();
});

test("isolates absent branch evidence to the folder missing it", async () => {
  const alpha = makeFolder("skills/alpha", {
    provider: "Anthropic",
    official: { basis: "alpha-badge" },
    evidence: memberEvidence(),
  });
  const betaAbsent = makeFolder("skills/beta", {
    provider: "OpenAI",
    official: { basis: "beta-openai-badge" },
    evidence: null,
  });

  const results = await evaluateBothOrders(alpha, betaAbsent, ANTHROPIC_OWNER);

  const alphaResult = results.get("skills/alpha");
  assert.equal(alphaResult.identity.status, "official");
  assert.equal(alphaResult.facts.membership.status, "verified");
  assert.equal(alphaResult.facts.trustedItemFacts.commitOnDefaultBranch, true);

  const betaResult = results.get("skills/beta");
  assert.equal(betaResult.identity.status, "unofficial");
  assert.match(betaResult.identity.reason, /OpenAI/);
  assert.equal(betaResult.facts.membership.status, "unknown");
  assert.equal(betaResult.facts.membership.cause, "missing-evidence");
  assert.equal(betaResult.facts.trustedItemFacts.commitOnDefaultBranch, false);

  assertProvidersUnchanged();
});

test("re-evaluates each folder claim after simulated owner changes", async () => {
  const alpha = makeFolder("skills/alpha", {
    provider: "Anthropic",
    official: { basis: "alpha-anthropic-marker" },
    evidence: memberEvidence("anthropics/multi-skills"),
  });
  const beta = makeFolder("skills/beta", {
    provider: "OpenAI",
    official: { basis: "beta-openai-marker" },
    evidence: memberEvidence("anthropics/multi-skills"),
  });

  // Transfer to an unknown organization with stale branch evidence for the old repo.
  const movedToCommunityStale = await evaluateBothOrders(
    alpha,
    beta,
    COMMUNITY_OWNER,
  );
  for (const [folderId, marker, provider] of [
    ["skills/alpha", "alpha-anthropic-marker", "Anthropic"],
    ["skills/beta", "beta-openai-marker", "OpenAI"],
  ]) {
    const otherMarker =
      marker === "alpha-anthropic-marker"
        ? "beta-openai-marker"
        : "alpha-anthropic-marker";
    const { identity, facts } = movedToCommunityStale.get(folderId);
    assert.equal(identity.status, "unofficial");
    assert.equal(identity.organization, "community-lab");
    assert.equal(identity.repository, "github.com/community-lab/multi-skills");
    assert.equal(identity.movedFrom, REPO);
    assert.match(identity.reason, new RegExp(provider));
    assert.match(identity.reason, new RegExp(marker));
    assert.doesNotMatch(identity.reason, new RegExp(otherMarker));
    assert.equal(facts.membership.status, "unknown");
    assert.equal(facts.membership.cause, "repository-mismatch");
    assert.equal(facts.trustedItemFacts.commitOnDefaultBranch, false);
  }

  // Transfer to another known provider with fresh branch evidence.
  const alphaOpenAiEvidence = makeFolder("skills/alpha", {
    provider: "Anthropic",
    official: { basis: "alpha-anthropic-marker" },
    evidence: memberEvidence("openai/multi-skills"),
  });
  const betaOpenAiEvidence = makeFolder("skills/beta", {
    provider: "OpenAI",
    official: { basis: "beta-openai-marker" },
    evidence: memberEvidence("openai/multi-skills"),
  });

  const movedToOpenAi = await evaluateBothOrders(
    alphaOpenAiEvidence,
    betaOpenAiEvidence,
    OPENAI_OWNER,
  );

  const alphaMoved = movedToOpenAi.get("skills/alpha");
  assert.equal(alphaMoved.identity.status, "unofficial");
  assert.equal(alphaMoved.identity.organization, "openai");
  assert.equal(alphaMoved.identity.movedFrom, REPO);
  assert.match(alphaMoved.identity.reason, /Anthropic/);
  assert.equal(alphaMoved.facts.membership.status, "verified");
  assert.deepEqual(alphaMoved.facts.trustedItemFacts, {
    publisher: { status: "unofficial" },
    commitOnDefaultBranch: true,
  });

  const betaMoved = movedToOpenAi.get("skills/beta");
  assert.equal(betaMoved.identity.status, "official");
  assert.equal(betaMoved.identity.provider.id, "openai");
  assert.equal(betaMoved.identity.movedFrom, REPO);
  assert.equal(betaMoved.facts.membership.status, "verified");
  assert.deepEqual(betaMoved.facts.trustedItemFacts, {
    publisher: { status: "official", providerId: "openai" },
    commitOnDefaultBranch: true,
  });

  assertProvidersUnchanged();
});

test("reports unknown identity and unresolved membership when lookup becomes unavailable", async () => {
  const alpha = makeFolder("skills/alpha", {
    provider: "Anthropic",
    official: { basis: "alpha-anthropic-marker" },
    evidence: memberEvidence("anthropics/multi-skills"),
  });
  const beta = makeFolder("skills/beta", {
    provider: "OpenAI",
    official: { basis: "beta-openai-marker" },
    evidence: null,
  });

  // First observe a valid owner, then simulate lookup outage.
  const beforeOutage = await evaluateBothOrders(alpha, beta, ANTHROPIC_OWNER);
  assert.equal(beforeOutage.get("skills/alpha").identity.status, "official");
  assert.equal(beforeOutage.get("skills/beta").identity.status, "unofficial");

  const duringOutage = await evaluateBothOrders(alpha, beta, UNAVAILABLE_OWNER);
  for (const folderId of ["skills/alpha", "skills/beta"]) {
    const { identity, facts } = duringOutage.get(folderId);
    assert.equal(identity.status, "unknown");
    assert.match(identity.reason, /unavailable/i);
    assert.equal(facts.repository, null);
    assert.equal(facts.movedFrom, null);
    assert.equal(facts.membership.status, "unknown");
    assert.equal(facts.membership.cause, "unresolved-repository");
    assert.deepEqual(facts.trustedItemFacts, {
      publisher: { status: "unknown" },
      commitOnDefaultBranch: false,
    });
  }

  assertProvidersUnchanged();
});
