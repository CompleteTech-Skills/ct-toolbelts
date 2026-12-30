import test from "node:test";
import assert from "node:assert/strict";
import {
  checkStar,
  countsAsStarred,
  requestText,
  shouldAskPermission,
} from "../packages/core/src/star-check.ts";

const VALID_REPO = "CompleteTech-Skills/ct-toolbelts";
const SECRET_TOKEN = "ghp_synthetic_secret_token_value_123456";

function mockResponse(status) {
  return new Response(null, { status });
}

test("shouldAskPermission returns true only for not-asked", () => {
  assert.equal(shouldAskPermission("not-asked"), true);
  assert.equal(shouldAskPermission("granted"), false);
  assert.equal(shouldAskPermission("denied"), false);
});

test("without granted permission, checkStar returns unknown without calling getToken or fetch", async () => {
  for (const permission of ["not-asked", "denied"]) {
    let tokenCalls = 0;
    let fetchCalls = 0;
    const answer = await checkStar({
      repo: VALID_REPO,
      permission,
      async getToken() {
        tokenCalls += 1;
        return SECRET_TOKEN;
      },
      async fetch() {
        fetchCalls += 1;
        return mockResponse(204);
      },
      timeoutMs: 1000,
    });
    assert.equal(answer, "unknown");
    assert.equal(tokenCalls, 0);
    assert.equal(fetchCalls, 0);
  }
});

test("missing or empty token returns unknown without making a request", async () => {
  for (const token of [null, "", "   "]) {
    let fetchCalls = 0;
    const answer = await checkStar({
      repo: VALID_REPO,
      permission: "granted",
      async getToken() {
        return token;
      },
      async fetch() {
        fetchCalls += 1;
        return mockResponse(204);
      },
      timeoutMs: 1000,
    });
    assert.equal(answer, "unknown");
    assert.equal(fetchCalls, 0);
  }
});

test("getToken rejection returns unknown without making a request or leaking token", async () => {
  let fetchCalls = 0;
  const answer = await checkStar({
    repo: VALID_REPO,
    permission: "granted",
    async getToken() {
      throw new Error(`failed to read ${SECRET_TOKEN}`);
    },
    async fetch() {
      fetchCalls += 1;
      return mockResponse(204);
    },
    timeoutMs: 1000,
  });
  assert.equal(answer, "unknown");
  assert.equal(fetchCalls, 0);
});

test("invalid repo names throw TypeError before getToken or fetch", async () => {
  const badRepos = [
    "",
    "owner",
    "owner/",
    "/name",
    "a/b/c",
    "./name",
    "../name",
    "owner/.",
    "owner/..",
    "owner/name?extra=1",
    "owner/name#frag",
    "owner/name space",
    "https://github.com/owner/name",
    "owner/name\\other",
  ];
  for (const repo of badRepos) {
    let tokenCalls = 0;
    let fetchCalls = 0;
    await assert.rejects(
      () =>
        checkStar({
          repo,
          permission: "granted",
          async getToken() {
            tokenCalls += 1;
            return SECRET_TOKEN;
          },
          async fetch() {
            fetchCalls += 1;
            return mockResponse(204);
          },
          timeoutMs: 1000,
        }),
      TypeError,
      `expected TypeError for repo=${JSON.stringify(repo)}`,
    );
    assert.equal(tokenCalls, 0);
    assert.equal(fetchCalls, 0);
  }
});

test("204 is starred and sends one GET with manual redirect and Authorization header only", async () => {
  const calls = [];
  const answer = await checkStar({
    repo: VALID_REPO,
    permission: "granted",
    async getToken() {
      return SECRET_TOKEN;
    },
    async fetch(url, init) {
      calls.push({ url, init });
      return mockResponse(204);
    },
    timeoutMs: 1000,
  });
  assert.equal(answer, "starred");
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, `https://api.github.com/user/starred/${VALID_REPO}`);
  assert.equal(init.method, "GET");
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers.Authorization, `Bearer ${SECRET_TOKEN}`);
  assert.equal(String(url).includes(SECRET_TOKEN), false);
  assert.equal(answer.includes(SECRET_TOKEN), false);
  for (const [key, value] of Object.entries(init.headers)) {
    if (key.toLowerCase() !== "authorization") {
      assert.equal(String(value).includes(SECRET_TOKEN), false);
    }
  }
});

test("404 is not-starred", async () => {
  let calls = 0;
  const answer = await checkStar({
    repo: VALID_REPO,
    permission: "granted",
    async getToken() {
      return SECRET_TOKEN;
    },
    async fetch(_url, init) {
      calls += 1;
      assert.equal(init.method, "GET");
      return mockResponse(404);
    },
    timeoutMs: 1000,
  });
  assert.equal(answer, "not-starred");
  assert.equal(calls, 1);
});

test("every non-204/404 status, redirect, fetch error, and timeout returns unknown with no retry", async () => {
  const statuses = [200, 301, 302, 307, 308, 401, 403, 429, 500, 502, 503];
  for (const status of statuses) {
    let calls = 0;
    const answer = await checkStar({
      repo: VALID_REPO,
      permission: "granted",
      async getToken() {
        return SECRET_TOKEN;
      },
      async fetch() {
        calls += 1;
        return new Response(null, {
          status,
          headers:
            status >= 300 && status < 400
              ? { Location: "https://example.invalid/" }
              : undefined,
        });
      },
      timeoutMs: 1000,
    });
    assert.equal(answer, "unknown", `expected unknown for status ${status}`);
    assert.equal(calls, 1);
  }

  let errorCalls = 0;
  const errorAnswer = await checkStar({
    repo: VALID_REPO,
    permission: "granted",
    async getToken() {
      return SECRET_TOKEN;
    },
    async fetch() {
      errorCalls += 1;
      throw new Error(`network failure ${SECRET_TOKEN}`);
    },
    timeoutMs: 1000,
  });
  assert.equal(errorAnswer, "unknown");
  assert.equal(errorCalls, 1);

  let timeoutCalls = 0;
  const timeoutAnswer = await checkStar({
    repo: VALID_REPO,
    permission: "granted",
    async getToken() {
      return SECRET_TOKEN;
    },
    async fetch(_url, init) {
      timeoutCalls += 1;
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    },
    timeoutMs: 25,
  });
  assert.equal(timeoutAnswer, "unknown");
  assert.equal(timeoutCalls, 1);
});

test("token containing CR or LF is refused without sending a request", async () => {
  let fetchCalls = 0;
  const answer = await checkStar({
    repo: VALID_REPO,
    permission: "granted",
    async getToken() {
      return `${SECRET_TOKEN}\r\nX-Injected: 1`;
    },
    async fetch() {
      fetchCalls += 1;
      return mockResponse(204);
    },
    timeoutMs: 1000,
  });
  assert.equal(answer, "unknown");
  assert.equal(fetchCalls, 0);
});

test("countsAsStarred honors answer and counts click only when unknown", () => {
  assert.equal(countsAsStarred("starred", false), true);
  assert.equal(countsAsStarred("starred", true), true);
  assert.equal(countsAsStarred("not-starred", false), false);
  assert.equal(countsAsStarred("not-starred", true), false);
  assert.equal(countsAsStarred("unknown", false), false);
  assert.equal(countsAsStarred("unknown", true), true);
});

test("requestText formats prompt for starred, not-starred, and unknown", () => {
  assert.equal(requestText("starred", "Star the repository."), null);
  assert.equal(
    requestText("not-starred", "Star the repository."),
    "Star the repository.",
  );
  assert.equal(
    requestText("unknown", "Star the repository."),
    "If you haven't already, star the repository.",
  );
  assert.equal(
    requestText("unknown", "Please star it."),
    "If you haven't already, please star it.",
  );
  assert.equal(requestText("unknown", ""), "If you haven't already, ");
});
