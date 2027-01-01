import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";
import { renderPublisherReviewAttribution } from "../packages/picker/src/publisher-review-attribution.ts";

const REPOSITORY = "github.com/community/toolbox";
const COMMIT = "a".repeat(40);
const TIP = "b".repeat(40);

const unchangedOwner = async () => ({
  status: "found",
  fullName: "community/toolbox",
  owner: "community",
  ownerId: 41001,
  ownerKind: "organization",
});

function membershipEvidence() {
  return {
    repository: REPOSITORY,
    commit: COMMIT,
    membership: { status: "member", branch: "main", tip: TIP },
  };
}

async function resolveListing(listing, evidence = membershipEvidence()) {
  return resolvePublisherCommitFacts(
    { repo: REPOSITORY, commit: COMMIT, ...listing },
    unchangedOwner,
    evidence,
  );
}

function render(path, facts) {
  return renderPublisherReviewAttribution([{ path, facts }]);
}

test("claim withdrawal updates current attribution without changing repository ownership", async () => {
  const original = await resolveListing({
    provider: "Anthropic",
    official: { basis: "featured badge" },
  });
  const markerWithdrawn = await resolveListing({ provider: "Anthropic" });
  const providerWithdrawn = await resolveListing({
    official: { basis: "featured badge" },
  });
  const claimsWithdrawn = await resolveListing({});
  const conflictingClaimRestored = await resolveListing({ provider: "OpenAI" });

  assert.equal(original.repository, REPOSITORY);
  assert.equal(markerWithdrawn.repository, REPOSITORY);
  assert.equal(providerWithdrawn.repository, REPOSITORY);
  assert.equal(claimsWithdrawn.repository, REPOSITORY);
  assert.equal(conflictingClaimRestored.repository, REPOSITORY);
  assert.equal(original.identity.status, "unofficial");
  assert.equal(markerWithdrawn.identity.status, "unofficial");
  assert.equal(providerWithdrawn.identity.status, "unofficial");
  assert.equal(claimsWithdrawn.identity.status, "unofficial");
  assert.equal(conflictingClaimRestored.identity.status, "unofficial");

  assert.match(original.reasons.join(" "), /provider "Anthropic" disagrees/i);
  assert.match(
    original.reasons.join(" "),
    /official marker \(featured badge\) disagrees/i,
  );

  const markerWithdrawnText = render(
    "skills/marker-withdrawn",
    markerWithdrawn,
  );
  assert.match(markerWithdrawnText, /provider "Anthropic" disagrees/i);
  assert.doesNotMatch(markerWithdrawnText, /official marker/i);

  const providerWithdrawnText = render(
    "skills/provider-withdrawn",
    providerWithdrawn,
  );
  assert.match(
    providerWithdrawnText,
    /official marker \(featured badge\) disagrees/i,
  );
  assert.doesNotMatch(providerWithdrawnText, /provider "Anthropic" disagrees/i);

  const claimsWithdrawnText = render(
    "skills/claims-withdrawn",
    claimsWithdrawn,
  );
  assert.match(claimsWithdrawnText, /not a known provider/i);
  assert.doesNotMatch(claimsWithdrawnText, /Anthropic|OpenAI|official marker/i);

  const conflictText = render(
    "skills/conflicting-claim",
    conflictingClaimRestored,
  );
  assert.match(conflictText, /provider "OpenAI" disagrees/i);
  assert.doesNotMatch(conflictText, /Anthropic|official marker/i);
  assert.equal(
    conflictingClaimRestored.trustedItemFacts.publisher.status,
    "unofficial",
  );
  assert.equal(conflictingClaimRestored.grantsTrust, false);
});

test("default-branch evidence varies independently and missing evidence is not verification", async () => {
  const listed = { provider: "Anthropic" };
  const verified = await resolveListing(listed);
  const missing = await resolveListing(listed, null);

  assert.equal(verified.membership.status, "verified");
  assert.equal(verified.trustedItemFacts.commitOnDefaultBranch, true);
  assert.equal(missing.identity.status, verified.identity.status);
  assert.equal(missing.repository, verified.repository);
  assert.equal(missing.membership.status, "unknown");
  assert.equal(missing.membership.cause, "missing-evidence");
  assert.equal(missing.trustedItemFacts.commitOnDefaultBranch, false);
  assert.equal(missing.grantsTrust, false);
  assert.match(
    render("skills/missing-branch", missing),
    /membership: unknown/i,
  );
  assert.doesNotMatch(
    render("skills/missing-branch", missing),
    /verified on default branch/i,
  );
});

test("two listings sharing a repository keep their current claims independent", async () => {
  const firstListing = await resolveListing({ provider: "Anthropic" });
  const secondListing = await resolveListing({
    official: { basis: "directory label" },
  });
  const text = renderPublisherReviewAttribution([
    { path: "skills/first", facts: firstListing },
    { path: "skills/second", facts: secondListing },
  ]);
  const [firstText, secondText] = text.split("\n\n");

  assert.equal(firstListing.repository, secondListing.repository);
  assert.match(firstText, /skills\/first[\s\S]*provider "Anthropic" disagrees/);
  assert.match(
    secondText,
    /skills\/second[\s\S]*official marker \(directory label\) disagrees/,
  );
  assert.doesNotMatch(secondText, /provider "Anthropic" disagrees/);
  assert.doesNotMatch(
    firstText,
    /official marker \(directory label\) disagrees/,
  );
  assert.equal(firstListing.grantsTrust, false);
  assert.equal(secondListing.grantsTrust, false);
});
