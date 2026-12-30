import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  checkBeltHealth,
  openBrokenBeltIssues,
} from "../packages/core/src/broken-belts.ts";
import { createGitHubApiFetch } from "../.github/scripts/broken-belts.mjs";

const sha1 = "a".repeat(40);
const sha2 = "b".repeat(40);
const sha3 = "c".repeat(40);
const sha4 = "d".repeat(40);
const repository = "completetech-skills/ct-toolbelts";
const scriptPath = resolve(
  fileURLToPath(
    new URL("../.github/scripts/broken-belts.mjs", import.meta.url),
  ),
);

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function makeBelt(name = "docs-belt") {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "healthy-skill",
        repo: "owner/healthy",
        path: "skills/healthy",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "gone-skill",
        repo: "owner/gone",
        path: "skills/gone",
        commit: sha2,
      },
      {
        kind: "skill",
        name: "moved-skill",
        repo: "owner/moved",
        path: "skills/moved",
        commit: sha3,
      },
      {
        kind: "skill",
        name: "rewritten-skill",
        repo: "owner/rewritten",
        path: "skills/rewritten",
        commit: sha4,
      },
      {
        kind: "tool",
        server: "docs-server",
        url: "https://example.com/mcp",
        tools: [{ name: "search", fingerprint: "fp-1" }],
      },
    ],
  };
}

test("checkBeltHealth classifies member, broken reasons, unchecked reasons, and thrown errors", async () => {
  const belt = {
    format_version: 1,
    name: "mixed-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "ok",
        repo: "o/ok",
        path: "p/ok",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "gone",
        repo: "o/gone",
        path: "p/gone",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "moved",
        repo: "o/moved",
        path: "p/moved",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "rewritten",
        repo: "o/rewritten",
        path: "p/rewritten",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "offline",
        repo: "o/offline",
        path: "p/offline",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "limited",
        repo: "o/limited",
        path: "p/limited",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "invalid",
        repo: "o/invalid",
        path: "p/invalid",
        commit: sha1,
      },
      {
        kind: "skill",
        name: "boom",
        repo: "o/boom",
        path: "p/boom",
        commit: sha1,
      },
      {
        kind: "tool",
        server: "ignored-tool",
        url: "https://example.com/mcp",
        tools: [],
      },
    ],
  };

  const health = await checkBeltHealth(belt, async (repo) => {
    if (repo === "o/ok") return { status: "member", branch: "main", tip: sha1 };
    if (repo === "o/gone") return { status: "unknown", reason: "not-found" };
    if (repo === "o/moved") return { status: "unknown", reason: "moved" };
    if (repo === "o/rewritten")
      return { status: "not-member", branch: "main", tip: sha2 };
    if (repo === "o/offline") return { status: "unknown", reason: "offline" };
    if (repo === "o/limited")
      return { status: "unknown", reason: "rate-limited", retryAt: 1234 };
    if (repo === "o/invalid")
      return { status: "unknown", reason: "invalid-response" };
    throw new Error("network boom");
  });

  assert.equal(health.belt, "mixed-belt");
  assert.equal(health.unchecked, 4);
  assert.deepEqual(health.broken, [
    {
      name: "gone",
      repo: "o/gone",
      path: "p/gone",
      commit: sha1,
      reason: "not-found",
    },
    {
      name: "moved",
      repo: "o/moved",
      path: "p/moved",
      commit: sha1,
      reason: "moved",
    },
    {
      name: "rewritten",
      repo: "o/rewritten",
      path: "p/rewritten",
      commit: sha1,
      reason: "not-member",
    },
  ]);
});

test("one issue lists all broken items and a second run opens none", async () => {
  const belt = makeBelt("docs-belt");
  const health = await checkBeltHealth(belt, async (repo) => {
    if (repo === "owner/healthy")
      return { status: "member", branch: "main", tip: sha1 };
    if (repo === "owner/gone")
      return { status: "unknown", reason: "not-found" };
    if (repo === "owner/moved") return { status: "unknown", reason: "moved" };
    return { status: "not-member", branch: "main", tip: sha1 };
  });

  const issues = [];
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url: String(url), method, init });
    assert.equal(init.redirect, "manual");
    if (method === "GET") {
      return jsonResponse(200, issues);
    }
    if (method === "POST") {
      const body = JSON.parse(init.body);
      const created = {
        number: issues.length + 1,
        user: { login: "github-actions[bot]" },
        title: body.title,
        body: body.body,
      };
      issues.push(created);
      return jsonResponse(201, created);
    }
    throw new Error(`Unexpected method: ${method}`);
  };

  const first = await openBrokenBeltIssues({
    repository,
    health: [health],
    fetch: fakeFetch,
    token: "secret-token-123",
  });
  assert.deepEqual(first, { opened: ["docs-belt"], existing: [] });
  assert.equal(issues.length, 1);
  assert.ok(issues[0].body.includes("<!-- broken-belt:docs-belt -->"));
  for (const item of ["gone-skill", "moved-skill", "rewritten-skill"]) {
    assert.ok(issues[0].body.includes(item), `missing ${item}`);
  }
  assert.ok(!issues[0].body.includes("healthy-skill"));
  assert.ok(issues[0].body.includes("not-found"));
  assert.ok(issues[0].body.includes("moved"));
  assert.ok(issues[0].body.includes("not-member"));
  assert.ok(!issues[0].body.includes("secret-token-123"));

  const second = await openBrokenBeltIssues({
    repository,
    health: [health],
    fetch: fakeFetch,
    token: "secret-token-123",
  });
  assert.deepEqual(second, { opened: [], existing: ["docs-belt"] });
  assert.equal(issues.length, 1);
  assert.equal(
    calls.filter((c) => c.method === "POST").length,
    1,
    "should not open a second issue",
  );
});

test("stranger marker and pull requests are ignored while bot marker on later page matches", async () => {
  const health = [
    {
      belt: "alpha",
      broken: [
        {
          name: "s1",
          repo: "o/r1",
          path: "p/1",
          commit: sha1,
          reason: "not-found",
        },
      ],
      unchecked: 0,
    },
    {
      belt: "beta",
      broken: [
        {
          name: "s2",
          repo: "o/r2",
          path: "p/2",
          commit: sha2,
          reason: "moved",
        },
      ],
      unchecked: 0,
    },
    {
      belt: "gamma",
      broken: [
        {
          name: "s3",
          repo: "o/r3",
          path: "p/3",
          commit: sha3,
          reason: "not-member",
        },
      ],
      unchecked: 0,
    },
  ];

  const page1 = [
    {
      number: 1,
      user: { login: "someone-else" },
      body: "<!-- broken-belt:alpha -->",
    },
    {
      number: 2,
      user: { login: "github-actions[bot]" },
      pull_request: { url: "https://api.github.com/repos/o/r/pulls/2" },
      body: "<!-- broken-belt:beta -->",
    },
  ];
  const page2 = [
    {
      number: 3,
      user: { login: "github-actions[bot]" },
      body: "line 1\r\n<!-- broken-belt:gamma -->\r\nline 3",
    },
  ];

  const posted = [];
  const nextUrl = `https://api.github.com/repos/${repository}/issues?state=open&per_page=100&page=2`;
  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET") {
      if (String(url) === nextUrl) return jsonResponse(200, page2);
      return jsonResponse(200, page1, {
        link: `<${nextUrl}>; rel="next"`,
      });
    }
    posted.push(JSON.parse(init.body));
    return jsonResponse(201, { number: 100 + posted.length });
  };

  const result = await openBrokenBeltIssues({
    repository,
    health,
    fetch: fakeFetch,
    token: "tok",
  });
  assert.deepEqual(result, { opened: ["alpha", "beta"], existing: ["gamma"] });
  assert.equal(posted.length, 2);
});

test("network failure opens nothing", async () => {
  const belt = makeBelt("net-belt");
  const health = await checkBeltHealth(belt, async () => ({
    status: "unknown",
    reason: "offline",
  }));
  assert.deepEqual(health.broken, []);
  assert.equal(health.unchecked, 4);

  let called = 0;
  const result = await openBrokenBeltIssues({
    repository,
    health: [health],
    fetch: async () => {
      called++;
      throw new Error("should not be called");
    },
    token: "tok",
  });
  assert.deepEqual(result, { opened: [], existing: [] });
  assert.equal(called, 0);
});

test("failed listing creates nothing and does not leak token", async () => {
  const secret = "super-secret-token-xyz";
  const health = [
    {
      belt: "alpha",
      broken: [
        {
          name: "s1",
          repo: "o/r1",
          path: "p/1",
          commit: sha1,
          reason: "not-found",
        },
      ],
      unchecked: 0,
    },
  ];
  const nextUrl = `https://api.github.com/repos/${repository}/issues?state=open&per_page=100&page=2`;
  const methods = [];
  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    methods.push(method);
    if (String(url) === nextUrl) {
      return jsonResponse(500, { message: `error with ${secret}` });
    }
    return jsonResponse(200, [], { link: `<${nextUrl}>; rel="next"` });
  };

  await assert.rejects(
    () =>
      openBrokenBeltIssues({
        repository,
        health,
        fetch: fakeFetch,
        token: secret,
      }),
    (err) => {
      assert.ok(!String(err.message).includes(secret));
      return true;
    },
  );
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("failed create is never retried and does not leak token", async () => {
  const secret = "create-secret-token-999";
  const health = [
    {
      belt: "alpha",
      broken: [
        {
          name: "s1",
          repo: "o/r1",
          path: "p/1",
          commit: sha1,
          reason: "not-found",
        },
      ],
      unchecked: 0,
    },
  ];
  let postCount = 0;
  const fakeFetch = async (_url, init = {}) => {
    if ((init.method ?? "GET") === "GET") return jsonResponse(200, []);
    postCount++;
    return jsonResponse(502, { message: secret });
  };

  await assert.rejects(
    () =>
      openBrokenBeltIssues({
        repository,
        health,
        fetch: fakeFetch,
        token: secret,
      }),
    (err) => {
      assert.ok(!String(err.message).includes(secret));
      return true;
    },
  );
  assert.equal(postCount, 1);
});

test("token stays on https://api.github.com and redirects are refused", async () => {
  const secret = "api-only-secret-token";
  const health = [
    {
      belt: "alpha",
      broken: [
        {
          name: "s1",
          repo: "o/r1",
          path: "p/1",
          commit: sha1,
          reason: "not-found",
        },
      ],
      unchecked: 0,
    },
  ];

  const badNext = "https://evil.example/repos/o/r/issues?page=2";
  const sentTo = [];
  await assert.rejects(() =>
    openBrokenBeltIssues({
      repository,
      health,
      token: secret,
      fetch: async (url, init = {}) => {
        sentTo.push({
          url: String(url),
          auth: init.headers?.Authorization,
          redirect: init.redirect,
        });
        return jsonResponse(200, [], { link: `<${badNext}>; rel="next"` });
      },
    }),
  );
  assert.equal(sentTo.length, 1);
  assert.equal(new URL(sentTo[0].url).origin, "https://api.github.com");
  assert.equal(sentTo[0].auth, `Bearer ${secret}`);
  assert.equal(sentTo[0].redirect, "manual");

  // Also verify 3xx response on listing fails without retrying
  await assert.rejects(() =>
    openBrokenBeltIssues({
      repository,
      health,
      token: secret,
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/" },
        }),
    }),
  );
});

test("script exits 1 for an unreadable belt and does not log token", async () => {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "toolbelts-broken-")),
  );
  try {
    const beltsDir = join(dir, "belts");
    await mkdir(beltsDir, { recursive: true });
    await writeFile(join(beltsDir, "bad.yaml"), "format_version: 99\n");

    let failed = false;
    try {
      execFileSync(
        process.execPath,
        ["--experimental-strip-types", scriptPath],
        {
          cwd: dir,
          env: {
            ...process.env,
            GITHUB_TOKEN: "never-log-this-token",
            GITHUB_REPOSITORY: repository,
          },
          encoding: "utf8",
        },
      );
    } catch (err) {
      failed = true;
      assert.equal(err.status, 1);
      const output = `${err.stdout ?? ""}${err.stderr ?? ""}`;
      assert.ok(!output.includes("never-log-this-token"));
      assert.match(output, /bad\.yaml/);
    }
    assert.equal(failed, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("createGitHubApiFetch sends token only to https://api.github.com with redirect manual", async () => {
  const seen = [];
  const apiFetch = createGitHubApiFetch(async (url, init) => {
    seen.push({
      url: String(url),
      auth: init.headers.get("Authorization"),
      redirect: init.redirect,
    });
    return jsonResponse(200, {});
  }, "scoped-token");

  await apiFetch("https://api.github.com/repos/o/r");
  await apiFetch("https://evil.example/repos/o/r", {
    headers: { Authorization: "Bearer caller-token" },
  });
  await apiFetch("http://api.github.com/repos/o/r");
  await apiFetch("https://api.github.com:8443/repos/o/r");
  await apiFetch("https://user:pass@api.github.com/repos/o/r");

  assert.deepEqual(seen, [
    {
      url: "https://api.github.com/repos/o/r",
      auth: "Bearer scoped-token",
      redirect: "manual",
    },
    {
      url: "https://evil.example/repos/o/r",
      auth: null,
      redirect: "manual",
    },
    {
      url: "http://api.github.com/repos/o/r",
      auth: null,
      redirect: "manual",
    },
    {
      url: "https://api.github.com:8443/repos/o/r",
      auth: null,
      redirect: "manual",
    },
    {
      url: "https://user:pass@api.github.com/repos/o/r",
      auth: null,
      redirect: "manual",
    },
  ]);
});
