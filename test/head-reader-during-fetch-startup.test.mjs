import assert from "node:assert/strict";
import test from "node:test";
import {
  createHeadReader,
  packet,
} from "../packages/connectors/src/git-protocol.ts";

const COMMIT_1 = "11".repeat(20);
const COMMIT_2 = "22".repeat(20);
const COMMIT_OTHER = "33".repeat(20);

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function v2HeadReply(commit, branch) {
  const symref = branch ? ` symref-target:refs/heads/${branch}` : "";
  return Buffer.concat([
    packet(`${commit} HEAD${symref}\n`),
    Buffer.from("0000"),
  ]);
}

function streamResponse(bytes, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: () => null,
    },
    body: new ReadableStream({
      start(controller) {
        if (bytes.length > 0) controller.enqueue(bytes);
        controller.close();
      },
    }),
  };
}

function repoFromUrl(url) {
  const match =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\.git\/git-upload-pack$/.exec(url);
  assert.ok(match, `Unexpected git-upload-pack URL: ${url}`);
  return `${decodeURIComponent(match[1]).toLowerCase()}/${decodeURIComponent(match[2]).toLowerCase()}`;
}

test("re-entrant lookup during fetch startup shares one dispatch, isolates results, and expires from completion", async () => {
  const keepMs = 10_000;
  let now = 1_000;
  let calls = 0;
  let reentrantPromise;
  const firstGate = createDeferred();
  const secondGate = createDeferred();

  const reader = createHeadReader({
    now: () => now,
    keepMs,
    fetch: (url, init) => {
      assert.equal(init.headers["Git-Protocol"], "version=2");
      calls++;
      if (calls === 1) {
        reentrantPromise = reader("github.com/OWNER/Repo");
        return firstGate.promise;
      }
      return secondGate.promise;
    },
  });

  // First request starts immediately inside reader().
  const firstPromise = reader("owner/repo");
  assert.equal(calls, 1);
  assert.ok(reentrantPromise);

  // Advance clock past keepMs relative to request start; expiry must count from completion.
  now = 15_000;
  firstGate.resolve(streamResponse(v2HeadReply(COMMIT_1, "main")));
  const [first, second] = await Promise.all([firstPromise, reentrantPromise]);
  assert.equal(calls, 1);
  assert.notEqual(first, second);
  assert.deepEqual(first, { commit: COMMIT_1, branch: "main" });
  assert.deepEqual(second, { commit: COMMIT_1, branch: "main" });

  // Mutating one result must not affect the other or the cached entry.
  first.commit = "aa".repeat(20);
  first.branch = "mutated";
  assert.deepEqual(second, { commit: COMMIT_1, branch: "main" });

  // Still warm just before completion + keepMs (25_000).
  now = 24_999;
  const warm = await reader("github.com/Owner/REPO");
  assert.equal(calls, 1);
  assert.notEqual(warm, second);
  assert.deepEqual(warm, { commit: COMMIT_1, branch: "main" });

  // Fresh request at expiry boundary.
  now = 25_000;
  const refreshPromise = reader("owner/repo");
  assert.equal(calls, 2);
  secondGate.resolve(streamResponse(v2HeadReply(COMMIT_2, "release")));
  const refreshed = await refreshPromise;
  assert.deepEqual(refreshed, { commit: COMMIT_2, branch: "release" });
});

test("re-entrant lookup during fetch startup shares one dispatch with keepMs zero", async () => {
  let now = 5_000;
  let calls = 0;
  let reentrantPromise;
  const firstGate = createDeferred();
  const secondGate = createDeferred();

  const reader = createHeadReader({
    now: () => now,
    keepMs: 0,
    fetch: () => {
      calls++;
      if (calls === 1) {
        reentrantPromise = reader("Owner/Repo");
        return firstGate.promise;
      }
      return secondGate.promise;
    },
  });

  const firstPromise = reader("github.com/owner/repo");
  assert.equal(calls, 1);
  assert.ok(reentrantPromise);

  firstGate.resolve(streamResponse(v2HeadReply(COMMIT_1, "main")));
  const [first, second] = await Promise.all([firstPromise, reentrantPromise]);
  assert.equal(calls, 1);
  assert.notEqual(first, second);
  first.branch = "changed";
  assert.deepEqual(second, { commit: COMMIT_1, branch: "main" });

  // With keepMs zero, the next call dispatches immediately at the same clock tick.
  const nextPromise = reader("github.com/OWNER/REPO");
  assert.equal(calls, 2);
  secondGate.resolve(streamResponse(v2HeadReply(COMMIT_2, "next")));
  assert.deepEqual(await nextPromise, { commit: COMMIT_2, branch: "next" });
});

test("synchronous failure during fetch startup rejects both waiters and allows retry", async () => {
  let now = 1_000;
  let calls = 0;
  let reentrantPromise;

  const reader = createHeadReader({
    now: () => now,
    keepMs: 10_000,
    fetch: () => {
      calls++;
      if (calls === 1) {
        reentrantPromise = reader("github.com/ORG/NAME");
        throw new Error("sync transport failure");
      }
      return Promise.resolve(streamResponse(v2HeadReply(COMMIT_2, "main")));
    },
  });

  const firstPromise = reader("org/name");
  assert.equal(calls, 1);
  assert.ok(reentrantPromise);

  const [firstOutcome, secondOutcome] = await Promise.allSettled([
    firstPromise,
    reentrantPromise,
  ]);
  assert.equal(calls, 1);
  assert.equal(firstOutcome.status, "rejected");
  assert.equal(secondOutcome.status, "rejected");
  assert.equal(firstOutcome.reason.kind, "offline");
  assert.equal(secondOutcome.reason.kind, "offline");

  const retried = await reader("org/name");
  assert.equal(calls, 2);
  assert.deepEqual(retried, { commit: COMMIT_2, branch: "main" });
});

test("rejected response during fetch startup rejects both waiters and allows retry", async () => {
  let now = 2_000;
  let calls = 0;
  let reentrantPromise;
  const firstGate = createDeferred();

  const reader = createHeadReader({
    now: () => now,
    keepMs: 10_000,
    fetch: () => {
      calls++;
      if (calls === 1) {
        reentrantPromise = reader("Alpha/One");
        return firstGate.promise;
      }
      return Promise.resolve(streamResponse(v2HeadReply(COMMIT_2, "trunk")));
    },
  });

  const firstPromise = reader("github.com/alpha/one");
  assert.equal(calls, 1);
  assert.ok(reentrantPromise);

  firstGate.resolve(streamResponse(Buffer.alloc(0), 500));
  const [firstOutcome, secondOutcome] = await Promise.allSettled([
    firstPromise,
    reentrantPromise,
  ]);
  assert.equal(calls, 1);
  assert.equal(firstOutcome.status, "rejected");
  assert.equal(secondOutcome.status, "rejected");
  assert.equal(firstOutcome.reason.kind, "bad-response");
  assert.equal(secondOutcome.reason.kind, "bad-response");

  const retried = await reader("github.com/ALPHA/ONE");
  assert.equal(calls, 2);
  assert.deepEqual(retried, { commit: COMMIT_2, branch: "trunk" });
});

test("different repository started during fetch startup makes progress independently", async () => {
  let now = 3_000;
  const counts = new Map([
    ["alpha/one", 0],
    ["beta/two", 0],
  ]);
  const alphaGate = createDeferred();
  const betaGate = createDeferred();
  let betaPromise;
  let alphaSettled = false;

  const reader = createHeadReader({
    now: () => now,
    keepMs: 10_000,
    fetch: (url) => {
      const repo = repoFromUrl(url);
      counts.set(repo, (counts.get(repo) ?? 0) + 1);
      if (repo === "alpha/one") {
        betaPromise = reader("github.com/BETA/Two");
        return alphaGate.promise;
      }
      return betaGate.promise;
    },
  });

  const alphaPromise = reader("alpha/one").finally(() => {
    alphaSettled = true;
  });
  assert.equal(counts.get("alpha/one"), 1);
  assert.equal(counts.get("beta/two"), 1);
  assert.ok(betaPromise);

  // Beta completes while alpha is still pending.
  betaGate.resolve(streamResponse(v2HeadReply(COMMIT_OTHER, "develop")));
  const betaResult = await betaPromise;
  assert.deepEqual(betaResult, { commit: COMMIT_OTHER, branch: "develop" });
  assert.equal(alphaSettled, false);

  alphaGate.resolve(streamResponse(v2HeadReply(COMMIT_1, "main")));
  const alphaResult = await alphaPromise;
  assert.deepEqual(alphaResult, { commit: COMMIT_1, branch: "main" });
  assert.equal(counts.get("alpha/one"), 1);
  assert.equal(counts.get("beta/two"), 1);
});
