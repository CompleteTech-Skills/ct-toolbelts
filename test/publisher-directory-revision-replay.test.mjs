import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";
import { renderPublisherReviewAttribution } from "../packages/picker/src/publisher-review-attribution.ts";

const COMMIT = "a".repeat(40);
const TIP = "b".repeat(40);
const OLD_REPO = "github.com/orbit-labs/old-toolkit";
const CANONICAL_REPO = "github.com/orbit-labs/new-toolkit";

const orbitProvider = Object.freeze({
  id: "orbit-provider",
  name: "Orbit",
  organization: "orbit-labs",
  organizationId: 70101,
});
const steadyProvider = Object.freeze({
  id: "steady-provider",
  name: "Steady",
  organization: "steady-labs",
  organizationId: 70102,
});

const snapshots = [
  { id: "absent", providers: [steadyProvider] },
  { id: "present", providers: [orbitProvider, steadyProvider] },
  { id: "removed", providers: [steadyProvider] },
];

const listings = [
  { path: "packages/one", repo: OLD_REPO, provider: "Orbit" },
  { path: "packages/two", repo: OLD_REPO, provider: "Orbit" },
  {
    path: "examples/disagreement",
    repo: OLD_REPO,
    provider: "Steady",
  },
  {
    path: "tools/steady",
    repo: "github.com/steady-labs/steady-tool",
    provider: "Steady",
  },
];

function lookup(repo) {
  if (repo === OLD_REPO) {
    return {
      status: "found",
      fullName: "orbit-labs/new-toolkit",
      owner: "orbit-labs",
      ownerId: 70101,
      ownerKind: "organization",
    };
  }
  if (repo === "github.com/steady-labs/steady-tool") {
    return {
      status: "found",
      fullName: "steady-labs/steady-tool",
      owner: "steady-labs",
      ownerId: 70102,
      ownerKind: "organization",
    };
  }
  return { status: "not-found" };
}

function evidence(repository) {
  return {
    repository,
    commit: COMMIT,
    membership: { status: "member", branch: "main", tip: TIP },
  };
}

async function replay(snapshot) {
  const rows = [];
  for (const listing of listings) {
    const [identity, facts] = await Promise.all([
      resolvePublisher(listing, lookup, snapshot.providers),
      resolvePublisherCommitFacts(
        { ...listing, commit: COMMIT },
        lookup,
        evidence(listing.repo === OLD_REPO ? CANONICAL_REPO : listing.repo),
        snapshot.providers,
      ),
    ]);
    assert.deepEqual(
      facts.identity,
      identity,
      `${snapshot.id}:${listing.path}`,
    );
    rows.push({ ...listing, identity, facts });
  }
  return {
    rows,
    picker: renderPublisherReviewAttribution(
      rows.map(({ path, facts }) => ({ path, facts })),
    ),
  };
}

test("directory revisions replay unchanged listings with scoped attribution changes", async () => {
  const [absent, present, removed] = await Promise.all(snapshots.map(replay));

  for (const result of [absent, present, removed]) {
    assert.equal(result.rows[0].identity.repository, CANONICAL_REPO);
    assert.equal(result.rows[0].identity.movedFrom, OLD_REPO);
    assert.equal(result.rows[1].identity.repository, CANONICAL_REPO);
    assert.equal(result.rows[1].identity.movedFrom, OLD_REPO);
    assert.equal(result.rows[3].identity.status, "official");
    assert.equal(result.rows[3].identity.provider.id, "steady-provider");
    assert.equal(result.rows[3].facts.grantsTrust, false);
    assert.match(result.picker, /tools\/steady[\s\S]*known provider Steady/);
  }

  for (const index of [0, 1]) {
    assert.equal(absent.rows[index].identity.status, "unofficial");
    assert.equal(present.rows[index].identity.status, "official");
    assert.equal(present.rows[index].identity.provider.id, "orbit-provider");
    assert.equal(removed.rows[index].identity.status, "unofficial");
    assert.match(
      absent.picker,
      new RegExp(
        `packages/${index === 0 ? "one" : "two"}[\\s\\S]*not a known provider`,
      ),
    );
    assert.match(
      present.picker,
      new RegExp(
        `packages/${index === 0 ? "one" : "two"}[\\s\\S]*known provider Orbit`,
      ),
    );
    assert.match(
      removed.picker,
      new RegExp(
        `packages/${index === 0 ? "one" : "two"}[\\s\\S]*not a known provider`,
      ),
    );
  }

  for (const result of [absent, present, removed]) {
    assert.equal(result.rows[2].identity.status, "unofficial");
    assert.match(result.rows[2].identity.reason, /disagrees/i);
    assert.match(
      result.picker,
      /examples\/disagreement[\s\S]*not a known provider/,
    );
  }

  assert.deepEqual(removed, absent);
  assert.match(
    present.picker,
    /Previous location: github\.com\/orbit-labs\/old-toolkit/,
  );
  assert.match(
    absent.picker,
    /Previous location: github\.com\/orbit-labs\/old-toolkit/,
  );
});
