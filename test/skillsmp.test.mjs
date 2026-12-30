import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";

const fixtureUrl = new URL("./fixtures/sources/skillsmp.json", import.meta.url);
const savedFixture = JSON.parse(await readFile(fixtureUrl, "utf8"));
const fixedNow = () => Date.UTC(2026, 11, 29, 12, 0, 0);

const fakeResponse = (status, body, headers = {}) => ({
  status,
  headers: {
    get: (name) => headers[name.toLowerCase()] ?? null,
  },
  text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
});

test("replays saved SkillsMP search fixture and maps fields without official or version", async () => {
  const fetch = createReplayFetch(savedFixture);
  const connector = createSkillsmpConnector({ fetch, now: fixedNow });
  assert.equal(connector.source, "skillsmp");

  const result = await connector.search({ text: "pdf", limit: 5 });
  assert.deepEqual(result, {
    ok: true,
    more: true,
    total: { count: 6, exact: false },
    dropped: 0,
    results: [
      {
        source: "skillsmp",
        name: "example-skill-1",
        description:
          "Made-up description of a skill that works with PDF files.",
        provider: "example-org-1",
        listingUrl:
          "https://skillsmp.com/creators/example-org-1/example-skills/skills-example-skill-1",
        repo: "github.com/example-org-1/example-skills",
        refAndPath: "main/skills/example-skill-1",
        scores: [{ label: "GitHub stars", value: 10 }],
      },
      {
        source: "skillsmp",
        name: "example-skill-2",
        description:
          "Made-up description of a skill that works with PDF files.",
        provider: "example-org-1",
        listingUrl:
          "https://skillsmp.com/creators/example-org-1/example-skills/skills-example-skill-2",
        repo: "github.com/example-org-1/example-skills",
        refAndPath: "main/skills/example-skill-2",
        scores: [{ label: "GitHub stars", value: 20 }],
      },
      {
        source: "skillsmp",
        name: "example-skill-3",
        description:
          "Made-up description of a skill that works with PDF files.",
        provider: "example-org-2",
        listingUrl:
          "https://skillsmp.com/creators/example-org-2/example-skills/skills-example-skill-3",
        repo: "github.com/example-org-2/example-skills",
        refAndPath: "main/skills/example-skill-3",
        scores: [{ label: "GitHub stars", value: 30 }],
      },
    ],
  });
  for (const item of result.results) {
    assert.equal(Object.hasOwn(item, "path"), false);
    assert.equal(Object.hasOwn(item, "commit"), false);
    assert.equal(Object.hasOwn(item, "official"), false);
    assert.equal(Object.hasOwn(item, "sourceVersion"), false);
  }
});

test("replays saved SkillsMP search by exact GitHub login", async () => {
  const fetch = createReplayFetch(savedFixture);
  const connector = createSkillsmpConnector({ fetch, now: fixedNow });

  const result = await connector.search({
    text: "pdf",
    owner: "example-org-3",
    limit: 3,
  });
  assert.deepEqual(result, {
    ok: true,
    more: true,
    total: { count: 4, exact: false },
    dropped: 0,
    results: [
      {
        source: "skillsmp",
        name: "example-skill-4",
        description:
          "Made-up description of a skill that works with PDF files.",
        provider: "example-org-3",
        listingUrl:
          "https://skillsmp.com/creators/example-org-3/example-skills/skills-example-skill-4",
        repo: "github.com/example-org-3/example-skills",
        refAndPath: "main/skills/example-skill-4",
        scores: [{ label: "GitHub stars", value: 40 }],
      },
    ],
  });
});

test("sends Authorization Bearer header only when apiKey is provided and never leaks it", async () => {
  const secretKey = "synthetic-test-key-value";
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return fakeResponse(200, {
      success: true,
      data: {
        skills: [],
        pagination: { hasNext: false, total: 0, totalIsExact: true },
      },
    });
  };

  const anon = createSkillsmpConnector({ fetch, now: fixedNow });
  await anon.search({ text: "pdf", limit: 10, page: 1 });
  assert.equal(calls.length, 1);
  assert.equal(Object.hasOwn(calls[0].init.headers, "Authorization"), false);
  assert.equal(new URL(calls[0].url).searchParams.has("page"), false);

  const keyed = createSkillsmpConnector({
    fetch,
    now: fixedNow,
    apiKey: secretKey,
  });
  const result = await keyed.search({ text: "pdf", limit: 10, page: 2 });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.headers.Authorization, `Bearer ${secretKey}`);
  assert.equal(new URL(calls[1].url).searchParams.get("page"), "2");
  assert.equal(calls[1].url.includes(secretKey), false);
  assert.equal(JSON.stringify(result).includes(secretKey), false);
});

test("refuses blank keys or keys with whitespace or control characters without calling fetch", () => {
  let called = false;
  const fetch = async () => {
    called = true;
    return fakeResponse(200, {});
  };
  for (const badKey of [
    "",
    "   ",
    "bad key",
    "bad\tkey",
    "bad\nkey",
    "bad\rkey",
    "bad\u0000key",
    "bad\u001fkey",
    "bad\u007fkey",
  ]) {
    assert.throws(
      () => createSkillsmpConnector({ fetch, now: fixedNow, apiKey: badKey }),
      (error) => {
        assert.ok(error instanceof RangeError);
        if (badKey.length > 0) {
          assert.equal(error.message.includes(badKey), false);
        }
        return true;
      },
    );
  }
  assert.equal(called, false);
});

test("handles RATE_LIMITED, DAILY_QUOTA_EXCEEDED, and 429 with Retry-After in one request", async () => {
  for (const scenario of [
    {
      name: "RATE_LIMITED",
      status: 429,
      body: { error: { code: "RATE_LIMITED", message: "Too fast" } },
      retryAfter: "30",
      expectedRetryAt: fixedNow() + 30_000,
    },
    {
      name: "DAILY_QUOTA_EXCEEDED",
      status: 403,
      body: { error: { code: "DAILY_QUOTA_EXCEEDED", message: "Quota used" } },
      retryAfter: "120",
      expectedRetryAt: fixedNow() + 120_000,
    },
    {
      name: "HTTP 429 without code",
      status: 429,
      body: {},
      retryAfter: "15",
      expectedRetryAt: fixedNow() + 15_000,
    },
  ]) {
    let calls = 0;
    const secretKey = "synthetic-quota-key";
    const fetch = async () => {
      calls += 1;
      return fakeResponse(scenario.status, scenario.body, {
        "retry-after": scenario.retryAfter,
      });
    };
    const connector = createSkillsmpConnector({
      fetch,
      now: fixedNow,
      apiKey: secretKey,
    });
    const result = await connector.search({ text: "pdf" });
    assert.equal(calls, 1, scenario.name);
    assert.deepEqual(
      result,
      {
        ok: false,
        kind: "limit-reached",
        message: "The source rate limit was reached.",
        retryAt: scenario.expectedRetryAt,
      },
      scenario.name,
    );
    assert.equal(JSON.stringify(result).includes(secretKey), false);
  }
});

test("returns sign-in-needed on 401 without retry or leaking key", async () => {
  let calls = 0;
  const secretKey = "synthetic-unauthorized-key";
  const fetch = async () => {
    calls += 1;
    return fakeResponse(401, { error: { code: "UNAUTHORIZED" } });
  };
  const connector = createSkillsmpConnector({
    fetch,
    now: fixedNow,
    apiKey: secretKey,
  });
  const result = await connector.search({ text: "pdf" });
  assert.equal(calls, 1);
  assert.deepEqual(result, {
    ok: false,
    kind: "sign-in-needed",
    message: "The source requires sign-in.",
  });
  assert.equal(JSON.stringify(result).includes(secretKey), false);
});

test("returns bad-response on 200 without success:true or skills array", async () => {
  for (const body of [
    {},
    { success: false, data: { skills: [] } },
    { success: "true", data: { skills: [] } },
    { success: true, data: {} },
    { success: true, data: { skills: "not-an-array" } },
    { success: true },
    "not valid json",
  ]) {
    let calls = 0;
    const connector = createSkillsmpConnector({
      fetch: async () => {
        calls += 1;
        return fakeResponse(200, body);
      },
      now: fixedNow,
    });
    const result = await connector.search({ text: "pdf" });
    assert.equal(calls, 1);
    assert.deepEqual(result, {
      ok: false,
      kind: "bad-response",
      message: "The source returned an invalid response.",
    });
  }
});

test("filters mismatched author case-insensitively and counts unusable items in dropped", async () => {
  const connector = createSkillsmpConnector({
    fetch: async () =>
      fakeResponse(200, {
        success: true,
        data: {
          skills: [
            {
              name: "kept-skill",
              author: "Example-Org",
              description: "Matches owner ignoring case.",
              skillUrl: "https://skillsmp.com/creators/example-org/repo/kept",
              githubUrl:
                "https://github.com/Example-Org/My-Repo/tree/feat%2Fbranch/skills/my%20skill",
              stars: 12,
            },
            {
              name: "wrong-author",
              author: "other-org",
              skillUrl: "https://skillsmp.com/creators/other-org/repo/wrong",
              stars: 5,
            },
            {
              name: "missing-author",
              skillUrl: "https://skillsmp.com/creators/example-org/repo/noauth",
              stars: 1,
            },
            {
              name: "wrong-host",
              author: "example-org",
              skillUrl: "https://evil.example/creators/example-org/repo/bad",
              stars: 99,
            },
            {
              name: "http-url",
              author: "example-org",
              skillUrl: "http://skillsmp.com/creators/example-org/repo/http",
              stars: 1,
            },
            {
              name: "userinfo-url",
              author: "example-org",
              skillUrl: "https://user:pass@skillsmp.com/creators/a/b/c",
              stars: 1,
            },
            null,
            "not-an-object",
          ],
          pagination: { hasNext: false, total: 8, totalIsExact: true },
        },
      }),
    now: fixedNow,
  });

  const result = await connector.search({ text: "pdf", owner: "example-org" });
  assert.deepEqual(result, {
    ok: true,
    more: false,
    total: { count: 8, exact: true },
    dropped: 7,
    results: [
      {
        source: "skillsmp",
        name: "kept-skill",
        description: "Matches owner ignoring case.",
        provider: "Example-Org",
        listingUrl: "https://skillsmp.com/creators/example-org/repo/kept",
        repo: "github.com/example-org/my-repo",
        refAndPath: "feat/branch/skills/my skill",
        scores: [{ label: "GitHub stars", value: 12 }],
      },
    ],
  });
  assert.equal(Object.hasOwn(result.results[0], "path"), false);
});

test("ignores hostile githubUrl values and malformed tree encodings", async () => {
  const urls = [
    "http://github.com/example-org/repo/tree/main/skill",
    "https://github.com.evil.example/example-org/repo/tree/main/skill",
    "https://evil.example/example-org/repo/tree/main/skill",
    "https://user:pass@github.com/example-org/repo/tree/main/skill",
    "https://github.com:8443/example-org/repo/tree/main/skill",
    "javascript:alert(1)",
    "not a url",
  ];
  const skills = urls.map((githubUrl, index) => ({
    name: `skill-${index}`,
    author: "example-org",
    skillUrl: `https://skillsmp.com/creators/example-org/repo/skill-${index}`,
    githubUrl,
    stars: index,
  }));
  skills.push({
    name: "bad-percent",
    author: "example-org",
    skillUrl: "https://skillsmp.com/creators/example-org/repo/bad-percent",
    githubUrl: "https://github.com/example-org/repo/tree/%E0%A4%A/skill",
    stars: 7,
  });

  const connector = createSkillsmpConnector({
    fetch: async () =>
      fakeResponse(200, {
        success: true,
        data: {
          skills,
          pagination: { hasNext: false },
        },
      }),
    now: fixedNow,
  });

  const result = await connector.search({ text: "pdf" });
  assert.equal(result.ok, true);
  assert.equal(result.dropped, 0);
  assert.equal(result.results.length, urls.length + 1);
  for (let i = 0; i < urls.length; i += 1) {
    assert.equal(Object.hasOwn(result.results[i], "repo"), false, urls[i]);
    assert.equal(
      Object.hasOwn(result.results[i], "refAndPath"),
      false,
      urls[i],
    );
    assert.equal(Object.hasOwn(result.results[i], "path"), false, urls[i]);
  }
  const badPercent = result.results[urls.length];
  assert.equal(badPercent.repo, "github.com/example-org/repo");
  assert.equal(Object.hasOwn(badPercent, "refAndPath"), false);
});
