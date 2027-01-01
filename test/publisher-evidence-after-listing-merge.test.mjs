import test from "node:test";
import assert from "node:assert/strict";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolvePublisher } from "../packages/core/src/publisher-identity.ts";
import { comparePublisherListings } from "../packages/core/src/publisher-listing-consensus.ts";

const FIXTURE_PROVIDERS = Object.freeze([
  Object.freeze({
    id: "acme",
    name: "Acme",
    organization: "acme-org",
    organizationId: 1001,
  }),
  Object.freeze({
    id: "rival",
    name: "Rival",
    organization: "rival-org",
    organizationId: 2002,
  }),
]);

const ACME_REPO = "github.com/acme-org/toolkit-skills";
const ACME_RENAMED_REPO = "github.com/acme-org/renamed-toolkit";
const RIVAL_REPO = "github.com/rival-org/toolkit-skills";
const SHARED_SKILL_NAME = "pdf-check";
const SHARED_FOLDER = "skills/pdf-check";

function foundOwner(fullName, owner, ownerId) {
  return {
    status: "found",
    fullName,
    owner,
    ownerId,
    ownerKind: "organization",
  };
}

function makeFixtureLookUp(records) {
  const calls = [];
  const lookUp = async (repo) => {
    calls.push(repo);
    return records[repo] ?? { status: "not-found" };
  };
  return { lookUp, calls };
}

function buildListings({ agreeingSource, conflictingSource, thirdSource }) {
  return [
    {
      source: agreeingSource,
      name: SHARED_SKILL_NAME,
      listingUrl: `https://${agreeingSource}.example/${SHARED_SKILL_NAME}`,
      repo: ACME_REPO,
      path: SHARED_FOLDER,
      provider: "Acme",
      official: { basis: "directory badge" },
    },
    {
      source: conflictingSource,
      name: SHARED_SKILL_NAME,
      listingUrl: `https://${conflictingSource}.example/${SHARED_SKILL_NAME}`,
      repo: ACME_REPO,
      path: SHARED_FOLDER,
      provider: "Rival",
      official: { basis: "listed by provider" },
    },
    {
      source: thirdSource,
      name: SHARED_SKILL_NAME,
      listingUrl: `https://${thirdSource}.example/${SHARED_SKILL_NAME}`,
      repo: ACME_REPO,
      path: SHARED_FOLDER,
      provider: "Other Labs",
      official: { basis: "manual marker" },
    },
    {
      source: "m-namesake",
      name: SHARED_SKILL_NAME,
      listingUrl: `https://m-namesake.example/${SHARED_SKILL_NAME}`,
      repo: RIVAL_REPO,
      path: SHARED_FOLDER,
      provider: "Rival",
      official: { basis: "rival catalog" },
    },
  ];
}

function snapshotPerSiteEvidence(mergedGroup) {
  return mergedGroup.listings.map((item) => ({
    source: item.source,
    provider: item.provider,
    official: item.official,
    repo: item.repo,
    path: item.path,
  }));
}

async function resolveGroupClaims(mergedGroup, lookUp) {
  const bySource = new Map();
  for (const item of mergedGroup.listings) {
    bySource.set(
      item.source,
      await resolvePublisher(item, lookUp, FIXTURE_PROVIDERS),
    );
  }
  return bySource;
}

test("preserves per-site publisher evidence across listing merge and ranking swap", async (t) => {
  const ownership = {
    [ACME_REPO]: foundOwner("acme-org/toolkit-skills", "acme-org", 1001),
    [RIVAL_REPO]: foundOwner("rival-org/toolkit-skills", "rival-org", 2002),
  };

  let beforeGroup;
  let beforeClaims;
  let beforeConsensus;

  await t.test("agreeing listing ranks first", async () => {
    const merged = mergeListings(
      buildListings({
        agreeingSource: "a-agreeing",
        conflictingSource: "b-conflicting",
        thirdSource: "c-other",
      }),
    );

    assert.equal(merged.length, 2);
    beforeGroup = merged.find((group) => group.origin?.repo === ACME_REPO);
    const namesake = merged.find((group) => group.origin?.repo === RIVAL_REPO);
    assert.ok(beforeGroup);
    assert.ok(namesake);

    assert.deepEqual(beforeGroup.origin, {
      repo: ACME_REPO,
      path: SHARED_FOLDER,
    });
    assert.equal(beforeGroup.listings.length, 3);
    assert.equal(beforeGroup.listings[0].source, "a-agreeing");
    assert.deepEqual(beforeGroup.foundOn, [
      "a-agreeing",
      "b-conflicting",
      "c-other",
    ]);

    assert.deepEqual(snapshotPerSiteEvidence(beforeGroup), [
      {
        source: "a-agreeing",
        provider: "Acme",
        official: { basis: "directory badge" },
        repo: ACME_REPO,
        path: SHARED_FOLDER,
      },
      {
        source: "b-conflicting",
        provider: "Rival",
        official: { basis: "listed by provider" },
        repo: ACME_REPO,
        path: SHARED_FOLDER,
      },
      {
        source: "c-other",
        provider: "Other Labs",
        official: { basis: "manual marker" },
        repo: ACME_REPO,
        path: SHARED_FOLDER,
      },
    ]);

    const { lookUp, calls } = makeFixtureLookUp(ownership);
    beforeClaims = await resolveGroupClaims(beforeGroup, lookUp);
    beforeConsensus = await comparePublisherListings(
      beforeGroup.origin.repo,
      beforeGroup.listings,
      lookUp,
      FIXTURE_PROVIDERS,
    );
    const namesakeVerdict = await resolvePublisher(
      namesake.listings[0],
      lookUp,
      FIXTURE_PROVIDERS,
    );

    assert.equal(beforeClaims.get("a-agreeing").status, "official");
    assert.equal(beforeClaims.get("a-agreeing").provider.id, "acme");
    assert.equal(beforeClaims.get("a-agreeing").movedFrom, null);

    assert.equal(beforeClaims.get("b-conflicting").status, "unofficial");
    assert.equal(beforeClaims.get("b-conflicting").organization, "acme-org");
    assert.match(beforeClaims.get("b-conflicting").reason, /Rival/);

    assert.equal(beforeClaims.get("c-other").status, "unofficial");
    assert.equal(beforeClaims.get("c-other").organization, "acme-org");
    assert.match(beforeClaims.get("c-other").reason, /Other Labs/);

    assert.deepEqual(beforeConsensus.verifiedOwner, {
      status: "official",
      providerId: "acme",
      providerName: "Acme",
      repository: ACME_REPO,
    });
    assert.deepEqual(
      beforeConsensus.listings.map(({ source, comparison, verdict }) => ({
        source,
        comparison,
        status: verdict.status,
      })),
      [
        { source: "a-agreeing", comparison: "agrees", status: "official" },
        {
          source: "b-conflicting",
          comparison: "disagrees",
          status: "unofficial",
        },
        { source: "c-other", comparison: "disagrees", status: "unofficial" },
      ],
    );

    assert.equal(namesake.listings.length, 1);
    assert.deepEqual(namesakeVerdict, {
      status: "official",
      provider: {
        id: "rival",
        name: "Rival",
        organization: "rival-org",
        organizationId: 2002,
      },
      repository: RIVAL_REPO,
      movedFrom: null,
    });
    assert.ok(calls.every((repo) => repo === ACME_REPO || repo === RIVAL_REPO));
  });

  await t.test(
    "conflicting listing ranking first preserves identical verdicts and cannot establish official status",
    async () => {
      const merged = mergeListings(
        buildListings({
          agreeingSource: "z-agreeing",
          conflictingSource: "a-conflicting",
          thirdSource: "b-other",
        }),
      );

      assert.equal(merged.length, 2);
      const afterGroup = merged.find(
        (group) => group.origin?.repo === ACME_REPO,
      );
      const namesake = merged.find(
        (group) => group.origin?.repo === RIVAL_REPO,
      );
      assert.ok(afterGroup);
      assert.ok(namesake);

      assert.equal(afterGroup.listings[0].source, "a-conflicting");
      assert.equal(afterGroup.listings[0].provider, "Rival");
      assert.deepEqual(afterGroup.listings[0].official, {
        basis: "listed by provider",
      });
      assert.deepEqual(afterGroup.origin, beforeGroup.origin);

      const { lookUp } = makeFixtureLookUp(ownership);
      const afterClaims = await resolveGroupClaims(afterGroup, lookUp);
      const afterConsensus = await comparePublisherListings(
        afterGroup.origin.repo,
        afterGroup.listings,
        lookUp,
        FIXTURE_PROVIDERS,
      );
      const namesakeVerdict = await resolvePublisher(
        namesake.listings[0],
        lookUp,
        FIXTURE_PROVIDERS,
      );

      assert.deepEqual(
        afterClaims.get("a-conflicting"),
        beforeClaims.get("b-conflicting"),
      );
      assert.deepEqual(afterClaims.get("b-other"), beforeClaims.get("c-other"));
      assert.deepEqual(
        afterClaims.get("z-agreeing"),
        beforeClaims.get("a-agreeing"),
      );
      assert.equal(afterClaims.get("a-conflicting").status, "unofficial");

      assert.deepEqual(afterConsensus.verifiedOwner, {
        status: "official",
        providerId: "acme",
        providerName: "Acme",
        repository: ACME_REPO,
      });
      assert.deepEqual(
        afterConsensus.listings.map(({ source, comparison, verdict }) => ({
          source,
          comparison,
          status: verdict.status,
        })),
        [
          {
            source: "a-conflicting",
            comparison: "disagrees",
            status: "unofficial",
          },
          { source: "b-other", comparison: "disagrees", status: "unofficial" },
          { source: "z-agreeing", comparison: "agrees", status: "official" },
        ],
      );

      assert.deepEqual(namesakeVerdict, {
        status: "official",
        provider: {
          id: "rival",
          name: "Rival",
          organization: "rival-org",
          organizationId: 2002,
        },
        repository: RIVAL_REPO,
        movedFrom: null,
      });
    },
  );
});

test("tracks repository rename and later absence of ownership evidence without leaking official status", async (t) => {
  const merged = mergeListings(
    buildListings({
      agreeingSource: "z-agreeing",
      conflictingSource: "a-conflicting",
      thirdSource: "b-other",
    }),
  );
  const acmeGroup = merged.find((group) => group.origin?.repo === ACME_REPO);
  const namesakeGroup = merged.find(
    (group) => group.origin?.repo === RIVAL_REPO,
  );
  assert.ok(acmeGroup);
  assert.ok(namesakeGroup);

  await t.test("repository rename within same organization", async () => {
    const { lookUp } = makeFixtureLookUp({
      [ACME_REPO]: foundOwner("acme-org/renamed-toolkit", "acme-org", 1001),
      [ACME_RENAMED_REPO]: foundOwner(
        "acme-org/renamed-toolkit",
        "acme-org",
        1001,
      ),
      [RIVAL_REPO]: foundOwner("rival-org/toolkit-skills", "rival-org", 2002),
    });

    const claims = await resolveGroupClaims(acmeGroup, lookUp);
    const consensus = await comparePublisherListings(
      acmeGroup.origin.repo,
      acmeGroup.listings,
      lookUp,
      FIXTURE_PROVIDERS,
    );
    const namesakeVerdict = await resolvePublisher(
      namesakeGroup.listings[0],
      lookUp,
      FIXTURE_PROVIDERS,
    );

    assert.deepEqual(claims.get("z-agreeing"), {
      status: "official",
      provider: {
        id: "acme",
        name: "Acme",
        organization: "acme-org",
        organizationId: 1001,
      },
      repository: ACME_RENAMED_REPO,
      movedFrom: ACME_REPO,
    });
    assert.equal(claims.get("a-conflicting").status, "unofficial");
    assert.equal(claims.get("a-conflicting").repository, ACME_RENAMED_REPO);
    assert.equal(claims.get("a-conflicting").movedFrom, ACME_REPO);
    assert.equal(claims.get("b-other").status, "unofficial");
    assert.equal(claims.get("b-other").repository, ACME_RENAMED_REPO);
    assert.equal(claims.get("b-other").movedFrom, ACME_REPO);

    assert.deepEqual(consensus.verifiedOwner, {
      status: "official",
      providerId: "acme",
      providerName: "Acme",
      repository: ACME_RENAMED_REPO,
    });
    assert.deepEqual(
      consensus.listings.map(({ source, comparison, officialMarker }) => ({
        source,
        comparison,
        officialMarker,
      })),
      [
        {
          source: "a-conflicting",
          comparison: "disagrees",
          officialMarker: { basis: "listed by provider" },
        },
        {
          source: "b-other",
          comparison: "disagrees",
          officialMarker: { basis: "manual marker" },
        },
        {
          source: "z-agreeing",
          comparison: "agrees",
          officialMarker: { basis: "directory badge" },
        },
      ],
    );

    assert.deepEqual(namesakeVerdict, {
      status: "official",
      provider: {
        id: "rival",
        name: "Rival",
        organization: "rival-org",
        organizationId: 2002,
      },
      repository: RIVAL_REPO,
      movedFrom: null,
    });
  });

  await t.test("later absence of ownership evidence (not-found)", async () => {
    const { lookUp } = makeFixtureLookUp({
      [RIVAL_REPO]: foundOwner("rival-org/toolkit-skills", "rival-org", 2002),
    });

    const claims = await resolveGroupClaims(acmeGroup, lookUp);
    const consensus = await comparePublisherListings(
      acmeGroup.origin.repo,
      acmeGroup.listings,
      lookUp,
      FIXTURE_PROVIDERS,
    );
    const namesakeVerdict = await resolvePublisher(
      namesakeGroup.listings[0],
      lookUp,
      FIXTURE_PROVIDERS,
    );

    assert.equal(consensus.verifiedOwner.status, "unknown");
    for (const item of acmeGroup.listings) {
      assert.deepEqual(claims.get(item.source), {
        status: "unknown",
        reason: "Repository was not found.",
      });
    }
    assert.deepEqual(
      consensus.listings.map(({ source, comparison, verdict }) => ({
        source,
        comparison,
        status: verdict.status,
      })),
      [
        { source: "a-conflicting", comparison: "unknown", status: "unknown" },
        { source: "b-other", comparison: "unknown", status: "unknown" },
        { source: "z-agreeing", comparison: "unknown", status: "unknown" },
      ],
    );
    assert.deepEqual(namesakeVerdict, {
      status: "official",
      provider: {
        id: "rival",
        name: "Rival",
        organization: "rival-org",
        organizationId: 2002,
      },
      repository: RIVAL_REPO,
      movedFrom: null,
    });
  });

  await t.test(
    "later absence of ownership evidence (unavailable)",
    async () => {
      const { lookUp } = makeFixtureLookUp({
        [ACME_REPO]: { status: "unavailable" },
        [RIVAL_REPO]: foundOwner("rival-org/toolkit-skills", "rival-org", 2002),
      });

      const consensus = await comparePublisherListings(
        acmeGroup.origin.repo,
        acmeGroup.listings,
        lookUp,
        FIXTURE_PROVIDERS,
      );
      const namesakeVerdict = await resolvePublisher(
        namesakeGroup.listings[0],
        lookUp,
        FIXTURE_PROVIDERS,
      );

      assert.equal(consensus.verifiedOwner.status, "unknown");
      assert.deepEqual(
        consensus.listings.map(
          ({ source, comparison, verdict, officialMarker }) => ({
            source,
            comparison,
            status: verdict.status,
            officialMarker,
          }),
        ),
        [
          {
            source: "a-conflicting",
            comparison: "unknown",
            status: "unknown",
            officialMarker: { basis: "listed by provider" },
          },
          {
            source: "b-other",
            comparison: "unknown",
            status: "unknown",
            officialMarker: { basis: "manual marker" },
          },
          {
            source: "z-agreeing",
            comparison: "unknown",
            status: "unknown",
            officialMarker: { basis: "directory badge" },
          },
        ],
      );
      assert.deepEqual(namesakeVerdict, {
        status: "official",
        provider: {
          id: "rival",
          name: "Rival",
          organization: "rival-org",
          organizationId: 2002,
        },
        repository: RIVAL_REPO,
        movedFrom: null,
      });
    },
  );
});
