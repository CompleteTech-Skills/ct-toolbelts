import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";

function makeReplayFetch(pages) {
  const calls = [];
  const fetch = async (url, init) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, init });
    const page = parsed.searchParams.get("page") ?? "1";
    const body = pages[page];
    if (!body) {
      throw new Error(`Unexpected replay request for page ${page}`);
    }
    return {
      status: 200,
      headers: { get: () => null },
      text: async () =>
        typeof body === "string" ? body : JSON.stringify(body),
    };
  };
  return { fetch, calls };
}

test("drops a broken middle segment while keeping surrounding score 0 and score 100 listings", async () => {
  const rawPage = [
    "{",
    '  "data": [',
    "    {",
    '      "slug": "example-org/tools/zero-score",',
    '      "name": "Zero Score Skill",',
    '      "githubOwner": "example-org",',
    '      "githubRepo": "skills",',
    '      "securityScore": 0',
    "    },",
    "    {",
    '      "slug": "example-org/broken\\uD800middle/skill",',
    '      "name": "Broken Middle Segment",',
    '      "githubOwner": "example-org",',
    '      "githubRepo": "skills",',
    '      "securityScore": 50',
    "    },",
    "    {",
    '      "slug": "example-org/tools/full-score",',
    '      "name": "Full Score Skill",',
    '      "githubOwner": "example-org",',
    '      "githubRepo": "skills",',
    '      "securityScore": 100',
    "    }",
    "  ],",
    '  "hasMore": true,',
    '  "total": 3,',
    '  "totalExact": true',
    "}",
  ].join("\n");

  const { fetch, calls } = makeReplayFetch({ 1: rawPage });
  const connector = createAgentskillShConnector({ fetch, now: () => 1234 });

  const result = await connector.search({ text: "recovery", limit: 10 });
  assert.equal(calls.length, 1);
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.dropped, 1);
  assert.equal(result.more, true);
  assert.deepEqual(result.total, { count: 3, exact: true });
  assert.deepEqual(
    result.results.map(({ listingUrl, scores }) => ({ listingUrl, scores })),
    [
      {
        listingUrl: "https://agentskill.sh/example-org/tools/zero-score",
        scores: [{ label: "agentskill.sh security score", value: 0, max: 100 }],
      },
      {
        listingUrl: "https://agentskill.sh/example-org/tools/full-score",
        scores: [
          { label: "agentskill.sh security score", value: 100, max: 100 },
        ],
      },
    ],
  );
});

test("replays an all-dropped page followed by a normal page", async () => {
  const { fetch, calls } = makeReplayFetch({
    1: {
      data: [
        {
          slug: "org/bad\uD800end",
          name: "Lone High Surrogate",
          githubOwner: "org",
          githubRepo: "skills",
          securityScore: 40,
        },
        {
          slug: "org/\uDC00start/nested",
          name: "Lone Low Surrogate",
          githubOwner: "org",
          githubRepo: "skills",
          securityScore: 60,
        },
        {
          slug: "org/pair\uD800\uD800split/nested",
          name: "Adjacent High Surrogates",
          githubOwner: "org",
          githubRepo: "skills",
          securityScore: 80,
        },
      ],
      hasMore: true,
      total: 5,
      totalExact: false,
    },
    2: {
      data: [
        {
          slug: "org/sub dir/skill+one",
          name: "Encoded Multi Segment",
          githubOwner: "org",
          githubRepo: "skills",
          securityScore: 0,
        },
        {
          slug: "org/emoji/\uD83D\uDE80-skill",
          name: "Valid Surrogate Pair",
          githubOwner: "org",
          githubRepo: "skills",
          securityScore: 100,
        },
      ],
      hasMore: false,
      total: 5,
      totalExact: false,
    },
  });
  const connector = createAgentskillShConnector({ fetch, now: () => 1234 });

  const page1 = await connector.search({ text: "replay", limit: 3, page: 1 });
  assert.equal(page1.ok, true);
  if (!page1.ok) return;
  assert.deepEqual(page1.results, []);
  assert.equal(page1.dropped, 3);
  assert.equal(page1.more, true);
  assert.deepEqual(page1.total, { count: 5, exact: false });

  const page2 = await connector.search({ text: "replay", limit: 3, page: 2 });
  assert.equal(page2.ok, true);
  if (!page2.ok) return;
  assert.equal(page2.dropped, 0);
  assert.equal(page2.more, false);
  assert.deepEqual(page2.total, { count: 5, exact: false });
  assert.deepEqual(
    page2.results.map(({ listingUrl, scores }) => ({ listingUrl, scores })),
    [
      {
        listingUrl: "https://agentskill.sh/org/sub%20dir/skill%2Bone",
        scores: [{ label: "agentskill.sh security score", value: 0, max: 100 }],
      },
      {
        listingUrl: "https://agentskill.sh/org/emoji/%F0%9F%9A%80-skill",
        scores: [
          { label: "agentskill.sh security score", value: 100, max: 100 },
        ],
      },
    ],
  );

  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.searchParams.has("page"), false);
  assert.equal(calls[1].url.searchParams.get("page"), "2");
});

test("counts unusable rows once while preserving source order and provider filtering", async () => {
  const { fetch } = makeReplayFetch({
    1: {
      data: [
        {
          slug: "alpha-org/group/first",
          name: "First Alpha",
          githubOwner: "alpha-org",
          githubRepo: "skills",
          securityScore: 0,
        },
        {
          slug: "alpha-org/bad\uD800/second",
          name: "Broken Alpha",
          githubOwner: "alpha-org",
          githubRepo: "skills",
          securityScore: 55,
        },
        {
          slug: "beta-org/group/other",
          name: "Other Owner",
          githubOwner: "beta-org",
          githubRepo: "skills",
          securityScore: 70,
        },
        {
          slug: "beta-org/bad\uDC00/other",
          name: "Broken Other Owner",
          githubOwner: "beta-org",
          githubRepo: "skills",
          securityScore: 80,
        },
        {
          slug: "alpha-org/group/third",
          name: "Third Alpha",
          githubOwner: "alpha-org",
          githubRepo: "skills",
          securityScore: 100,
        },
      ],
      hasMore: false,
      total: 5,
      totalExact: true,
    },
  });
  const connector = createAgentskillShConnector({ fetch, now: () => 1234 });

  const result = await connector.search({
    text: "filter",
    owner: "ALPHA-ORG",
    limit: 10,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.dropped, 3);
  assert.equal(result.more, false);
  assert.deepEqual(result.total, { count: 5, exact: true });
  assert.deepEqual(
    result.results.map(({ listingUrl, provider, scores }) => ({
      listingUrl,
      provider,
      scores,
    })),
    [
      {
        listingUrl: "https://agentskill.sh/alpha-org/group/first",
        provider: "alpha-org",
        scores: [{ label: "agentskill.sh security score", value: 0, max: 100 }],
      },
      {
        listingUrl: "https://agentskill.sh/alpha-org/group/third",
        provider: "alpha-org",
        scores: [
          { label: "agentskill.sh security score", value: 100, max: 100 },
        ],
      },
    ],
  );
});
