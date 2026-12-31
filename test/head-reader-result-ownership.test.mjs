import assert from "node:assert/strict";
import test from "node:test";
import {
  createHeadReader,
  packet,
} from "../packages/connectors/src/git-protocol.ts";

const COMMIT_1 = "1111111111111111111111111111111111111111";
const COMMIT_2 = "2222222222222222222222222222222222222222";
const COMMIT_3 = "3333333333333333333333333333333333333333";

function v2HeadReply(commit, branch) {
  const symref = branch ? ` symref-target:refs/heads/${branch}` : "";
  return Buffer.concat([
    packet(`${commit} HEAD${symref}\n`),
    Buffer.from("0000"),
  ]);
}

function streamResponse(bytes, status = 200, headers = {}) {
  const map = new Map(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get(name) {
        return map.get(name.toLowerCase()) ?? null;
      },
    },
    body: new ReadableStream({
      start(controller) {
        if (bytes.length > 0) controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

test("createHeadReader isolates concurrent waiters, cache entries, warm hits, and refreshes", async () => {
  const keepMs = 5 * 60 * 1000;
  let now = 10_000;
  let calls = 0;
  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const reader = createHeadReader({
    now: () => now,
    keepMs,
    fetch: async (_url, init) => {
      calls++;
      assert.equal(init.headers["Git-Protocol"], "version=2");
      if (calls === 1) {
        await firstGate;
        return streamResponse(v2HeadReply(COMMIT_1, "main"));
      }
      if (calls === 2) {
        return streamResponse(v2HeadReply(COMMIT_2, "release"));
      }
      if (calls === 3) {
        return streamResponse(Buffer.alloc(0), 500);
      }
      return streamResponse(v2HeadReply(COMMIT_3, null));
    },
  });

  // Two concurrent callers with different spellings share one in-flight request.
  const firstPending = reader("Owner/Repo");
  const secondPending = reader("github.com/owner/repo");
  assert.equal(calls, 1);

  releaseFirst();
  const [first, second] = await Promise.all([firstPending, secondPending]);
  assert.equal(calls, 1);
  assert.notEqual(first, second);
  assert.deepEqual(first, { commit: COMMIT_1, branch: "main" });
  assert.deepEqual(second, { commit: COMMIT_1, branch: "main" });

  // Mutating one concurrent result must not affect the other waiter or the cache.
  first.commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  first.branch = "corrupted-concurrent";
  assert.deepEqual(second, { commit: COMMIT_1, branch: "main" });

  // Alternate repository spelling hits the cache with uncorrupted data.
  const warmAlt = await reader("OWNER/repo");
  assert.equal(calls, 1);
  assert.notEqual(warmAlt, first);
  assert.notEqual(warmAlt, second);
  assert.deepEqual(warmAlt, { commit: COMMIT_1, branch: "main" });

  // Mutating the warm cache hit must not affect the next warm hit.
  warmAlt.commit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  warmAlt.branch = "corrupted-warm";

  now += keepMs - 1;
  const nextWarm = await reader("github.com/Owner/REPO");
  assert.equal(calls, 1);
  assert.notEqual(nextWarm, warmAlt);
  assert.notEqual(nextWarm, second);
  assert.deepEqual(nextWarm, { commit: COMMIT_1, branch: "main" });

  // First request at expiry boundary refreshes and returns a fresh object.
  now += 1;
  const refreshed = await reader("owner/repo");
  assert.equal(calls, 2);
  assert.notEqual(refreshed, nextWarm);
  assert.deepEqual(refreshed, { commit: COMMIT_2, branch: "release" });

  // Failure after expiry rejects, is not cached, and retry succeeds cleanly.
  now += keepMs;
  await assert.rejects(
    () => reader("github.com/owner/repo"),
    (error) => error.kind === "bad-response",
  );
  assert.equal(calls, 3);

  const retried = await reader("owner/repo");
  assert.equal(calls, 4);
  assert.deepEqual(retried, { commit: COMMIT_3, branch: null });

  retried.commit = "cccccccccccccccccccccccccccccccccccccccc";
  retried.branch = "corrupted-after-retry";

  const afterRetryWarm = await reader("Owner/Repo");
  assert.equal(calls, 4);
  assert.notEqual(afterRetryWarm, retried);
  assert.deepEqual(afterRetryWarm, { commit: COMMIT_3, branch: null });
});

test("createHeadReader isolates concurrent waiters when caching is disabled", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  const reader = createHeadReader({
    now: () => 1_000,
    keepMs: 0,
    fetch: async () => {
      calls++;
      if (calls === 1) await gate;
      return streamResponse(v2HeadReply(COMMIT_1, "main"));
    },
  });

  const p1 = reader("org/name");
  const p2 = reader("github.com/ORG/NAME");
  assert.equal(calls, 1);

  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.notEqual(r1, r2);
  r1.commit = "dddddddddddddddddddddddddddddddddddddddd";
  r1.branch = "mutated";
  assert.deepEqual(r2, { commit: COMMIT_1, branch: "main" });

  // With keepMs = 0, next call issues a fresh request.
  const r3 = await reader("org/name");
  assert.equal(calls, 2);
  assert.deepEqual(r3, { commit: COMMIT_1, branch: "main" });
});
