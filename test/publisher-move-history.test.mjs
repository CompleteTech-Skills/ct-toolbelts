import test from "node:test";
import assert from "node:assert/strict";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";

const fixtures = new Map([
  [
    "github.com/anthropics/skills",
    {
      status: "found",
      fullName: "anthropics/skills",
      owner: "anthropics",
      ownerId: 76263028,
      ownerKind: "organization",
    },
  ],
  [
    "github.com/anthropics/tool-belts",
    {
      status: "found",
      fullName: "anthropics/tool-belts",
      owner: "anthropics",
      ownerId: 76263028,
      ownerKind: "organization",
    },
  ],
  [
    "github.com/community-lab/skills",
    {
      status: "found",
      fullName: "community-lab/skills",
      owner: "community-lab",
      ownerId: 401,
      ownerKind: "organization",
    },
  ],
  [
    "github.com/openai/skills",
    {
      status: "found",
      fullName: "openai/skills",
      owner: "openai",
      ownerId: 14957082,
      ownerKind: "organization",
    },
  ],
  [
    "github.com/anthropics/returning-skills",
    {
      status: "found",
      fullName: "anthropics/returning-skills",
      owner: "anthropics",
      ownerId: 76263028,
      ownerKind: "organization",
    },
  ],
]);

const unavailable = new Set(["github.com/community-lab/skills"]);

function fixtureLookup(repo) {
  if (unavailable.has(repo)) return { status: "unavailable" };
  return fixtures.get(repo) ?? { status: "not-found" };
}

function assertAttribution(verdict, { status, owner, repository, movedFrom }) {
  assert.equal(verdict.status, status);
  if (status === "official") {
    assert.equal(verdict.provider.organization, owner);
  } else if (status === "unofficial") {
    assert.equal(verdict.organization, owner);
  }
  if (repository !== undefined) assert.equal(verdict.repository, repository);
  if (movedFrom !== undefined) assert.equal(verdict.movedFrom, movedFrom);
}

for (const markers of [
  {
    name: "stale site marker",
    marker: { basis: "directory badge for github.com/anthropics/skills" },
  },
  {
    name: "updated site marker",
    marker: {
      basis: "directory badge for github.com/anthropics/returning-skills",
    },
  },
]) {
  test(`successive repository moves preserve verdict history with ${markers.name}`, async () => {
    const listing = (repo) => ({
      repo,
      provider: "Anthropic",
      official: markers.marker,
    });
    const verdicts = [];

    verdicts.push(
      await resolvePublisher(
        listing("github.com/anthropics/skills"),
        fixtureLookup,
      ),
    );
    assertAttribution(verdicts[0], {
      status: "official",
      owner: "anthropics",
      repository: "github.com/anthropics/skills",
      movedFrom: null,
    });

    // Rename within the same organization. A second listing keeps the old name.
    verdicts.push(
      await resolvePublisher(
        listing("github.com/anthropics/skills"),
        async () => ({
          ...fixtures.get("github.com/anthropics/skills"),
          fullName: "anthropics/tool-belts",
        }),
      ),
    );
    assertAttribution(verdicts[1], {
      status: "official",
      owner: "anthropics",
      repository: "github.com/anthropics/tool-belts",
      movedFrom: "github.com/anthropics/skills",
    });

    const secondListing = await resolvePublisher(
      { repo: "github.com/anthropics/skills", provider: "Anthropic" },
      fixtureLookup,
    );
    assertAttribution(secondListing, {
      status: "official",
      owner: "anthropics",
      repository: "github.com/anthropics/skills",
      movedFrom: null,
    });

    // Transfer away: the listing's provider and official marker conflict with ownership.
    verdicts.push(
      await resolvePublisher(
        listing("github.com/anthropics/tool-belts"),
        async () => ({
          status: "found",
          fullName: "community-lab/skills",
          owner: "community-lab",
          ownerId: 401,
          ownerKind: "organization",
        }),
      ),
    );
    assertAttribution(verdicts[2], {
      status: "unofficial",
      owner: "community-lab",
      repository: "github.com/community-lab/skills",
      movedFrom: "github.com/anthropics/tool-belts",
    });
    assert.match(verdicts[2].reason, /disagrees/i);
    assert.match(verdicts[2].reason, new RegExp(markers.marker.basis));

    // Lookup outage leaves attribution unknown, even with a site marker.
    verdicts.push(
      await resolvePublisher(
        listing("github.com/community-lab/skills"),
        fixtureLookup,
      ),
    );
    assertAttribution(verdicts[3], { status: "unknown" });

    // A later verified return to a known provider is official again.
    verdicts.push(
      await resolvePublisher(
        listing("github.com/community-lab/skills"),
        async () => ({
          ...fixtures.get("github.com/anthropics/returning-skills"),
        }),
      ),
    );
    assertAttribution(verdicts[4], {
      status: "official",
      owner: "anthropics",
      repository: "github.com/anthropics/returning-skills",
      movedFrom: "github.com/community-lab/skills",
    });

    assert.deepEqual(verdicts[0], {
      status: "official",
      provider: {
        id: "anthropic",
        name: "Anthropic",
        organization: "anthropics",
        organizationId: 76263028,
      },
      repository: "github.com/anthropics/skills",
      movedFrom: null,
    });
    assert.equal(verdicts[1].repository, "github.com/anthropics/tool-belts");
    assert.equal(verdicts[1].movedFrom, "github.com/anthropics/skills");
    assert.equal(verdicts[2].organization, "community-lab");
    assert.equal(verdicts[3].status, "unknown");
    assert.equal(
      verdicts[4].repository,
      "github.com/anthropics/returning-skills",
    );
  });
}
