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
      behind_by: 0,
      merge_base_commit: { sha: "c".repeat(40) },
    },
    { status: "behind", behind_by: 1, merge_base_commit: { sha: tip } },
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
      behind_by: 1,
      merge_base_commit: { sha: commit },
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

test("a compare result outside the strict membership rule is unknown", async () => {
  for (const compare of [
    { status: "ahead", behind_by: 1, merge_base_commit: { sha: commit } },
    { status: "identical", behind_by: 0, merge_base_commit: { sha: commit } },
    { status: "ahead", behind_by: 0, merge_base_commit: {} },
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
