import test from "node:test";
import assert from "node:assert/strict";
import { createOwnOrganizationConnector } from "../packages/connectors/src/own-organizations.ts";

function makeResponse(status, body, headers = {}) {
  const lower = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]),
  );
  return {
    status,
    headers: {
      get: (name) => lower.get(name.toLowerCase()) ?? null,
    },
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

test("no marked organizations returns empty without fetching or reading token", async () => {
  let fetches = 0;
  let tokenCalls = 0;
  const connector = createOwnOrganizationConnector({
    fetch: async () => {
      fetches += 1;
      throw new Error("should not fetch");
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [],
    token: async () => {
      tokenCalls += 1;
      return "secret-token";
    },
  });

  assert.equal(connector.source, "github");
  const result = await connector.search({ text: "pdf" });
  assert.deepEqual(result, {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.equal(fetches, 0);
  assert.equal(tokenCalls, 0);
});

test("invalid logins are skipped and do not trigger requests", async () => {
  let fetches = 0;
  let tokenCalls = 0;
  const connector = createOwnOrganizationConnector({
    fetch: async () => {
      fetches += 1;
      throw new Error("should not fetch");
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [
      { login: "bad--org" },
      { login: "not valid" },
      { login: "-leading" },
    ],
    token: async () => {
      tokenCalls += 1;
      return null;
    },
  });

  const result = await connector.search({ text: "pdf" });
  assert.deepEqual(result, {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.equal(fetches, 0);
  assert.equal(tokenCalls, 0);
});

test("unmarked owner is never searched and does not read token", async () => {
  let fetches = 0;
  let tokenCalls = 0;
  const connector = createOwnOrganizationConnector({
    fetch: async () => {
      fetches += 1;
      throw new Error("should not fetch");
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }],
    token: async () => {
      tokenCalls += 1;
      return "secret-token";
    },
  });

  const result = await connector.search({ text: "pdf", owner: "other-org" });
  assert.deepEqual(result, {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.equal(fetches, 0);
  assert.equal(tokenCalls, 0);
});

test("with a token searches code per org, finds private and public skills, normalizes, deduplicates, and counts drops", async () => {
  const requests = [];
  const token = "ghp_synthetic_test_token_value";
  const connector = createOwnOrganizationConnector({
    fetch: async (url, init) => {
      requests.push({ url, headers: init.headers });
      const parsed = new URL(url);
      assert.equal(parsed.origin, "https://api.github.com");
      assert.equal(parsed.pathname, "/search/code");
      assert.equal(init.headers.Authorization, `Bearer ${token}`);
      assert.equal(parsed.searchParams.get("per_page"), "2");
      assert.equal(parsed.searchParams.get("page"), "1");
      return makeResponse(200, {
        total_count: 6,
        items: [
          {
            path: "skills/pdf-tools/SKILL.md",
            html_url:
              "https://github.com/My-Org/Skills/blob/main/skills/pdf-tools/SKILL.md",
            repository: {
              full_name: "My-Org/Skills",
              private: true,
              description: "Private PDF helpers",
            },
          },
          {
            path: "skills/pdf-tools/SKILL.md",
            html_url:
              "https://github.com/My-Org/Skills/blob/main/skills/pdf-tools/SKILL.md",
            repository: {
              full_name: "My-Org/Skills",
              private: true,
              description: "Duplicate entry",
            },
          },
          {
            path: "SKILL.md",
            html_url: "https://github.com/My-Org/Root-Skill/blob/main/SKILL.md",
            repository: {
              full_name: "My-Org/Root-Skill",
              private: false,
              description: "Root skill repo",
            },
          },
          {
            path: "skills/lower/skill.md",
            html_url:
              "https://github.com/My-Org/Skills/blob/main/skills/lower/skill.md",
            repository: {
              full_name: "My-Org/Skills",
              private: false,
            },
          },
          {
            path: "skills/other/SKILL.md",
            html_url:
              "https://github.com/Someone-Else/Skills/blob/main/skills/other/SKILL.md",
            repository: {
              full_name: "Someone-Else/Skills",
              private: false,
            },
          },
          {
            path: "skills/bad/SKILL.md",
            html_url: "http://insecure.example/SKILL.md",
            repository: {
              full_name: "My-Org/Skills",
              private: false,
            },
          },
        ],
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "My-Org" }, { login: "second-org" }],
    token: async () => token,
  });

  const result = await connector.search({
    text: "pdf",
    owner: "my-org",
    limit: 2,
    page: 1,
  });

  assert.equal(requests.length, 1);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.dropped, 3);
  assert.equal(result.more, true);
  assert.deepEqual(result.results, [
    {
      source: "github",
      name: "pdf-tools",
      listingUrl:
        "https://github.com/My-Org/Skills/blob/main/skills/pdf-tools/SKILL.md",
      description: "Private PDF helpers",
      provider: "My-Org",
      repo: "github.com/my-org/skills",
      path: "skills/pdf-tools",
      scores: [],
      private: true,
    },
    {
      source: "github",
      name: "Root-Skill",
      listingUrl: "https://github.com/My-Org/Root-Skill/blob/main/SKILL.md",
      description: "Root skill repo",
      provider: "My-Org",
      repo: "github.com/my-org/root-skill",
      path: ".",
      scores: [],
      private: false,
    },
  ]);
  assert.equal(JSON.stringify(result).includes(token), false);
});

test("qualifier injection is stripped from authenticated search query", async () => {
  const queries = [];
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      queries.push(new URL(url).searchParams.get("q"));
      return makeResponse(200, { total_count: 0, items: [] });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }],
    token: async () => "tok-123",
  });

  await connector.search({
    text: 'pdf org:evil -repo:other/x "quoted phrase" user:attacker filename:README.md tools',
  });

  assert.deepEqual(queries, [
    "pdf quoted phrase tools filename:SKILL.md org:my-org",
  ]);
});

test("without a token searches public repos, matches all words ignoring case, and caps maxRepositories", async () => {
  const calls = [];
  const connector = createOwnOrganizationConnector({
    fetch: async (url, init) => {
      calls.push(url);
      assert.equal(init.headers.Authorization, undefined);
      const parsed = new URL(url);
      if (parsed.pathname === "/orgs/my-org/repos") {
        assert.equal(parsed.searchParams.get("type"), "public");
        assert.equal(parsed.searchParams.get("sort"), "pushed");
        assert.equal(parsed.searchParams.get("per_page"), "100");
        return makeResponse(200, [
          {
            full_name: "My-Org/Doc-Helper",
            default_branch: "main",
            private: false,
            description: "Utilities for PDF workflows",
          },
          {
            full_name: "My-Org/Second-Repo",
            default_branch: "main",
            private: false,
            description: "Skipped because of maxRepositories",
          },
        ]);
      }
      if (parsed.pathname === "/repos/My-Org/Doc-Helper/git/trees/main") {
        assert.equal(parsed.searchParams.get("recursive"), "1");
        return makeResponse(200, {
          truncated: false,
          tree: [
            { path: "README.md", type: "blob" },
            { path: "skills/extract/SKILL.md", type: "blob" },
            { path: "skills/other/skill.md", type: "blob" },
            { path: "skills/pdf/SKILL.md", type: "tree" },
            { path: "SKILL.md", type: "blob" },
          ],
        });
      }
      throw new Error(`unexpected url: ${url}`);
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }, { login: "other-org" }],
    token: async () => null,
    maxRepositories: 1,
  });

  const result = await connector.search({ text: "PDF extract" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.more, true);
  assert.equal(result.dropped, 0);
  assert.deepEqual(result.results, [
    {
      source: "github",
      name: "extract",
      listingUrl:
        "https://github.com/My-Org/Doc-Helper/blob/main/skills/extract/SKILL.md",
      description: "Utilities for PDF workflows",
      provider: "My-Org",
      repo: "github.com/my-org/doc-helper",
      path: "skills/extract",
      scores: [],
      private: false,
    },
  ]);
  assert.equal(calls.length, 2);
});

test("truncated tree sets more to true", async () => {
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/orgs/my-org/repos") {
        return makeResponse(200, [
          {
            full_name: "my-org/big-repo",
            default_branch: "main",
            private: false,
            description: "Large repo",
          },
        ]);
      }
      return makeResponse(200, {
        truncated: true,
        tree: [{ path: "skills/pdf/SKILL.md", type: "blob" }],
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }],
    token: async () => null,
  });

  const result = await connector.search({ text: "pdf" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.more, true);
  assert.equal(result.results.length, 1);
});

test("403 with x-ratelimit-remaining 0 or Retry-After maps to limit-reached with retryAt", async () => {
  const nowMs = 1_700_000_000_000;
  const resetSec = 1_700_000_120;

  const byReset = createOwnOrganizationConnector({
    fetch: async () =>
      makeResponse(
        403,
        { message: "rate limit" },
        {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": String(resetSec),
        },
      ),
    now: () => nowMs,
    organizations: async () => [{ login: "my-org" }],
    token: async () => "tok-rate",
  });
  const resReset = await byReset.search({ text: "pdf" });
  assert.deepEqual(resReset, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: resetSec * 1000,
  });

  const byRetryAfter = createOwnOrganizationConnector({
    fetch: async () =>
      makeResponse(
        403,
        { message: "secondary rate limit" },
        {
          "retry-after": "30",
        },
      ),
    now: () => nowMs,
    organizations: async () => [{ login: "my-org" }],
    token: async () => "tok-rate",
  });
  const resRetryAfter = await byRetryAfter.search({ text: "pdf" });
  assert.deepEqual(resRetryAfter, {
    ok: false,
    kind: "limit-reached",
    message: "The source rate limit was reached.",
    retryAt: nowMs + 30_000,
  });

  const plain403 = createOwnOrganizationConnector({
    fetch: async () =>
      makeResponse(
        403,
        { message: "forbidden" },
        {
          "x-ratelimit-remaining": "50",
        },
      ),
    now: () => nowMs,
    organizations: async () => [{ login: "my-org" }],
    token: async () => "tok-rate",
  });
  const resPlain = await plain403.search({ text: "pdf" });
  assert.deepEqual(resPlain, {
    ok: false,
    kind: "bad-response",
    message: "The source returned an invalid response.",
  });
});

test("failure in a later organization returns that failure and never leaks token", async () => {
  const token = "ghp_super_secret_must_not_leak";
  let count = 0;
  const connector = createOwnOrganizationConnector({
    fetch: async () => {
      count += 1;
      if (count === 1) {
        return makeResponse(200, {
          total_count: 1,
          items: [
            {
              path: "skills/demo/SKILL.md",
              html_url:
                "https://github.com/org-one/r/blob/main/skills/demo/SKILL.md",
              repository: {
                full_name: "org-one/r",
                private: true,
                description: `echoed ${token} desc`,
              },
            },
          ],
        });
      }
      return makeResponse(401, { message: `bad credentials ${token}` });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "org-one" }, { login: "org-two" }],
    token: async () => token,
  });

  const failed = await connector.search({ text: "demo" });
  assert.deepEqual(failed, {
    ok: false,
    kind: "sign-in-needed",
    message: "The source requires sign-in.",
  });
  assert.equal(JSON.stringify(failed).includes(token), false);

  const okConnector = createOwnOrganizationConnector({
    fetch: async () =>
      makeResponse(200, {
        total_count: 1,
        items: [
          {
            path: "skills/demo/SKILL.md",
            html_url:
              "https://github.com/org-one/r/blob/main/skills/demo/SKILL.md",
            repository: {
              full_name: "org-one/r",
              private: true,
              description: `echoed ${token} desc`,
            },
          },
        ],
      }),
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "org-one" }],
    token: async () => token,
  });

  const succeeded = await okConnector.search({ text: "demo" });
  assert.equal(succeeded.ok, true);
  assert.equal(JSON.stringify(succeeded).includes(token), false);
});

test("authenticated pages include matches from later organizations after earlier pages", async () => {
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      const org = parsed.searchParams.get("q").includes("org:org-one")
        ? "org-one"
        : "org-two";
      const page = Number(parsed.searchParams.get("page"));
      const number = (page - 1) * 2 + 1;
      return makeResponse(200, {
        total_count: 2,
        items: [1, 2].map((offset) => ({
          path: `skill-${number + offset - 1}/SKILL.md`,
          html_url: `https://github.com/${org}/repo/blob/main/skill-${number + offset - 1}/SKILL.md`,
          repository: { full_name: `${org}/repo`, private: false },
        })),
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "org-one" }, { login: "org-two" }],
    token: async () => "tok-pagination",
  });

  const result = await connector.search({ text: "skill", limit: 2, page: 2 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.results.map((item) => item.repo),
    ["github.com/org-two/repo", "github.com/org-two/repo"],
  );
  assert.deepEqual(
    result.results.map((item) => item.path),
    ["skill-1", "skill-2"],
  );
  assert.equal(result.more, false);
});

test("authenticated pagination clears more on the exact last page and past the end", async () => {
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const requestedPage = Number(new URL(url).searchParams.get("page"));
      return makeResponse(200, {
        total_count: 4,
        items:
          requestedPage > 2
            ? []
            : [1, 2].map((offset) => {
                const number = (requestedPage - 1) * 2 + offset;
                return {
                  path: `skill-${number}/SKILL.md`,
                  html_url: `https://github.com/org-one/repo/blob/main/skill-${number}/SKILL.md`,
                  repository: {
                    full_name: "org-one/repo",
                    private: false,
                  },
                };
              }),
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "org-one" }],
    token: async () => "tok-pagination",
  });

  const lastPage = await connector.search({ text: "skill", limit: 2, page: 2 });
  assert.equal(lastPage.ok, true);
  if (!lastPage.ok) return;
  assert.deepEqual(
    lastPage.results.map((item) => item.path),
    ["skill-3", "skill-4"],
  );
  assert.equal(lastPage.more, false);

  const pastEnd = await connector.search({ text: "skill", limit: 2, page: 3 });
  assert.deepEqual(pastEnd, {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
});

test("authenticated pagination counts accepted matches after dropped raw items", async () => {
  const requests = [];
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      const org = parsed.searchParams.get("q").includes("org:orga")
        ? "orga"
        : "orgb";
      const rawPage = Number(parsed.searchParams.get("page"));
      requests.push(`${org}:${rawPage}`);
      if (org === "orga") {
        return makeResponse(200, {
          total_count: 2,
          items:
            rawPage === 1
              ? [
                  {
                    path: "pdf tools/SKILL.md",
                    html_url:
                      "https://github.com/orga/repo/blob/main/pdf tools/SKILL.md",
                    repository: { full_name: "orga/repo", private: false },
                  },
                ]
              : [
                  {
                    path: "pdf-two/SKILL.md",
                    html_url:
                      "https://github.com/orga/repo/blob/main/pdf-two/SKILL.md",
                    repository: { full_name: "orga/repo", private: false },
                  },
                ],
        });
      }
      return makeResponse(200, {
        total_count: 1,
        items: [
          {
            path: "pdf-b/SKILL.md",
            html_url: "https://github.com/orgb/repo/blob/main/pdf-b/SKILL.md",
            repository: { full_name: "orgb/repo", private: false },
          },
        ],
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "orga" }, { login: "orgb" }],
    token: async () => "tok-pagination",
  });

  const firstPage = await connector.search({ text: "pdf", limit: 1, page: 1 });
  const secondPage = await connector.search({ text: "pdf", limit: 1, page: 2 });
  assert.equal(firstPage.ok, true);
  assert.equal(secondPage.ok, true);
  if (!firstPage.ok || !secondPage.ok) return;
  assert.deepEqual(
    firstPage.results.map((item) => item.path),
    ["pdf-two"],
  );
  assert.deepEqual(
    secondPage.results.map((item) => item.path),
    ["pdf-b"],
  );
  assert.equal(firstPage.more, true);
  assert.equal(secondPage.more, false);
  assert.deepEqual(requests, [
    "orga:1",
    "orga:2",
    "orgb:1",
    "orga:1",
    "orga:2",
    "orgb:1",
  ]);
});

test("public search applies page offset to collected matches", async () => {
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/orgs/my-org/repos") {
        return makeResponse(200, [
          { full_name: "my-org/repo", default_branch: "main", private: false },
        ]);
      }
      return makeResponse(200, {
        tree: ["alpha", "beta"].map((name) => ({
          path: `skills/${name}/SKILL.md`,
          type: "blob",
        })),
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }],
    token: async () => null,
  });

  const result = await connector.search({ text: "skill", limit: 1, page: 2 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.results.map((item) => item.path),
    ["skills/beta"],
  );
  assert.equal(result.more, false);
});

test("public search skips empty repositories and keeps matches from later repositories", async () => {
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/orgs/my-org/repos") {
        return makeResponse(200, [
          { full_name: "my-org/first", default_branch: "main", private: false },
          { full_name: "my-org/empty", default_branch: "main", private: false },
          { full_name: "my-org/last", default_branch: "main", private: false },
        ]);
      }
      if (parsed.pathname.includes("/empty/")) {
        return makeResponse(409, { message: "Git Repository is empty." });
      }
      const repoName = parsed.pathname.includes("/first/") ? "first" : "last";
      return makeResponse(200, {
        tree: [{ path: `skills/pdf-${repoName}/SKILL.md`, type: "blob" }],
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }],
    token: async () => null,
  });

  const result = await connector.search({ text: "pdf", limit: 5 });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.results.map((item) => item.path),
    ["skills/pdf-first", "skills/pdf-last"],
  );
  assert.equal(result.more, false);
});

test("oversized recursive trees are marked truncated and later repositories still load", async () => {
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/orgs/my-org/repos") {
        return makeResponse(200, [
          { full_name: "my-org/large", default_branch: "main", private: false },
          {
            full_name: "my-org/usable",
            default_branch: "main",
            private: false,
          },
        ]);
      }
      if (parsed.pathname.includes("/large/")) {
        return makeResponse(200, {
          truncated: true,
          tree: [{ path: `skills/${"x".repeat(2_100_000)}/SKILL.md` }],
        });
      }
      return makeResponse(200, {
        truncated: false,
        tree: [{ path: "skills/pdf/SKILL.md", type: "blob" }],
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }],
    token: async () => null,
  });

  const result = await connector.search({ text: "pdf" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.more, true);
  assert.deepEqual(
    result.results.map((item) => item.repo),
    ["github.com/my-org/usable"],
  );
});

test("empty public repositories are skipped without discarding prior matches", async () => {
  const connector = createOwnOrganizationConnector({
    fetch: async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/orgs/my-org/repos") {
        return makeResponse(200, [
          {
            full_name: "my-org/usable",
            default_branch: "main",
            private: false,
          },
          { full_name: "my-org/empty", default_branch: "main", private: false },
        ]);
      }
      if (parsed.pathname.includes("/empty/")) return makeResponse(409, {});
      return makeResponse(200, {
        tree: [{ path: "skills/pdf/SKILL.md", type: "blob" }],
      });
    },
    now: () => 1_700_000_000_000,
    organizations: async () => [{ login: "my-org" }],
    token: async () => null,
  });

  const result = await connector.search({ text: "pdf" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(
    result.results.map((item) => item.repo),
    ["github.com/my-org/usable"],
  );
});
