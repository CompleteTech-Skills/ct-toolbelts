import assert from "node:assert/strict";
import test from "node:test";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";
import { renderPublisherReviewAttribution } from "../packages/picker/src/publisher-review-attribution.ts";

const cedar = Object.freeze({
  id: "cedar",
  name: "Cedar Tools",
  organization: "cedar-labs",
  organizationId: 4101,
});
const elm = Object.freeze({
  id: "elm",
  name: "Elm Studio",
  organization: "elm-studio",
  organizationId: 5202,
});
const providers = Object.freeze([cedar, elm]);
const commit = "a".repeat(40);
const official = Object.freeze({ basis: "directory badge" });

function listing(owner, path, provider) {
  return Object.freeze({
    repo: `github.com/${owner}/skills`,
    path,
    provider,
    official,
    commit,
  });
}

const target = listing("cedar-labs", "skills/check", cedar.name);
const namesake = listing("community", "skills/copy", cedar.name);
const unrelated = listing("elm-studio", "skills/format", elm.name);

function organization(owner, ownerId) {
  return {
    status: "found",
    fullName: `${owner}/skills`,
    owner,
    ownerId,
    ownerKind: "organization",
  };
}

async function observe(lookup) {
  const rows = await Promise.all(
    [target, namesake, unrelated].map(async (skill) => {
      const evidence = {
        repository: skill.repo,
        commit,
        membership: { status: "member", branch: "main", tip: "b".repeat(40) },
      };
      const identity = await resolvePublisher(skill, lookup, providers);
      const facts = await resolvePublisherCommitFacts(
        skill,
        lookup,
        evidence,
        providers,
      );
      assert.deepEqual(facts.identity, identity, skill.path);
      assert.equal(facts.grantsTrust, false);
      assert.equal(facts.movedFrom, null);
      assert.equal(facts.commit, commit);
      return { path: skill.path, facts };
    }),
  );

  const sections = renderPublisherReviewAttribution(rows).split(/\r?\n\r?\n/);
  assert.equal(sections.length, rows.length);
  return rows.map(({ path, facts }, index) => {
    const review = sections[index];
    assert.equal(review.split(/\r?\n/)[0], `Path: ${path}`);
    assert.doesNotMatch(review, /Previous location/);
    if (facts.identity.status !== "official") {
      assert.equal("provider" in facts.identity, false);
      assert.ok(review.includes(`Review note: ${facts.identity.reason}`));
      assert.doesNotMatch(review, /\(known provider /);
    }
    return { facts, review };
  });
}

test("publisher review follows the current owner ID and account kind at an unchanged repository", async () => {
  const original = organization("cedar-labs", 4101);
  const owners = new Map([
    [target.repo, original],
    [namesake.repo, organization("community", 6303)],
    [unrelated.repo, organization("elm-studio", 5202)],
  ]);
  const lookup = async (repo) => owners.get(repo);
  const baseline = structuredClone(await observe(lookup));
  const [first, copy, other] = baseline;

  assert.deepEqual(first.facts.identity, {
    status: "official",
    provider: cedar,
    repository: target.repo,
    movedFrom: null,
  });
  assert.deepEqual(first.facts.trustedItemFacts, {
    publisher: { status: "official", providerId: cedar.id },
    commitOnDefaultBranch: true,
  });
  assert.equal(first.facts.membership.status, "verified");
  assert.match(
    first.review,
    /owner: cedar-labs \(known provider Cedar Tools\)/,
  );
  assert.equal(copy.facts.identity.status, "unofficial");
  assert.equal(copy.facts.identity.organization, "community");
  assert.match(copy.review, /owner: community \(not a known provider\)/);
  assert.equal(other.facts.identity.status, "official");
  assert.deepEqual(other.facts.identity.provider, elm);
  assert.match(other.review, /owner: elm-studio \(known provider Elm Studio\)/);

  async function refresh(owner) {
    owners.set(target.repo, owner);
    const [current, sameName, independent] = await observe(lookup);
    assert.deepEqual(sameName, copy);
    assert.deepEqual(independent, other);
    return current;
  }

  for (const [owner, reason] of [
    [{ ...original, ownerId: 7404 }, /ID 7404.*does not match.*ID 4101/],
    [{ ...original, ownerKind: "user" }, /GitHub user "cedar-labs"/],
  ]) {
    const { facts, review } = await refresh(owner);
    assert.equal(facts.identity.status, "unofficial");
    assert.equal(
      facts.identity.organization,
      owner.ownerKind === "user" ? null : "cedar-labs",
    );
    assert.match(facts.identity.reason, reason);
    assert.match(
      facts.identity.reason,
      /official marker \(directory badge\) disagrees/,
    );
    assert.equal(facts.repository, target.repo);
    assert.deepEqual(facts.membership, first.facts.membership);
    assert.deepEqual(facts.trustedItemFacts, {
      publisher: { status: "unofficial" },
      commitOnDefaultBranch: true,
    });
    assert.match(review, /owner: cedar-labs \(not a known provider\)/);
    assert.match(review, /verified on default branch "main"/);
  }

  // Lose the lookup immediately after a successful check, keeping branch evidence.
  assert.deepEqual(await refresh(original), first);
  const { facts, review } = await refresh({ status: "unavailable" });
  assert.equal(facts.identity.status, "unknown");
  assert.match(facts.identity.reason, /unavailable/);
  assert.equal(facts.repository, null);
  assert.equal(facts.membership.status, "unknown");
  assert.equal(facts.membership.cause, "unresolved-repository");
  assert.deepEqual(facts.trustedItemFacts, {
    publisher: { status: "unknown" },
    commitOnDefaultBranch: false,
  });
  assert.match(review, /Resolved repository owner: unknown/);
  assert.match(review, /default-branch membership: unknown/);
  assert.doesNotMatch(
    review,
    /Cedar Tools|cedar-labs|directory badge|verified on default branch/,
  );
  assert.deepEqual(await refresh(original), first);
});
