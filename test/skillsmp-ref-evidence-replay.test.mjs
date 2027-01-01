import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

const repo = "github.com/example-org/shared-skills";
const response = {
  success: true,
  data: {
    skills: [
      {
        name: "alpha",
        author: "catalog-curator",
        description: "First skill in a shared repository.",
        skillUrl: "https://skillsmp.com/creators/catalog-curator/shared/alpha",
        githubUrl: "https://github.com/Example-Org/Shared-Skills",
      },
      {
        name: "branch skill",
        author: "catalog-curator",
        description: "Skill in a branch with multiple path components.",
        skillUrl:
          "https://skillsmp.com/creators/catalog-curator/shared/branch-skill",
        githubUrl:
          "https://github.com/Example-Org/Shared-Skills/tree/feature%2Fnew/skills/branch-skill",
      },
      {
        name: "beta",
        author: "catalog-curator",
        description: "Second skill in a shared repository.",
        skillUrl: "https://skillsmp.com/creators/catalog-curator/shared/beta",
        githubUrl:
          "https://github.com/example-org/shared-skills/tree/release/2026/skills/beta",
      },
      {
        name: "gamma",
        author: "example-org",
        description: "Repository owner is not the listing author filter.",
        skillUrl: "https://skillsmp.com/creators/example-org/shared/gamma",
        githubUrl:
          "https://github.com/example-org/shared-skills/tree/main/skills/gamma",
      },
    ],
    pagination: { hasNext: false, total: 4, totalIsExact: true },
  },
};

const replay = {
  exchanges: [
    {
      request: {
        method: "GET",
        url: "https://skillsmp.com/api/v1/skills/search?creator=catalog-curator&limit=10&q=folder%20evidence",
        auth: "none",
      },
      response: { status: 200, body: response },
    },
  ],
};

test("replays SkillsMP repository and tree evidence through merge with attribution intact", async () => {
  const fetch = createReplayFetch(replay, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = createSkillsmpConnector({ fetch, now: () => 0 });
  const result = await connector.search({
    text: "folder evidence",
    owner: "catalog-curator",
    limit: 10,
  });

  assert.equal(result.ok, true);
  assert.deepEqual(
    result.results.map((item) => item.name),
    ["alpha", "branch skill", "beta"],
  );
  assert.equal(result.dropped, 1);
  assert.deepEqual(
    result.results.map(({ repo: itemRepo, refAndPath }) => [
      itemRepo,
      refAndPath,
    ]),
    [
      [repo, undefined],
      [repo, "feature/new/skills/branch-skill"],
      [repo, "release/2026/skills/beta"],
    ],
  );
  assert.ok(
    result.results.every((item) => item.provider === "catalog-curator"),
  );
  fetch.assertComplete();

  const explicitAlpha = {
    source: "skills.sh",
    name: "alpha",
    listingUrl: "https://skills.sh/alpha",
    repo,
    path: "skills/alpha",
  };
  const explicitBranchSkill = {
    source: "skills-directory",
    name: "branch skill",
    listingUrl: "https://directory.example/branch-skill",
    repo,
    path: "skills/branch-skill",
  };
  const explicitBeta = {
    source: "agentskill.sh",
    name: "beta",
    listingUrl: "https://agentskill.sh/beta",
    repo,
    path: "skills/beta",
  };
  const merged = mergeListings([
    ...result.results,
    explicitAlpha,
    explicitBranchSkill,
    explicitBeta,
  ]);

  const groupFor = (source) =>
    merged.find((group) => group.foundOn.includes(source));
  const alphaGroup = merged.find((group) => group.name === "alpha");
  assert.deepEqual(alphaGroup.foundOn, ["skills.sh", "skillsmp"]);
  assert.deepEqual(alphaGroup.origin, {
    repo,
    path: "skills/alpha",
  });
  assert.deepEqual(groupFor("skills-directory").foundOn, [
    "skills-directory",
    "skillsmp",
  ]);
  assert.deepEqual(groupFor("skills-directory").origin, {
    repo,
    path: "skills/branch-skill",
  });
  assert.deepEqual(groupFor("agentskill.sh").foundOn, [
    "agentskill.sh",
    "skillsmp",
  ]);
  assert.deepEqual(groupFor("agentskill.sh").origin, {
    repo,
    path: "skills/beta",
  });
  assert.equal(merged.length, 3);
});

test("does not resolve an ambiguous refAndPath from its text alone", async () => {
  const ambiguousResponse = {
    success: true,
    data: {
      skills: [
        {
          name: "shared",
          author: "catalog-curator",
          skillUrl: "https://skillsmp.com/creators/catalog-curator/shared/one",
          githubUrl:
            "https://github.com/example-org/shared-skills/tree/feature%2Fwork/tools/skills/shared",
        },
      ],
      pagination: { hasNext: false },
    },
  };
  const input = {
    exchanges: [
      {
        request: {
          method: "GET",
          url: "https://skillsmp.com/api/v1/skills/search?limit=10&q=ambiguous",
          auth: "none",
        },
        response: { status: 200, body: ambiguousResponse },
      },
    ],
  };
  const result = await createSkillsmpConnector({
    fetch: createReplayFetch(input),
    now: () => 0,
  }).search({ text: "ambiguous", limit: 10 });
  assert.equal(result.ok, true);
  assert.equal(
    result.results[0].refAndPath,
    "feature/work/tools/skills/shared",
  );

  const merged = mergeListings([
    ...result.results,
    {
      source: "skills.sh",
      name: "shared",
      listingUrl: "https://skills.sh/shared-one",
      repo,
      path: "tools/skills/shared",
    },
    {
      source: "skills-directory",
      name: "shared",
      listingUrl: "https://directory.example/shared-two",
      repo,
      path: "skills/shared",
    },
  ]);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.find((group) => group.foundOn.includes("skillsmp")).foundOn,
    ["skillsmp"],
  );
});
