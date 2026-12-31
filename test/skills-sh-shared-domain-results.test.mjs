import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";

const domains = [
  { name: "Shared", source: "docs.alpha.example", installs: 17 },
  { name: "Domain Two", source: "tools.beta.example", installs: 29 },
];

const githubListings = [
  {
    source: "github",
    name: "Shared",
    listingUrl: "https://github.example/team/shared",
    repo: "github.com/team/shared",
    path: "skills/shared",
    scores: [],
  },
  {
    source: "github",
    name: "Official Skill",
    listingUrl: "https://github.example/vercel-labs/skills/official-skill",
    repo: "github.com/vercel-labs/skills",
    path: "skills/official-skill",
    scores: [],
    official: { basis: "GitHub-backed test fixture" },
  },
];

async function skillsShListings(items) {
  const connector = createSkillsShConnector({
    official: {
      owners: ["docs.alpha.example", "tools.beta.example"],
      repos: ["team/shared", "vercel-labs/skills"],
    },
    loadSearch: async () => async () => items,
  });
  const result = await connector.search({ text: "shared", limit: 10 });
  assert.equal(result.ok, true);
  return result.results;
}

function batch(skills, github = githubListings) {
  return {
    found: [
      { source: "skills.sh", results: skills, more: false },
      { source: "github", results: github, more: false },
    ],
    skipped: [],
  };
}

test("shared skills.sh home keeps bare-domain results distinct through merge and replay", async () => {
  const skills = await skillsShListings(domains);
  assert.deepEqual(
    skills.map(({ name, listingUrl, scores, provider, repo, official }) => ({
      name,
      listingUrl,
      installs: scores[0]?.value,
      provider,
      repo,
      official,
    })),
    [
      {
        name: "Shared",
        listingUrl: "https://skills.sh/",
        installs: 17,
        provider: undefined,
        repo: undefined,
        official: undefined,
      },
      {
        name: "Domain Two",
        listingUrl: "https://skills.sh/",
        installs: 29,
        provider: undefined,
        repo: undefined,
        official: undefined,
      },
    ],
  );

  const forward = new CrossPageListings();
  const first = forward.add(batch(skills));
  assert.equal(first.results.length, 4);
  assert.deepEqual(
    first.results.map(({ name, foundOn }) => [name, foundOn]),
    [
      ["Official Skill", ["github"]],
      ["Shared", ["github"]],
      ["Domain Two", ["skills.sh"]],
      ["Shared", ["skills.sh"]],
    ],
  );
  assert.deepEqual(
    first.results
      .filter((result) =>
        result.listings.some((listing) => listing.source === "skills.sh"),
      )
      .map((result) => result.listings[0].scores[0].value)
      .sort((left, right) => left - right),
    [17, 29],
  );
  const domainResults = first.results.filter((result) =>
    result.listings.some((listing) => listing.source === "skills.sh"),
  );
  for (const result of domainResults) {
    assert.equal(result.origin, null);
    assert.equal(result.listings[0].provider, undefined);
    assert.equal(result.listings[0].repo, undefined);
    assert.equal(result.listings[0].official, undefined);
  }
  assert.deepEqual(
    first.results.find((result) => result.name === "Official Skill").origin,
    { repo: "github.com/vercel-labs/skills", path: "skills/official-skill" },
  );

  const reverse = new CrossPageListings();
  reverse.add({
    found: [{ source: "github", results: githubListings, more: false }],
    skipped: [],
  });
  const reversed = reverse.add({
    found: [{ source: "skills.sh", results: skills, more: false }],
    skipped: [],
  });
  assert.deepEqual(reversed.results, first.results);

  const replayed = forward.add(
    batch(await skillsShListings([...domains].reverse())),
  );
  assert.equal(replayed.results.length, 4);
  assert.deepEqual(replayed.results, first.results);
});
