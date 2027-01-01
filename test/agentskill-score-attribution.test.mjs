import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SHARED_NAME = "score-check";
const SHARED_REPO = "github.com/example-org/shared-skills";
const OTHER_REPO = "github.com/other-org/other-skills";
const REQUEST_URL = "https://agentskill.sh/api/skills?q=score-check&limit=10";

const alphaItem = {
  slug: "example-org/score-check-alpha",
  name: SHARED_NAME,
  owner: "example-org",
  description: "First folder in shared repository.",
  githubOwner: "example-org",
  githubRepo: "shared-skills",
  githubPath: "skills/alpha/SKILL.md",
  securityScore: 0,
  installCount: 100,
  githubStars: 42,
};

const betaItem = {
  slug: "example-org/score-check-beta",
  name: SHARED_NAME,
  owner: "example-org",
  description: "Second folder in shared repository.",
  githubOwner: "example-org",
  githubRepo: "shared-skills",
  githubPath: "skills/beta/SKILL.md",
  securityScore: 100,
  installCount: 42,
  githubStars: 0,
};

const otherItem = {
  slug: "other-org/score-check",
  name: SHARED_NAME,
  owner: "other-org",
  description:
    "Same skill name in another repository without a security score.",
  githubOwner: "other-org",
  githubRepo: "other-skills",
  githubPath: "skills/score-check/SKILL.md",
  installCount: 0,
  githubStars: 100,
};

const secondaryAlphaListing = {
  source: "skills.sh",
  name: SHARED_NAME,
  listingUrl: "https://skills.sh/example-org/shared-skills/alpha",
  repo: SHARED_REPO,
  path: "skills/alpha",
  scores: [
    { label: "installs", value: 100 },
    { label: "rating", value: 42, max: 100 },
  ],
};

function makeSavedExchange(data) {
  return {
    exchanges: [
      {
        request: {
          method: "GET",
          url: REQUEST_URL,
          auth: "none",
        },
        response: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: {
            data,
            total: data.length,
            hasMore: false,
            totalExact: true,
          },
        },
      },
    ],
  };
}

async function runSearchAndMerge(items, extras) {
  const fetch = createReplayFetch(makeSavedExchange(items));
  const connector = createAgentskillShConnector({ fetch, now: () => 1234 });
  const search = await connector.search({ text: SHARED_NAME, limit: 10 });
  assert.equal(search.ok, true);
  assert.equal(search.dropped, 0);
  assert.equal(search.more, false);
  assert.deepEqual(search.total, { count: items.length, exact: true });
  return {
    search,
    merged: mergeListings([...extras, ...search.results]),
  };
}

function findGroup(merged, repo, path) {
  const matches = merged.filter(
    (group) => group.origin?.repo === repo && group.origin?.path === path,
  );
  assert.equal(matches.length, 1, `expected one group for ${repo}#${path}`);
  return matches[0];
}

test("agentskill.sh overlapping numeric evidence stays attributed across a mixed page and merge", async () => {
  const forward = await runSearchAndMerge(
    [alphaItem, betaItem, otherItem],
    [secondaryAlphaListing],
  );
  assert.equal(forward.search.results.length, 3);
  assert.equal(forward.merged.length, 3);

  const ids = forward.merged.map((group) => group.id);
  assert.equal(new Set(ids).size, 3);
  assert.ok(forward.merged.every((group) => group.name === SHARED_NAME));

  const alphaGroup = findGroup(forward.merged, SHARED_REPO, "skills/alpha");
  assert.deepEqual(alphaGroup.foundOn, ["agentskill.sh", "skills.sh"]);
  assert.equal(alphaGroup.listings.length, 2);

  const alphaAgentskill = alphaGroup.listings.find(
    (item) => item.source === "agentskill.sh",
  );
  const alphaSecondary = alphaGroup.listings.find(
    (item) => item.source === "skills.sh",
  );
  assert.ok(alphaAgentskill && alphaSecondary);
  assert.equal(
    alphaAgentskill.listingUrl,
    "https://agentskill.sh/example-org/score-check-alpha",
  );
  assert.deepEqual(alphaAgentskill.scores, [
    { label: "agentskill.sh security score", value: 0, max: 100 },
    { label: "installCount", value: 100 },
    { label: "githubStars", value: 42 },
  ]);
  assert.equal(alphaSecondary.listingUrl, secondaryAlphaListing.listingUrl);
  assert.deepEqual(alphaSecondary.scores, [
    { label: "installs", value: 100 },
    { label: "rating", value: 42, max: 100 },
  ]);

  const betaGroup = findGroup(forward.merged, SHARED_REPO, "skills/beta");
  assert.deepEqual(betaGroup.foundOn, ["agentskill.sh"]);
  assert.equal(betaGroup.listings.length, 1);
  assert.equal(
    betaGroup.listings[0].listingUrl,
    "https://agentskill.sh/example-org/score-check-beta",
  );
  assert.deepEqual(betaGroup.listings[0].scores, [
    { label: "agentskill.sh security score", value: 100, max: 100 },
    { label: "installCount", value: 42 },
    { label: "githubStars", value: 0 },
  ]);

  const otherGroup = findGroup(
    forward.merged,
    OTHER_REPO,
    "skills/score-check",
  );
  assert.deepEqual(otherGroup.foundOn, ["agentskill.sh"]);
  assert.equal(otherGroup.listings.length, 1);
  assert.equal(
    otherGroup.listings[0].listingUrl,
    "https://agentskill.sh/other-org/score-check",
  );
  assert.deepEqual(otherGroup.listings[0].scores, [
    { label: "installCount", value: 0 },
    { label: "githubStars", value: 100 },
  ]);
  assert.equal(
    otherGroup.listings[0].scores.some((score) =>
      score.label.includes("security"),
    ),
    false,
  );

  // Reversing the response order must produce identical merged attribution.
  const reversed = await runSearchAndMerge(
    [otherItem, betaItem, alphaItem],
    [],
  );
  const reversedWithSecondary = mergeListings([
    ...reversed.search.results,
    secondaryAlphaListing,
  ]);
  assert.deepEqual(reversedWithSecondary, forward.merged);
});

test("out-of-range and null security scores are omitted without shifting neighboring labels", async () => {
  const belowZero = { ...alphaItem, securityScore: -1 };
  const aboveHundred = { ...betaItem, securityScore: 101 };
  const nullScore = { ...otherItem, securityScore: null };

  const forward = await runSearchAndMerge(
    [belowZero, aboveHundred, nullScore],
    [secondaryAlphaListing],
  );
  const reversed = await runSearchAndMerge(
    [nullScore, aboveHundred, belowZero],
    [secondaryAlphaListing],
  );
  assert.deepEqual(reversed.merged, forward.merged);

  const alphaGroup = findGroup(forward.merged, SHARED_REPO, "skills/alpha");
  const alphaAgentskill = alphaGroup.listings.find(
    (item) => item.source === "agentskill.sh",
  );
  assert.deepEqual(alphaAgentskill.scores, [
    { label: "installCount", value: 100 },
    { label: "githubStars", value: 42 },
  ]);

  const betaGroup = findGroup(forward.merged, SHARED_REPO, "skills/beta");
  assert.deepEqual(betaGroup.listings[0].scores, [
    { label: "installCount", value: 42 },
    { label: "githubStars", value: 0 },
  ]);

  const otherGroup = findGroup(
    forward.merged,
    OTHER_REPO,
    "skills/score-check",
  );
  assert.deepEqual(otherGroup.listings[0].scores, [
    { label: "installCount", value: 0 },
    { label: "githubStars", value: 100 },
  ]);
});
