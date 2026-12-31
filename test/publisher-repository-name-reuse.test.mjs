import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";
import { resolvePublisherCommitFacts } from "../packages/core/src/publisher-commit-facts.ts";

const OLD_REPO = "github.com/anthropics/skills";
const MOVED_REPO = "github.com/anthropics/tool-belts";
const REUSED_REPO = "github.com/community-lab/skills";
const COMMIT = "1".repeat(40);
const TIP = "2".repeat(40);

const oldNameNowOwnedByCommunity = Object.freeze({
  status: "found",
  fullName: "community-lab/skills",
  owner: "community-lab",
  ownerId: 40101,
  ownerKind: "organization",
});

const movedNameStillOwnedByAnthropic = Object.freeze({
  status: "found",
  fullName: "anthropics/tool-belts",
  owner: "anthropics",
  ownerId: 76263028,
  ownerKind: "organization",
});

function makeLookup({ missingOldOwner = false } = {}) {
  const fixtures = new Map([
    [
      OLD_REPO,
      missingOldOwner
        ? {
            status: "found",
            fullName: "community-lab/skills",
            owner: "community-lab",
            ownerKind: "organization",
          }
        : oldNameNowOwnedByCommunity,
    ],
    [MOVED_REPO, movedNameStillOwnedByAnthropic],
  ]);
  return async (repo) => fixtures.get(repo) ?? { status: "not-found" };
}

function evidence(repository) {
  const owner =
    repository === MOVED_REPO
      ? "anthropics/tool-belts"
      : "community-lab/skills";
  return {
    repository: owner,
    commit: COMMIT,
    membership: { status: "member", branch: "main", tip: TIP },
  };
}

const cases = [
  {
    id: "outdated-listing",
    listing: {
      repo: OLD_REPO,
      provider: "Anthropic",
      official: { basis: "old Anthropic badge" },
    },
    lookup: makeLookup(),
    expected: {
      status: "unofficial",
      organization: "community-lab",
      repository: REUSED_REPO,
      movedFrom: OLD_REPO,
    },
  },
  {
    id: "refreshed-listing",
    listing: {
      repo: MOVED_REPO,
      provider: "Anthropic",
      official: { basis: "current Anthropic badge" },
    },
    lookup: makeLookup(),
    expected: {
      status: "official",
      providerId: "anthropic",
      repository: MOVED_REPO,
      movedFrom: null,
    },
  },
  {
    id: "missing-ownership",
    listing: {
      repo: OLD_REPO,
      provider: "Anthropic",
      official: { basis: "historical official verdict" },
    },
    lookup: makeLookup({ missingOldOwner: true }),
    expected: { status: "unknown" },
  },
  {
    id: "conflicting-site-markers",
    listing: {
      repo: OLD_REPO,
      provider: "OpenAI",
      official: { basis: "OpenAI badge" },
    },
    lookup: makeLookup(),
    expected: {
      status: "unofficial",
      organization: "community-lab",
      repository: REUSED_REPO,
      movedFrom: OLD_REPO,
    },
  },
];

const folders = ["skills/alpha", "skills/beta"];

async function evaluate(batch) {
  const results = new Map();
  for (const item of batch) {
    const listing = { ...item.listing, commit: COMMIT };
    const folderEvidence = evidence(
      listing.repo === MOVED_REPO ? MOVED_REPO : REUSED_REPO,
    );
    const identity = await resolvePublisher(listing, item.lookup);
    const facts = await resolvePublisherCommitFacts(
      listing,
      item.lookup,
      folderEvidence,
    );
    assert.deepEqual(facts.identity, identity);
    results.set(`${item.folder}/${item.id}`, { identity, facts });
  }
  return results;
}

test("repository name reuse cannot inherit historical publisher identity", async () => {
  const batch = folders.flatMap((folder) =>
    cases.map((entry) => ({ ...entry, folder })),
  );
  const forward = await evaluate(batch);
  const reverse = await evaluate([...batch].reverse());

  assert.deepEqual([...forward.keys()].sort(), [...reverse.keys()].sort());
  for (const key of forward.keys()) {
    assert.deepEqual(forward.get(key), reverse.get(key), key);
  }

  for (const folder of folders) {
    for (const entry of cases) {
      const { identity, facts } = forward.get(`${folder}/${entry.id}`);
      assert.equal(
        identity.status,
        entry.expected.status,
        `${folder}/${entry.id}`,
      );
      if (entry.expected.status === "official") {
        assert.equal(identity.provider.id, entry.expected.providerId);
      } else if (entry.expected.status === "unofficial") {
        assert.equal(identity.organization, entry.expected.organization);
      }
      if (entry.expected.repository !== undefined) {
        assert.equal(identity.repository, entry.expected.repository);
      }
      if (entry.expected.movedFrom !== undefined) {
        assert.equal(identity.movedFrom, entry.expected.movedFrom);
      }

      if (entry.id === "outdated-listing") {
        assert.match(identity.reason, /Anthropic/);
        assert.equal(facts.trustedItemFacts.publisher.status, "unofficial");
      }
      if (entry.id === "refreshed-listing") {
        assert.equal(facts.trustedItemFacts.publisher.providerId, "anthropic");
        assert.equal(facts.membership.status, "verified");
      }
      if (entry.id === "missing-ownership") {
        assert.match(identity.reason, /incomplete owner details/i);
        assert.equal(facts.trustedItemFacts.publisher.status, "unknown");
        assert.equal(facts.membership.cause, "unresolved-repository");
      }
      if (entry.id === "conflicting-site-markers") {
        assert.match(identity.reason, /OpenAI/);
        assert.match(identity.reason, /official marker/i);
        assert.equal(facts.trustedItemFacts.publisher.status, "unofficial");
      }
      assert.equal(facts.grantsTrust, false);
    }
  }
});
