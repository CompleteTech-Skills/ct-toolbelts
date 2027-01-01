import test from "node:test";
import assert from "node:assert/strict";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryStore() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function changingInput(initial, changed) {
  const reads = { text: 0, owner: 0, limit: 0, page: 0 };
  const input = {
    get text() {
      return reads.text++ === 0 ? initial.text : changed.text;
    },
    get owner() {
      return reads.owner++ === 0 ? initial.owner : changed.owner;
    },
    get limit() {
      return reads.limit++ === 0 ? initial.limit : changed.limit;
    },
    get page() {
      return reads.page++ === 0 ? initial.page : changed.page;
    },
  };
  return { input, reads };
}

function flushTurns() {
  return new Promise((resolve) => setImmediate(resolve));
}

test("snapshots request fields once so changing getters stay aligned across interleaved requests, hits, and limits", async () => {
  let now = Date.UTC(2026, 0, 1, 12, 0, 0);
  const cache = createSearchCache({ file: memoryStore(), now: () => now });
  const observed = createCacheRepeatSavings(cache);
  const policy = { saveToDisk: false, keepMs: 1_000, dailyLimit: 3 };

  const leaderReply = deferred();
  const pageTwoReply = deferred();
  const ownerTwoReply = deferred();
  const betaReply = deferred();
  const callbacks = {
    alphaLeader: 0,
    alphaFollower: 0,
    alphaPageTwo: 0,
    alphaOwnerTwo: 0,
    beta: 0,
  };

  const leaderInput = changingInput(
    { text: "  shared-secret-query  ", owner: "org-a", limit: 10, page: 1 },
    { text: "mutated-leader", owner: "mutated-owner", limit: 99, page: 99 },
  );
  const followerInput = changingInput(
    { text: "shared-secret-query", owner: "org-a", limit: 10, page: 1 },
    { text: "mutated-follower", owner: "other-mutated", limit: 77, page: 77 },
  );
  const pageTwoInput = changingInput(
    { text: "shared-secret-query", owner: "org-a", limit: 10, page: 2 },
    { text: "mutated-page-two", owner: "mutated-owner", limit: 55, page: 55 },
  );
  const ownerTwoInput = changingInput(
    { text: "shared-secret-query", owner: "org-b", limit: 10, page: 1 },
    { text: "mutated-owner-two", owner: "mutated-owner", limit: 44, page: 44 },
  );
  const betaInput = changingInput(
    { text: "shared-secret-query", owner: "org-a", limit: 10, page: 1 },
    { text: "mutated-beta", owner: "mutated-owner", limit: 33, page: 33 },
  );

  const leaderPromise = observed.search(
    "alpha",
    leaderInput.input,
    policy,
    () => {
      callbacks.alphaLeader++;
      return leaderReply.promise;
    },
  );
  await flushTurns();

  const followerPromise = observed.search(
    "alpha",
    followerInput.input,
    policy,
    () => {
      callbacks.alphaFollower++;
      return Promise.resolve({ ok: true, results: [{ wrong: true }] });
    },
  );
  const pageTwoPromise = observed.search(
    "alpha",
    pageTwoInput.input,
    policy,
    () => {
      callbacks.alphaPageTwo++;
      return pageTwoReply.promise;
    },
  );
  const ownerTwoPromise = observed.search(
    "alpha",
    ownerTwoInput.input,
    policy,
    () => {
      callbacks.alphaOwnerTwo++;
      return ownerTwoReply.promise;
    },
  );
  const betaPromise = observed.search("beta", betaInput.input, policy, () => {
    callbacks.beta++;
    return betaReply.promise;
  });
  await flushTurns();

  leaderReply.resolve({ ok: true, results: [{ id: "alpha-1" }] });
  pageTwoReply.resolve({ ok: true, results: [{ id: "alpha-2" }] });
  ownerTwoReply.resolve({ ok: true, results: [{ id: "alpha-owner-b" }] });
  betaReply.resolve({ ok: true, results: [{ id: "beta-1" }] });

  const [leader, follower, pageTwo, ownerTwo, beta] = await Promise.all([
    leaderPromise,
    followerPromise,
    pageTwoPromise,
    ownerTwoPromise,
    betaPromise,
  ]);

  assert.deepEqual(leader, follower);
  assert.deepEqual(leader.results, [{ id: "alpha-1" }]);
  assert.deepEqual(pageTwo.results, [{ id: "alpha-2" }]);
  assert.deepEqual(ownerTwo.results, [{ id: "alpha-owner-b" }]);
  assert.deepEqual(beta.results, [{ id: "beta-1" }]);
  assert.equal(leader.fromCache, undefined);
  assert.equal(follower.fromCache, undefined);

  assert.deepEqual(callbacks, {
    alphaLeader: 1,
    alphaFollower: 0,
    alphaPageTwo: 1,
    alphaOwnerTwo: 1,
    beta: 1,
  });

  for (const reads of [
    leaderInput.reads,
    followerInput.reads,
    pageTwoInput.reads,
    ownerTwoInput.reads,
    betaInput.reads,
  ]) {
    assert.deepEqual(reads, { text: 1, owner: 1, limit: 1, page: 1 });
  }

  now += 500;
  const hitInput = changingInput(
    { text: "shared-secret-query", owner: "org-a", limit: 10, page: 1 },
    { text: "mutated-hit", owner: "mutated-owner", limit: 12, page: 12 },
  );
  const hit = await observed.search("alpha", hitInput.input, policy, () => {
    callbacks.alphaFollower++;
    return Promise.resolve({ ok: true, results: [{ wrong: true }] });
  });
  assert.equal(hit.ok, true);
  assert.equal(hit.fromCache, true);
  assert.deepEqual(hit.results, [{ id: "alpha-1" }]);
  assert.deepEqual(hitInput.reads, { text: 1, owner: 1, limit: 1, page: 1 });

  const limitedInput = changingInput(
    { text: "fourth-request", owner: "org-a", limit: 10, page: 1 },
    { text: "mutated-limit", owner: "mutated-owner", limit: 22, page: 22 },
  );
  const limited = await observed.search(
    "alpha",
    limitedInput.input,
    policy,
    () => {
      callbacks.alphaFollower++;
      return Promise.resolve({ ok: true, results: [{ wrong: true }] });
    },
  );
  assert.equal(limited.ok, false);
  assert.equal(limited.kind, "limit-reached");
  assert.ok(limited.message.includes("alpha"));
  assert.deepEqual(limitedInput.reads, {
    text: 1,
    owner: 1,
    limit: 1,
    page: 1,
  });

  const snapshot = observed.snapshot();
  assert.deepEqual(Object.keys(snapshot), ["bySource"]);
  assert.deepEqual(snapshot.bySource, {
    alpha: {
      askInvocations: 3,
      cacheHits: 1,
      limitResponses: 1,
      sharedAnswers: 1,
      ambiguousOutcomes: 0,
    },
    beta: {
      askInvocations: 1,
      cacheHits: 0,
      limitResponses: 0,
      sharedAnswers: 0,
      ambiguousOutcomes: 0,
    },
  });

  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes("shared-secret-query"), false);
  assert.equal(serialized.includes("org-a"), false);
  assert.equal(serialized.includes("org-b"), false);
  assert.equal(serialized.includes("fourth-request"), false);
  assert.equal(serialized.includes("mutated-"), false);
});

test("releases active keys when a leader rejects so a later retry invokes a new callback", async () => {
  let now = Date.UTC(2026, 0, 1, 13, 0, 0);
  const cache = createSearchCache({ file: memoryStore(), now: () => now });
  const observed = createCacheRepeatSavings(cache);
  const policy = { saveToDisk: false, keepMs: 1_000, dailyLimit: 5 };

  const leaderReply = deferred();
  const retryReply = deferred();
  let calls = 0;

  const leaderInput = changingInput(
    { text: "  unstable-query  ", owner: "org-r", limit: 5, page: 1 },
    { text: "mutated-r1", owner: "mutated-org", limit: 99, page: 9 },
  );
  const followerInput = changingInput(
    { text: "unstable-query", owner: "org-r", limit: 5, page: 1 },
    { text: "mutated-r2", owner: "mutated-org", limit: 88, page: 8 },
  );

  const leaderPromise = observed.search(
    "gamma",
    leaderInput.input,
    policy,
    () => {
      calls++;
      return leaderReply.promise;
    },
  );
  await flushTurns();

  const followerPromise = observed.search(
    "gamma",
    followerInput.input,
    policy,
    () => {
      calls++;
      return Promise.resolve({ ok: true, results: [{ wrong: true }] });
    },
  );
  await flushTurns();

  const failure = new Error("upstream boom");
  leaderReply.reject(failure);

  await assert.rejects(() => leaderPromise, /upstream boom/);
  await assert.rejects(() => followerPromise, /upstream boom/);
  assert.equal(calls, 1);

  assert.deepEqual(observed.snapshot().bySource.gamma, {
    askInvocations: 1,
    cacheHits: 0,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 1,
  });

  now += 100;
  const retryInput = changingInput(
    { text: "unstable-query", owner: "org-r", limit: 5, page: 1 },
    { text: "mutated-r3", owner: "mutated-org", limit: 77, page: 7 },
  );
  const retryPromise = observed.search(
    "gamma",
    retryInput.input,
    policy,
    () => {
      calls++;
      return retryReply.promise;
    },
  );
  await flushTurns();
  retryReply.resolve({ ok: true, results: [{ recovered: true }] });
  const retry = await retryPromise;

  assert.equal(retry.ok, true);
  assert.deepEqual(retry.results, [{ recovered: true }]);
  assert.equal(calls, 2);
  assert.deepEqual(retryInput.reads, { text: 1, owner: 1, limit: 1, page: 1 });

  assert.deepEqual(observed.snapshot().bySource.gamma, {
    askInvocations: 2,
    cacheHits: 0,
    limitResponses: 0,
    sharedAnswers: 0,
    ambiguousOutcomes: 1,
  });
});

test("keeps uncertain outcomes separate and forwards captured values with policy preserved", async () => {
  const seen = [];
  const stubCache = {
    async search(source, input, policy) {
      seen.push({ source, input, policy });
      return { ok: false, kind: "offline", message: "uncertain" };
    },
    async clear() {},
  };
  const observed = createCacheRepeatSavings(stubCache);
  const policy = { saveToDisk: true, keepMs: 250, dailyLimit: 2 };
  const changing = changingInput(
    { text: "  edge-query  ", owner: "org-e", limit: 7, page: 3 },
    { text: "changed", owner: "other", limit: 99, page: 99 },
  );

  const answer = await observed.search(
    "delta",
    changing.input,
    policy,
    async () => ({ ok: true, results: [] }),
  );

  assert.deepEqual(answer, {
    ok: false,
    kind: "offline",
    message: "uncertain",
  });
  assert.deepEqual(changing.reads, { text: 1, owner: 1, limit: 1, page: 1 });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].source, "delta");
  assert.deepEqual(seen[0].input, {
    text: "  edge-query  ",
    owner: "org-e",
    limit: 7,
    page: 3,
  });
  assert.equal(seen[0].policy, policy);

  const snapshot = observed.snapshot();
  assert.deepEqual(snapshot, {
    bySource: {
      delta: {
        askInvocations: 0,
        cacheHits: 0,
        limitResponses: 0,
        sharedAnswers: 0,
        ambiguousOutcomes: 1,
      },
    },
  });
});
