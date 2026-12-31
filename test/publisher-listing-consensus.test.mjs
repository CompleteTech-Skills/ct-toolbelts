import test from "node:test";
import assert from "node:assert/strict";
import { comparePublisherListings } from "../packages/core/src/publisher-listing-consensus.ts";

const owner = (
  organization,
  organizationId,
  repo = `${organization}/skills`,
) => ({
  status: "found",
  fullName: repo,
  owner: organization,
  ownerId: organizationId,
  ownerKind: "organization",
});

const listing = (source, repo, extra = {}) => ({
  source,
  repo: `github.com/${repo}`,
  listingUrl: `https://${source}.example/${source}-listing`,
  ...extra,
});

const lookUp = (observations) => async (repo) => {
  const result = observations[repo];
  if (result instanceof Error) throw result;
  return result ?? { status: "not-found" };
};

const providers = [
  {
    id: "anthropic",
    name: "Anthropic",
    organization: "anthropics",
    organizationId: 76263028,
  },
  {
    id: "openai",
    name: "OpenAI",
    organization: "openai",
    organizationId: 14957082,
  },
];

const verifiedRepo = "github.com/anthropics/skills";
const verified = owner("anthropics", 76263028, "anthropics/skills");

test("compares each original listing with verified owner evidence, independent of order", async () => {
  const listings = [
    listing("alpha", "anthropics/skills", {
      provider: "Anthropic",
      official: { basis: "site verified" },
    }),
    listing("beta", "anthropics/skills", { provider: "anthropic" }),
    listing("gamma", "anthropics/skills"),
  ];
  const lookup = lookUp({ [verifiedRepo]: verified });
  const forward = await comparePublisherListings(
    verifiedRepo,
    listings,
    lookup,
    providers,
  );
  const reverse = await comparePublisherListings(
    verifiedRepo,
    [...listings].reverse(),
    lookup,
    providers,
  );

  assert.deepEqual(forward, reverse);
  assert.deepEqual(forward.verifiedOwner, {
    status: "official",
    providerId: "anthropic",
    providerName: "Anthropic",
    repository: verifiedRepo,
  });
  assert.deepEqual(
    forward.listings.map(({ source, comparison, officialMarker }) => ({
      source,
      comparison,
      officialMarker,
    })),
    [
      {
        source: "alpha",
        comparison: "agrees",
        officialMarker: { basis: "site verified" },
      },
      { source: "beta", comparison: "agrees", officialMarker: null },
      { source: "gamma", comparison: "agrees", officialMarker: null },
    ],
  );
});

test("orders same-source listings without URLs independently of input order", async () => {
  const listings = [
    listing("alpha", "openai/skills", { listingUrl: undefined }),
    listing("alpha", "anthropics/skills", { listingUrl: undefined }),
  ];
  const lookup = lookUp({
    [verifiedRepo]: verified,
    "github.com/openai/skills": owner("openai", 14957082, "openai/skills"),
  });
  const forward = await comparePublisherListings(
    verifiedRepo,
    listings,
    lookup,
    providers,
  );
  const reverse = await comparePublisherListings(
    verifiedRepo,
    [...listings].reverse(),
    lookup,
    providers,
  );

  assert.deepEqual(forward, reverse);
  assert.deepEqual(
    forward.listings.map(({ verdict }) => verdict.repository),
    ["github.com/anthropics/skills", "github.com/openai/skills"],
  );
});

test("reports conflicting provider claims as disagreement and does not transfer an official marker", async () => {
  const result = await comparePublisherListings(
    verifiedRepo,
    [
      listing("claims-openai", "anthropics/skills", {
        provider: "openai",
        official: { basis: "listed by provider" },
      }),
      listing("owned-by-openai", "openai/skills", { provider: "anthropic" }),
    ],
    lookUp({
      [verifiedRepo]: verified,
      "github.com/openai/skills": owner("openai", 14957082, "openai/skills"),
    }),
    providers,
  );

  assert.deepEqual(
    result.listings.map(({ source, comparison, verdict, officialMarker }) => ({
      source,
      comparison,
      verdict: verdict.status,
      officialMarker,
    })),
    [
      {
        source: "claims-openai",
        comparison: "disagrees",
        verdict: "unofficial",
        officialMarker: { basis: "listed by provider" },
      },
      {
        source: "owned-by-openai",
        comparison: "disagrees",
        verdict: "unofficial",
        officialMarker: null,
      },
    ],
  );
});

test("handles renamed repositories and unavailable lookup as unknown evidence", async () => {
  const renamed = listing("renamed", "anthropics/old-skills", {
    provider: "anthropic",
  });
  const unavailable = listing("offline", "anthropics/private-skills", {
    official: { basis: "catalog badge" },
  });
  const result = await comparePublisherListings(
    verifiedRepo,
    [renamed, unavailable],
    lookUp({
      [verifiedRepo]: verified,
      "github.com/anthropics/old-skills": owner(
        "anthropics",
        76263028,
        "anthropics/skills",
      ),
      "github.com/anthropics/private-skills": { status: "unavailable" },
    }),
    providers,
  );

  assert.deepEqual(
    result.listings.map(({ source, comparison, verdict, officialMarker }) => ({
      source,
      comparison,
      verdict,
      officialMarker,
    })),
    [
      {
        source: "offline",
        comparison: "unknown",
        verdict: {
          status: "unknown",
          reason: "Repository lookup is unavailable.",
        },
        officialMarker: { basis: "catalog badge" },
      },
      {
        source: "renamed",
        comparison: "agrees",
        verdict: {
          status: "official",
          provider: {
            id: "anthropic",
            name: "Anthropic",
            organization: "anthropics",
            organizationId: 76263028,
          },
          repository: verifiedRepo,
          movedFrom: "github.com/anthropics/old-skills",
        },
        officialMarker: null,
      },
    ],
  );
});

test("keeps every listing unknown when verified owner lookup is unavailable", async () => {
  const result = await comparePublisherListings(
    verifiedRepo,
    [
      listing("alpha", "anthropics/skills"),
      listing("beta", "anthropics/skills"),
    ],
    lookUp({ [verifiedRepo]: { status: "unavailable" } }),
    providers,
  );
  assert.equal(result.verifiedOwner.status, "unknown");
  assert.deepEqual(
    result.listings.map(({ comparison }) => comparison),
    ["unknown", "unknown"],
  );
});
