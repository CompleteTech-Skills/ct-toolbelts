import assert from "node:assert/strict";
import test from "node:test";
import {
  createHeadReader,
  packet,
  readPackets,
} from "../packages/connectors/src/git-protocol.ts";

const REPO_ALPHA = "alpha/one";
const REPO_BETA = "beta/two";

const COMMIT_A1 = "a1".repeat(20);
const COMMIT_A2 = "a2".repeat(20);
const COMMIT_A3 = "a3".repeat(20);
const COMMIT_B1 = "b1".repeat(20);
const COMMIT_B2 = "b2".repeat(20);
const COMMIT_B3 = "b3".repeat(20);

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

function assertLsRefsRequest(init) {
  assert.equal(init.method, "POST");
  assert.equal(init.headers["Git-Protocol"], "version=2");
  assert.equal(init.headers.authorization, undefined);
  assert.deepEqual(
    readPackets(init.body).map((entry) =>
      entry.kind === "data"
        ? Buffer.from(entry.data).toString("utf8")
        : entry.kind,
    ),
    [
      "command=ls-refs\n",
      "object-format=sha1\n",
      "delimiter",
      "symrefs\n",
      "ref-prefix HEAD\n",
      "flush",
    ],
  );
}

function createFixtureFetch() {
  const queues = new Map([
    [REPO_ALPHA, []],
    [REPO_BETA, []],
  ]);
  const counts = new Map([
    [REPO_ALPHA, 0],
    [REPO_BETA, 0],
  ]);

  function enqueue(repo) {
    const deferred = createDeferred();
    queues.get(repo).push(deferred);
    return deferred;
  }

  async function fetch(url, init) {
    assertLsRefsRequest(init);
    const repo = repoFromUrl(url);
    assert.ok(counts.has(repo), `Unexpected repository: ${repo}`);
    counts.set(repo, counts.get(repo) + 1);
    const deferred = queues.get(repo).shift();
    assert.ok(deferred, `No deferred response queued for ${repo}`);
    return deferred.promise;
  }

  return { fetch, enqueue, counts };
}

test("createHeadReader handles overlapping expiries, out-of-order refreshes, failure retry, and completion-based expiry", async () => {
  const keepMs = 10_000;
  let now = 1_000;
  const fixture = createFixtureFetch();
  const reader = createHeadReader({
    now: () => now,
    keepMs,
    fetch: fixture.fetch,
  });

  // Phase 1: Populate both caches so they expire at different times.
  const alphaSeed = fixture.enqueue(REPO_ALPHA);
  const alphaSeedPromise = reader("Alpha/One");
  assert.equal(fixture.counts.get(REPO_ALPHA), 1);
  assert.equal(fixture.counts.get(REPO_BETA), 0);

  now = 1_500;
  alphaSeed.resolve(streamResponse(v2HeadReply(COMMIT_A1, "main")));
  assert.deepEqual(await alphaSeedPromise, {
    commit: COMMIT_A1,
    branch: "main",
  });

  now = 2_000;
  const betaSeed = fixture.enqueue(REPO_BETA);
  const betaSeedPromise = reader("github.com/beta/two");
  assert.equal(fixture.counts.get(REPO_ALPHA), 1);
  assert.equal(fixture.counts.get(REPO_BETA), 1);

  now = 5_000;
  betaSeed.resolve(streamResponse(v2HeadReply(COMMIT_B1, "main")));
  assert.deepEqual(await betaSeedPromise, {
    commit: COMMIT_B1,
    branch: "main",
  });

  // Just before alpha expires (1_500 + 10_000 = 11_500), both entries are warm.
  now = 11_499;
  assert.deepEqual(await reader("github.com/alpha/one"), {
    commit: COMMIT_A1,
    branch: "main",
  });
  assert.deepEqual(await reader("Beta/Two"), {
    commit: COMMIT_B1,
    branch: "main",
  });
  assert.equal(fixture.counts.get(REPO_ALPHA), 1);
  assert.equal(fixture.counts.get(REPO_BETA), 1);

  // Phase 2: Alpha expires first; two callers share its refresh while beta expires and resolves first.
  now = 11_500;
  const alphaRefresh = fixture.enqueue(REPO_ALPHA);
  const alphaWaiter1 = reader("Alpha/One");
  const alphaWaiter2 = reader("github.com/alpha/one");
  assert.equal(fixture.counts.get(REPO_ALPHA), 2);
  assert.equal(fixture.counts.get(REPO_BETA), 1);

  // Beta is still cached until 5_000 + 10_000 = 15_000.
  now = 14_999;
  assert.deepEqual(await reader(REPO_BETA), {
    commit: COMMIT_B1,
    branch: "main",
  });
  assert.equal(fixture.counts.get(REPO_BETA), 1);

  now = 15_000;
  const betaRefresh = fixture.enqueue(REPO_BETA);
  const betaRefreshPromise = reader(REPO_BETA);
  assert.equal(fixture.counts.get(REPO_ALPHA), 2);
  assert.equal(fixture.counts.get(REPO_BETA), 2);

  // Resolve the second refresh (beta) first at t = 18_000.
  let alphaSettled = false;
  void alphaWaiter1.finally(() => {
    alphaSettled = true;
  });

  now = 18_000;
  betaRefresh.resolve(streamResponse(v2HeadReply(COMMIT_B2, "release")));
  assert.deepEqual(await betaRefreshPromise, {
    commit: COMMIT_B2,
    branch: "release",
  });
  assert.equal(alphaSettled, false);

  // Resolve alpha after a wait longer than keepMs since the request started (22_000 - 11_500 = 10_500 > 10_000).
  now = 22_000;
  alphaRefresh.resolve(streamResponse(v2HeadReply(COMMIT_A2, "trunk")));
  const [alphaRes1, alphaRes2] = await Promise.all([
    alphaWaiter1,
    alphaWaiter2,
  ]);
  assert.notEqual(alphaRes1, alphaRes2);
  assert.deepEqual(alphaRes1, { commit: COMMIT_A2, branch: "trunk" });
  assert.deepEqual(alphaRes2, { commit: COMMIT_A2, branch: "trunk" });
  assert.equal(fixture.counts.get(REPO_ALPHA), 2);
  assert.equal(fixture.counts.get(REPO_BETA), 2);

  // Expiry is measured from successful completion:
  // beta completed at 18_000 -> expires at 28_000; alpha completed at 22_000 -> expires at 32_000.
  now = 27_999;
  assert.deepEqual(await reader(REPO_BETA), {
    commit: COMMIT_B2,
    branch: "release",
  });
  assert.deepEqual(await reader(REPO_ALPHA), {
    commit: COMMIT_A2,
    branch: "trunk",
  });
  assert.equal(fixture.counts.get(REPO_ALPHA), 2);
  assert.equal(fixture.counts.get(REPO_BETA), 2);

  // Phase 3: Fail beta's refresh, change alpha's default branch, then retry beta.
  now = 28_000;
  const betaFailedRefresh = fixture.enqueue(REPO_BETA);
  const betaFailedPromise = reader("github.com/BETA/two");
  assert.equal(fixture.counts.get(REPO_BETA), 3);

  now = 29_000;
  betaFailedRefresh.resolve(streamResponse(Buffer.alloc(0), 500));
  await assert.rejects(
    () => betaFailedPromise,
    (error) => error.kind === "bad-response",
  );

  // Alpha is still warm until 32_000.
  now = 31_999;
  assert.deepEqual(await reader(REPO_ALPHA), {
    commit: COMMIT_A2,
    branch: "trunk",
  });
  assert.equal(fixture.counts.get(REPO_ALPHA), 2);

  // Alpha expires at 32_000 and changes default branch from "trunk" to "next".
  now = 32_000;
  const alphaBranchChange = fixture.enqueue(REPO_ALPHA);
  const alphaBranchChangePromise = reader(REPO_ALPHA);
  assert.equal(fixture.counts.get(REPO_ALPHA), 3);

  now = 32_500;
  alphaBranchChange.resolve(streamResponse(v2HeadReply(COMMIT_A3, "next")));
  assert.deepEqual(await alphaBranchChangePromise, {
    commit: COMMIT_A3,
    branch: "next",
  });

  // Retrying beta after its failed refresh issues a new request and returns its own branch+commit pair.
  const betaRetry = fixture.enqueue(REPO_BETA);
  const betaRetryPromise = reader(REPO_BETA);
  assert.equal(fixture.counts.get(REPO_BETA), 4);

  now = 33_000;
  betaRetry.resolve(streamResponse(v2HeadReply(COMMIT_B3, "main")));
  assert.deepEqual(await betaRetryPromise, {
    commit: COMMIT_B3,
    branch: "main",
  });

  // Confirm both repositories retain their own branch and commit until their own completion-based expiry.
  now = 42_499;
  assert.deepEqual(await reader(REPO_ALPHA), {
    commit: COMMIT_A3,
    branch: "next",
  });
  assert.deepEqual(await reader(REPO_BETA), {
    commit: COMMIT_B3,
    branch: "main",
  });
  assert.equal(fixture.counts.get(REPO_ALPHA), 3);
  assert.equal(fixture.counts.get(REPO_BETA), 4);

  now = 42_999;
  assert.deepEqual(await reader(REPO_BETA), {
    commit: COMMIT_B3,
    branch: "main",
  });
  assert.equal(fixture.counts.get(REPO_BETA), 4);

  // Alpha expired at 42_500 while beta stayed warm until 43_000.
  const alphaAfterExpiry = fixture.enqueue(REPO_ALPHA);
  const alphaAfterExpiryPromise = reader(REPO_ALPHA);
  assert.equal(fixture.counts.get(REPO_ALPHA), 4);
  assert.equal(fixture.counts.get(REPO_BETA), 4);

  alphaAfterExpiry.resolve(streamResponse(v2HeadReply(COMMIT_A1, "default")));
  assert.deepEqual(await alphaAfterExpiryPromise, {
    commit: COMMIT_A1,
    branch: "default",
  });
  assert.equal(fixture.counts.get(REPO_ALPHA), 4);
  assert.equal(fixture.counts.get(REPO_BETA), 4);
});

test("createHeadReader with keepMs 0 shares pending work without retaining completed answers", async () => {
  let now = 5_000;
  const fixture = createFixtureFetch();
  const reader = createHeadReader({
    now: () => now,
    keepMs: 0,
    fetch: fixture.fetch,
  });

  // Start overlapping pending work for both repositories.
  const alphaPending = fixture.enqueue(REPO_ALPHA);
  const alphaCaller1 = reader("Alpha/One");
  const alphaCaller2 = reader("github.com/alpha/one");

  const betaFirst = fixture.enqueue(REPO_BETA);
  const betaCaller1 = reader(REPO_BETA);

  assert.equal(fixture.counts.get(REPO_ALPHA), 1);
  assert.equal(fixture.counts.get(REPO_BETA), 1);

  // Resolve beta while alpha's two callers are still waiting.
  betaFirst.resolve(streamResponse(v2HeadReply(COMMIT_B1, "develop")));
  assert.deepEqual(await betaCaller1, {
    commit: COMMIT_B1,
    branch: "develop",
  });

  // With keepMs 0, a new beta call immediately fetches again even at the same clock tick.
  const betaSecond = fixture.enqueue(REPO_BETA);
  const betaCaller2 = reader("github.com/BETA/two");
  assert.equal(fixture.counts.get(REPO_BETA), 2);
  assert.equal(fixture.counts.get(REPO_ALPHA), 1);

  betaSecond.resolve(streamResponse(v2HeadReply(COMMIT_B2, "main")));
  assert.deepEqual(await betaCaller2, {
    commit: COMMIT_B2,
    branch: "main",
  });

  // Resolve the shared pending alpha request; both waiters receive matching copies.
  now = 9_000;
  alphaPending.resolve(streamResponse(v2HeadReply(COMMIT_A1, "main")));
  const [alphaRes1, alphaRes2] = await Promise.all([
    alphaCaller1,
    alphaCaller2,
  ]);
  assert.notEqual(alphaRes1, alphaRes2);
  assert.deepEqual(alphaRes1, { commit: COMMIT_A1, branch: "main" });
  assert.deepEqual(alphaRes2, { commit: COMMIT_A1, branch: "main" });
  assert.equal(fixture.counts.get(REPO_ALPHA), 1);

  // After completion, keepMs 0 does not retain alpha's answer either.
  const alphaNext = fixture.enqueue(REPO_ALPHA);
  const alphaCaller3 = reader(REPO_ALPHA);
  assert.equal(fixture.counts.get(REPO_ALPHA), 2);

  alphaNext.resolve(streamResponse(v2HeadReply(COMMIT_A2, "release")));
  assert.deepEqual(await alphaCaller3, {
    commit: COMMIT_A2,
    branch: "release",
  });
  assert.equal(fixture.counts.get(REPO_ALPHA), 2);
  assert.equal(fixture.counts.get(REPO_BETA), 2);
});
