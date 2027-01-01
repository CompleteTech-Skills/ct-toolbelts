import assert from "node:assert/strict";
import test from "node:test";
import { createAgentskillShConnector } from "../packages/connectors/src/agentskill-sh.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";

function makeUrl(query, limit, page = 1) {
  const url = new URL("https://agentskill.sh/api/skills");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  if (page > 1) url.searchParams.set("page", String(page));
  return url.href;
}

function makeReplay(url, body, status = 200) {
  return createReplayFetch({
    exchanges: [
      {
        request: {
          method: "GET",
          url,
          auth: "none",
        },
        response: {
          status,
          headers: { "content-type": "application/json" },
          body,
        },
      },
    ],
  });
}

function makeConnector(url, body) {
  return createAgentskillShConnector({
    fetch: makeReplay(url, body),
    now: () => 1234,
  });
}

const baseItem = {
  slug: "example-org/doc-helper",
  name: "doc-helper",
  description: "Helps summarize documents.",
  githubOwner: "example-org",
  githubRepo: "example-skills",
  githubPath: "skills/doc-helper/SKILL.md",
  securityScore: 87.5,
  installCount: 120,
  githubStars: 15,
};

test("omits invalid installCount and githubStars separately while keeping valid counts and score", async () => {
  const url = makeUrl("doc", 10);
  const badInstall = {
    ...baseItem,
    slug: "example-org/bad-install",
    name: "bad-install",
    installCount: -3,
    githubStars: 0,
    securityScore: 72.5,
  };
  const fractionalInstall = {
    ...baseItem,
    slug: "example-org/frac-install",
    name: "frac-install",
    installCount: 4.5,
    githubStars: 9,
    securityScore: 60,
  };
  const badStars = {
    ...baseItem,
    slug: "example-org/bad-stars",
    name: "bad-stars",
    installCount: 0,
    githubStars: -1,
    securityScore: 91.25,
  };
  const fractionalStars = {
    ...baseItem,
    slug: "example-org/frac-stars",
    name: "frac-stars",
    installCount: 25,
    githubStars: 2.75,
    securityScore: 0,
  };

  const result = await makeConnector(url, {
    data: [badInstall, fractionalInstall, badStars, fractionalStars],
    total: 4,
    hasMore: false,
    totalExact: true,
  }).search({ text: "doc", limit: 10 });

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.results.length, 4);

  assert.deepEqual(result.results[0].scores, [
    { label: "agentskill.sh security score", value: 72.5, max: 100 },
    { label: "githubStars", value: 0 },
  ]);
  assert.deepEqual(result.results[1].scores, [
    { label: "agentskill.sh security score", value: 60, max: 100 },
    { label: "githubStars", value: 9 },
  ]);
  assert.deepEqual(result.results[2].scores, [
    { label: "agentskill.sh security score", value: 91.25, max: 100 },
    { label: "installCount", value: 0 },
  ]);
  assert.deepEqual(result.results[3].scores, [
    { label: "agentskill.sh security score", value: 0, max: 100 },
    { label: "installCount", value: 25 },
  ]);
});

test("omits both counts when both fail together while preserving security score", async () => {
  const url = makeUrl("both", 10);
  const bothBad = {
    ...baseItem,
    slug: "example-org/both-bad",
    name: "both-bad",
    installCount: -10,
    githubStars: 3.14,
    securityScore: 87.5,
  };
  const bothUnsafe = {
    ...baseItem,
    slug: "example-org/both-unsafe",
    name: "both-unsafe",
    installCount: Number.MAX_SAFE_INTEGER + 1,
    githubStars: 1e20,
    securityScore: 100,
  };
  const bothNonNumeric = {
    ...baseItem,
    slug: "example-org/both-strings",
    name: "both-strings",
    installCount: "42",
    githubStars: null,
    securityScore: 45.2,
  };

  const result = await makeConnector(url, {
    data: [bothBad, bothUnsafe, bothNonNumeric],
    total: 3,
    hasMore: false,
    totalExact: true,
  }).search({ text: "both", limit: 10 });

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.results.length, 3);

  assert.deepEqual(result.results[0].scores, [
    { label: "agentskill.sh security score", value: 87.5, max: 100 },
  ]);
  assert.deepEqual(result.results[1].scores, [
    { label: "agentskill.sh security score", value: 100, max: 100 },
  ]);
  assert.deepEqual(result.results[2].scores, [
    { label: "agentskill.sh security score", value: 45.2, max: 100 },
  ]);
});

test("keeps valid zeroes and MAX_SAFE_INTEGER alongside unchanged fractional score", async () => {
  const url = makeUrl("bounds", 10);
  const zeroes = {
    ...baseItem,
    slug: "example-org/zeroes",
    name: "zeroes",
    installCount: 0,
    githubStars: 0,
    securityScore: 87.5,
  };
  const maxSafe = {
    ...baseItem,
    slug: "example-org/max-safe",
    name: "max-safe",
    installCount: Number.MAX_SAFE_INTEGER,
    githubStars: Number.MAX_SAFE_INTEGER,
    securityScore: 99.9,
  };
  const outOfRangeScore = {
    ...baseItem,
    slug: "example-org/bad-score",
    name: "bad-score",
    installCount: 5,
    githubStars: 12,
    securityScore: 100.1,
  };

  const result = await makeConnector(url, {
    data: [zeroes, maxSafe, outOfRangeScore],
    total: 3,
    hasMore: false,
    totalExact: true,
  }).search({ text: "bounds", limit: 10 });

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.deepEqual(result.results[0].scores, [
    { label: "agentskill.sh security score", value: 87.5, max: 100 },
    { label: "installCount", value: 0 },
    { label: "githubStars", value: 0 },
  ]);
  assert.deepEqual(result.results[1].scores, [
    { label: "agentskill.sh security score", value: 99.9, max: 100 },
    { label: "installCount", value: Number.MAX_SAFE_INTEGER },
    { label: "githubStars", value: Number.MAX_SAFE_INTEGER },
  ]);
  assert.deepEqual(result.results[2].scores, [
    { label: "installCount", value: 5 },
    { label: "githubStars", value: 12 },
  ]);
});

test("keeps metadata separate for two listings with similar names", async () => {
  const url = makeUrl("pdf-helper", 10);
  const first = {
    slug: "example-org/pdf-helper",
    name: "pdf-helper",
    description: "Primary PDF helper.",
    githubOwner: "example-org",
    githubRepo: "pdf-tools",
    githubPath: "skills/pdf-helper/SKILL.md",
    securityScore: 84.5,
    installCount: 250,
    githubStars: -5,
    tags: ["pdf", "summary"],
  };
  const second = {
    slug: "other-org/pdf-helper-v2",
    name: "pdf-helper-v2",
    description: "Alternative PDF helper.",
    githubOwner: "other-org",
    githubRepo: "docs-suite",
    githubPath: "skills/pdf-helper-v2/SKILL.md",
    securityScore: 61.25,
    installCount: 12.5,
    githubStars: 40,
    tags: ["docs"],
  };

  const result = await makeConnector(url, {
    data: [first, second],
    total: 2,
    hasMore: false,
    totalExact: true,
  }).search({ text: "pdf-helper", limit: 10 });

  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.results.length, 2);

  assert.deepEqual(result.results[0], {
    source: "agentskill.sh",
    name: "pdf-helper",
    listingUrl: "https://agentskill.sh/example-org/pdf-helper",
    description: "Primary PDF helper.",
    provider: "example-org",
    repo: "github.com/example-org/pdf-tools",
    path: "skills/pdf-helper",
    scores: [
      { label: "agentskill.sh security score", value: 84.5, max: 100 },
      { label: "installCount", value: 250 },
    ],
    tags: ["pdf", "summary"],
  });

  assert.deepEqual(result.results[1], {
    source: "agentskill.sh",
    name: "pdf-helper-v2",
    listingUrl: "https://agentskill.sh/other-org/pdf-helper-v2",
    description: "Alternative PDF helper.",
    provider: "other-org",
    repo: "github.com/other-org/docs-suite",
    path: "skills/pdf-helper-v2",
    scores: [
      { label: "agentskill.sh security score", value: 61.25, max: 100 },
      { label: "githubStars", value: 40 },
    ],
    tags: ["docs"],
  });
});

test("preserves owner filtering and pagination alongside popularity count filtering", async () => {
  const url = makeUrl("helper", 2, 2);
  const matching = {
    ...baseItem,
    slug: "target-org/helper-two",
    name: "helper-two",
    githubOwner: "target-org",
    githubRepo: "tools",
    githubPath: "skills/helper-two/SKILL.md",
    securityScore: 77.5,
    installCount: 0,
    githubStars: 1.5,
  };
  const nonMatching = {
    ...baseItem,
    slug: "other-org/helper-three",
    name: "helper-three",
    githubOwner: "other-org",
    githubRepo: "other-tools",
    githubPath: "skills/helper-three/SKILL.md",
    securityScore: 50,
    installCount: -2,
    githubStars: 10,
  };

  const result = await makeConnector(url, {
    data: [matching, nonMatching],
    total: 5,
    hasMore: true,
    totalExact: false,
  }).search({ text: "helper", owner: "TARGET-ORG", limit: 2, page: 2 });

  assert.equal(result.ok, true);
  assert.equal(result.more, true);
  assert.deepEqual(result.total, { count: 5, exact: false });
  assert.equal(result.dropped, 1);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].provider, "target-org");
  assert.deepEqual(result.results[0].scores, [
    { label: "agentskill.sh security score", value: 77.5, max: 100 },
    { label: "installCount", value: 0 },
  ]);
});
