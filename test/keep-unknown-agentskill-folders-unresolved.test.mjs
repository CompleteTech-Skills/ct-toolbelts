import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const repo = "github.com/example-org/skills";
const guide = {
  name: "guide",
  githubOwner: "Example-Org",
  githubRepo: "Skills",
};
const query = { text: "guide" };

function connector(data, status = 200) {
  const fetch = createReplayFetch(
    {
      exchanges: [
        {
          request: {
            method: "GET",
            url: "https://agentskill.sh/api/skills?q=guide&limit=10",
            auth: "none",
          },
          response: { status, body: { data } },
        },
      ],
    },
    { mode: "sequential" },
  );
  return createAgentskillShConnector({ fetch, now: () => 0 });
}

test("a scored namesake with an empty path stays separate from root and nested skills", async () => {
  const page = await connector([
    { ...guide, slug: "root", githubPath: "SKILL.md", securityScore: 0 },
    { ...guide, slug: "nested", githubPath: "Skills/Guide/skill.md" },
    {
      ...guide,
      slug: "unknown",
      githubPath: "",
      securityScore: 100,
      installCount: 0,
      githubStars: 7,
    },
  ]).search(query);
  assert.equal(page.ok, true);
  assert.equal(page.dropped, 0);
  const [root, nested, unknown] = page.results;
  assert.equal(root.path, ".");
  assert.equal(nested.path, "Skills/Guide");
  const secondSite = {
    name: "guide",
    source: "skills.sh",
    listingUrl: "https://skills.sh/example-org/skills/guide",
    repo,
    path: ".",
    scores: [{ label: "installs", value: 100 }],
  };
  const groups = mergeListings([...page.results, secondSite]);
  assert.equal(groups.length, 3);
  const rootGroup = groups.find((group) => group.origin?.path === ".");
  const nestedGroup = groups.find(
    (group) => group.origin?.path === "Skills/Guide",
  );
  const unresolved = groups.find((group) => group.origin?.path === undefined);

  assert.deepEqual(rootGroup.listings, [root, secondSite]);
  assert.deepEqual(root.scores, [
    { label: "agentskill.sh security score", value: 0, max: 100 },
  ]);
  assert.deepEqual(resolveMergedSkillOrigin(rootGroup), {
    status: "resolved",
    repo,
    path: ".",
    foundOn: ["agentskill.sh", "skills.sh"],
  });
  assert.deepEqual(nestedGroup.listings, [nested]);
  assert.deepEqual(nested.scores, []);
  assert.deepEqual(resolveMergedSkillOrigin(nestedGroup), {
    status: "resolved",
    repo,
    path: "Skills/Guide",
    foundOn: ["agentskill.sh"],
  });
  assert.deepEqual(unresolved.origin, { repo });
  assert.deepEqual(unresolved.listings, [unknown]);
  assert.deepEqual(unknown, {
    name: "guide",
    source: "agentskill.sh",
    listingUrl: "https://agentskill.sh/unknown",
    provider: "Example-Org",
    repo,
    scores: [
      { label: "agentskill.sh security score", value: 100, max: 100 },
      { label: "installCount", value: 0 },
      { label: "githubStars", value: 7 },
    ],
  });
  assert.deepEqual(resolveMergedSkillOrigin(unresolved), {
    status: "unresolved",
    reason: "no-explicit-folder",
    foundOn: ["agentskill.sh"],
  });
});

test("listings with blank, omitted or incomplete paths retain their scores", async () => {
  const page = await connector([
    { ...guide, slug: "blank", githubPath: " \t ", securityScore: 0 },
    { ...guide, slug: "omitted", securityScore: 100 },
    { ...guide, slug: "null", githubPath: null, securityScore: 12 },
    {
      ...guide,
      slug: "incomplete",
      githubPath: "/SKILL.md",
      securityScore: 31,
    },
    { ...guide, slug: " " },
    { ...guide, slug: "other", githubOwner: "other-org", githubPath: "." },
  ]).search({ ...query, owner: "example-org" });
  assert.equal(page.ok, true);
  assert.equal(page.dropped, 2);
  assert.deepEqual(
    page.results.map((item) => item.scores),
    [0, 100, 12, 31].map((value) => [
      { label: "agentskill.sh security score", value, max: 100 },
    ]),
  );
  for (const item of page.results) {
    assert.equal(item.repo, repo);
    assert.equal(Object.hasOwn(item, "path"), false, item.listingUrl);
  }
  const groups = mergeListings(page.results);
  assert.equal(groups.length, 1);
  assert.deepEqual(resolveMergedSkillOrigin(groups[0]), {
    status: "unresolved",
    reason: "no-explicit-folder",
    foundOn: ["agentskill.sh"],
  });
});

test("a filename without both repository fields cannot establish an origin", async () => {
  const page = await connector([
    {
      name: "guide",
      slug: "no-repo",
      githubOwner: "Example-Org",
      githubPath: "SKILL.md",
      securityScore: 100,
    },
    {
      name: "guide",
      slug: "no-owner",
      githubRepo: "Skills",
      githubPath: "Skills/Guide/SKILL.md",
      securityScore: 0,
    },
  ]).search(query);
  assert.equal(page.ok, true);
  assert.equal(page.dropped, 0);
  assert.deepEqual(
    page.results.map((item) => item.scores[0].value),
    [100, 0],
  );
  const groups = mergeListings(page.results);
  assert.equal(groups.length, 2);
  for (const group of groups) {
    assert.equal(group.origin, null);
    assert.equal(Object.hasOwn(group.listings[0], "path"), false);
    assert.deepEqual(resolveMergedSkillOrigin(group), {
      status: "unresolved",
      reason: "no-original-repository",
      foundOn: ["agentskill.sh"],
    });
  }
});

test("an unavailable agentskill.sh endpoint is skipped as offline", async () => {
  const source = connector(
    [{ ...guide, slug: "guide", githubPath: "SKILL.md" }],
    503,
  );
  const result = await searchAllSources([source], query, { timeLimitMs: 1000 });
  assert.deepEqual(result.found, []);
  assert.deepEqual(result.skipped, [
    {
      source: "agentskill.sh",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
});
