import assert from "node:assert/strict";
import test from "node:test";
import { createSkillsmpConnector } from "../packages/connectors/src/skillsmp.ts";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function response(status, body, headers = {}) {
  return {
    status,
    headers: {
      get(name) {
        return headers[name.toLowerCase()] ?? null;
      },
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

function skillsPage({ name, page, hasNext }) {
  return {
    success: true,
    data: {
      skills: [
        {
          name,
          description: `Synthetic result for ${name}.`,
          author: "example-owner",
          skillUrl: `https://skillsmp.com/creators/example-owner/repo/${name}`,
          githubUrl: `https://github.com/Example-Owner/Example-Repo/tree/main/skills/${name}`,
          stars: page * 10,
        },
      ],
      pagination: { hasNext, total: 2, totalIsExact: true },
    },
  };
}

test("SkillsMP page recovery preserves page one and resumes after quota backoff", async () => {
  const start = Date.UTC(2026, 11, 30, 12);
  const retryAfterMs = 60_000;
  const quotaAt = start + 10_000;
  const retryAt = quotaAt + retryAfterMs;
  let now = start;
  const calls = [];
  const file = {
    value: undefined,
    async read() {
      return this.value;
    },
    async replace(value) {
      this.value = value;
    },
  };
  const fetch = async (url) => {
    const parsed = new URL(url);
    const request = {
      query: parsed.searchParams.get("q"),
      owner: parsed.searchParams.get("creator"),
      page: Number(parsed.searchParams.get("page") ?? "1"),
      at: now,
    };
    calls.push(request);

    if (request.query === "pdf" && request.page === 1) {
      return response(
        200,
        skillsPage({ name: "first-page-skill", page: 1, hasNext: true }),
      );
    }
    if (
      request.query === "pdf" &&
      request.page === 2 &&
      calls.filter((call) => call.query === "pdf" && call.page === 2).length ===
        1
    ) {
      return response(
        403,
        {
          error: {
            code: "DAILY_QUOTA_EXCEEDED",
            message: "Synthetic quota reached",
          },
        },
        { "retry-after": "60" },
      );
    }
    if (request.query === "pdf" && request.page === 2) {
      return response(
        200,
        skillsPage({ name: "second-page-skill", page: 2, hasNext: false }),
      );
    }
    return response(
      200,
      skillsPage({ name: "other-query-skill", page: 1, hasNext: false }),
    );
  };
  const connector = createSkillsmpConnector({ fetch, now: () => now });
  const policy = { saveToDisk: true, keepMs: 10 * 60_000 };
  const input = (text, page) => ({
    text,
    owner: "example-owner",
    limit: 1,
    page,
  });
  const makeSource = () =>
    createCachedSourceSearch(
      connector,
      createSearchCache({ file, now: () => now }),
      policy,
    );

  const source = makeSource();
  const firstPage = await source.search(input("pdf", 1));
  assert.deepEqual(firstPage, {
    ok: true,
    results: [
      {
        source: "skillsmp",
        name: "first-page-skill",
        description: "Synthetic result for first-page-skill.",
        provider: "example-owner",
        listingUrl:
          "https://skillsmp.com/creators/example-owner/repo/first-page-skill",
        repo: "github.com/example-owner/example-repo",
        refAndPath: "main/skills/first-page-skill",
        scores: [{ label: "GitHub stars", value: 10 }],
      },
    ],
    more: true,
  });

  now = start + 10_000;
  const blockedContinuation = await source.search(input("pdf", 2));
  assert.deepEqual(blockedContinuation, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt,
  });
  const differentQueryDuringBackoff = await source.search(input("diagram", 1));
  assert.deepEqual(differentQueryDuringBackoff, {
    ok: false,
    kind: "limit-reached",
    message: "Search source skillsmp asked to wait",
    retryAt,
  });
  assert.equal(
    calls.length,
    2,
    "blocked requests do not reach the fixture fetch",
  );

  now = start + 20_000;
  const reopenedCache = createSearchCache({ file, now: () => now });
  const reopenedSource = createCachedSourceSearch(
    connector,
    reopenedCache,
    policy,
  );
  const preservedPage = await reopenedCache.search(
    "skillsmp",
    input("pdf", 1),
    policy,
    async () => {
      throw new Error(
        "a fresh request should not be needed for cached page one",
      );
    },
  );
  assert.equal(preservedPage.ok, true);
  assert.equal(preservedPage.fetchedAt, start);
  assert.equal(preservedPage.fromCache, true);
  assert.equal(preservedPage.more, true);
  assert.equal(preservedPage.results[0].name, "first-page-skill");

  now = retryAt;
  const resumedPage = await reopenedSource.search(input("pdf", 2));
  assert.deepEqual(resumedPage, {
    ok: true,
    results: [
      {
        source: "skillsmp",
        name: "second-page-skill",
        description: "Synthetic result for second-page-skill.",
        provider: "example-owner",
        listingUrl:
          "https://skillsmp.com/creators/example-owner/repo/second-page-skill",
        repo: "github.com/example-owner/example-repo",
        refAndPath: "main/skills/second-page-skill",
        scores: [{ label: "GitHub stars", value: 20 }],
      },
    ],
    more: false,
  });
  assert.deepEqual(calls, [
    { query: "pdf", owner: "example-owner", page: 1, at: start },
    { query: "pdf", owner: "example-owner", page: 2, at: quotaAt },
    { query: "pdf", owner: "example-owner", page: 2, at: retryAt },
  ]);
});
