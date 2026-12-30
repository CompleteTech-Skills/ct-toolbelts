import test from "node:test";
import assert from "node:assert/strict";
import {
  createMembershipCheck,
  isTrustedCommit,
} from "../packages/core/src/commit-membership.ts";

const repository = "completeTech-skills/ct-toolbelts";
const normalizedRepository = "completetech-skills/ct-toolbelts";
const commit = "a".repeat(40);
const tip = "b".repeat(40);
const branch = "main/release";

function response(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

function defaultFetch(
  compareBody = {
    status: "ahead",
    ahead_by: 1,
    behind_by: 0,
    merge_base_commit: { sha: commit },
  },
) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    if (String(url).endsWith(`/repos/${normalizedRepository}`)) {
      return response(200, {
        full_name: normalizedRepository,
        default_branch: branch,
      });
    }
    if (String(url).includes("/branches/")) {
      return response(200, { commit: { sha: tip } });
    }
    if (String(url).includes("/compare/")) return response(200, compareBody);
    throw new Error(`Unexpected URL: ${url}`);
  };
  return { fetch, calls };
}

test("default tip is a member without compare and accepts both repository forms", async () => {
  const calls = [];
  const check = createMembershipCheck({
    now: () => 1000,
    fetch: async (url, options) => {
      calls.push({ url: String(url), options });
      if (String(url).endsWith(`/repos/${normalizedRepository}`)) {
        return response(200, {
          full_name: normalizedRepository,
          default_branch: "main",
        });
      }
      return response(200, { commit: { sha: commit } });
    },
  });
  const result = await check(`github.com/${repository}`, commit.toUpperCase());
  assert.deepEqual(result, { status: "member", branch: "main", tip: commit });
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ options }) => options.redirect === "manual"));
  assert.ok(
    calls.every(
      ({ options }) =>
        !Object.keys(options.headers ?? {}).some(
          (key) => key.toLowerCase() === "authorization",
        ),
    ),
  );
  assert.equal(isTrustedCommit(result), true);
});

test("reachable ancestor is a member only with exact merge base and zero behind", async () => {
  const { fetch } = defaultFetch();
  const result = await createMembershipCheck({ fetch, now: () => 1 })(
    repository,
    commit,
  );
  assert.deepEqual(result, { status: "member", branch, tip });
  assert.equal(isTrustedCommit(result), true);
});

test("fork-only and fork commits based on the tip are refused", async () => {
  for (const compare of [
    {
      status: "diverged",
      ahead_by: 1,
      behind_by: 1,
      merge_base_commit: { sha: "c".repeat(40) },
    },
    {
      status: "behind",
      ahead_by: 0,
      behind_by: 1,
      merge_base_commit: { sha: tip },
    },
  ]) {
    const { fetch } = defaultFetch(compare);
    const result = await createMembershipCheck({ fetch, now: () => 1 })(
      repository,
      commit,
    );
    assert.equal(result.status, "not-member");
    assert.equal(isTrustedCommit(result), false);
  }
});

test("negative answer refreshes a remembered tip before comparing", async () => {
  let branchReads = 0;
  const fetch = async (url) => {
    const value = String(url);
    if (value.endsWith(`/repos/${normalizedRepository}`))
      return response(200, {
        full_name: normalizedRepository,
        default_branch: "main",
      });
    if (value.includes("/branches/")) {
      branchReads++;
      return response(200, { commit: { sha: tip } });
    }
    return response(200, {
      status: "behind",
      ahead_by: 0,
      behind_by: 1,
      merge_base_commit: { sha: tip },
    });
  };
  const check = createMembershipCheck({ fetch, now: () => 10_000 });
  await check(repository, tip);
  assert.equal((await check(repository, "d".repeat(40))).status, "not-member");
  assert.equal(branchReads, 2);
});

test("cached tip saves repository and branch requests for another commit", async () => {
  const { fetch, calls } = defaultFetch();
  const check = createMembershipCheck({ fetch, now: () => 1 });
  await check(repository, commit);
  const before = calls.length;
  await check(repository, "d".repeat(40));
  assert.equal(calls.length - before, 1);
});

test("moved repository is unknown", async () => {
  const check = createMembershipCheck({
    now: () => 1,
    fetch: async () =>
      response(200, { full_name: "someone/other", default_branch: "main" }),
  });
  assert.deepEqual(await check(repository, commit), {
    status: "unknown",
    reason: "moved",
  });
});

test("offline, rate limited, redirects, missing repository, and malformed data stay untrusted", async () => {
  const cases = [
    [
      async () => {
        throw new TypeError("offline");
      },
      "offline",
    ],
    [async () => response(429, {}, { "retry-after": "30" }), "rate-limited"],
    [
      async () =>
        response(
          403,
          {},
          { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "42" },
        ),
      "rate-limited",
    ],
    [async () => new Response(null, { status: 302 }), "moved"],
    [async () => response(404, {}), "not-found"],
    [async () => new Response("not json", { status: 200 }), "invalid-response"],
  ];
  for (const [fetch, reason] of cases) {
    const result = await createMembershipCheck({ fetch, now: () => 1000 })(
      repository,
      commit,
    );
    assert.equal(result.status, "unknown", reason);
    assert.equal(result.reason, reason);
    assert.equal(isTrustedCommit(result), false);
  }
});

test("request timeout is reported as offline", async () => {
  const result = await createMembershipCheck({
    fetch: async () => new Promise(() => {}),
    now: () => 1,
    timeoutMs: 1,
  })(repository, commit);
  assert.deepEqual(result, { status: "unknown", reason: "offline" });
  assert.equal(isTrustedCommit(result), false);
});

test("body timeouts and network failures are offline", async () => {
  for (const fetch of [
    async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }),
    async (_url, { signal }) => ({
      ok: true,
      status: 200,
      json: () =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          ),
        ),
    }),
    async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new TypeError("network error");
      },
    }),
  ]) {
    const result = await createMembershipCheck({
      fetch,
      now: () => 1,
      timeoutMs: 10,
    })(repository, commit);
    assert.deepEqual(result, { status: "unknown", reason: "offline" });
  }
});

test("contradictory compare data cannot establish a negative", async () => {
  for (const compare of [
    {
      status: "diverged",
      ahead_by: 1,
      behind_by: 0,
      merge_base_commit: { sha: "c".repeat(40) },
    },
    {
      status: "diverged",
      ahead_by: 0,
      behind_by: 1,
      merge_base_commit: { sha: "c".repeat(40) },
    },
    {
      status: "diverged",
      ahead_by: 1,
      behind_by: 1,
      merge_base_commit: { sha: tip },
    },
    {
      status: "behind",
      ahead_by: 1,
      behind_by: 1,
      merge_base_commit: { sha: tip },
    },
    {
      status: "behind",
      ahead_by: 0,
      behind_by: -1,
      merge_base_commit: { sha: tip },
    },
    {
      status: "behind",
      ahead_by: 0,
      behind_by: 1,
      merge_base_commit: { sha: commit },
    },
    {
      status: "behind",
      ahead_by: 0,
      behind_by: 1,
      merge_base_commit: { sha: "bad" },
    },
    { status: "behind", behind_by: 1, merge_base_commit: { sha: tip } },
  ]) {
    const { fetch, calls } = defaultFetch(compare);
    assert.deepEqual(
      await createMembershipCheck({ fetch, now: () => 1 })(repository, commit),
      { status: "unknown", reason: "invalid-response" },
    );
    assert.equal(calls.length, 3);
  }
});

test("a compare result outside the strict membership rule is unknown", async () => {
  for (const compare of [
    {
      status: "ahead",
      ahead_by: 1,
      behind_by: 1,
      merge_base_commit: { sha: commit },
    },
    {
      status: "identical",
      ahead_by: 0,
      behind_by: 0,
      merge_base_commit: { sha: commit },
    },
    { status: "ahead", ahead_by: 1, behind_by: 0, merge_base_commit: {} },
  ]) {
    const { fetch } = defaultFetch(compare);
    assert.equal(
      (await createMembershipCheck({ fetch, now: () => 1 })(repository, commit))
        .status,
      "unknown",
    );
  }
});

test("rejects short IDs and malformed inputs before any request", async () => {
  let requests = 0;
  const check = createMembershipCheck({
    fetch: async () => {
      requests++;
      return response(200, {});
    },
    now: () => 1,
  });
  for (const [repo, sha] of [
    [repository, "abc123"],
    [repository, "g".repeat(40)],
    ["owner/name/extra", commit],
    ["https://github.com/owner/name", commit],
    ["owner", commit],
  ]) {
    await assert.rejects(check(repo, sha), TypeError);
  }
  assert.equal(requests, 0);
});

test("rejects dot path segments as repository names before any request", async () => {
  let requests = 0;
  const check = createMembershipCheck({
    fetch: async () => {
      requests++;
      return response(404, {});
    },
    now: () => 1,
  });
  for (const repo of [
    "owner/.",
    "owner/..",
    "github.com/owner/.",
    "github.com/owner/..",
  ]) {
    await assert.rejects(check(repo, commit), TypeError);
  }
  assert.equal(requests, 0);
});
