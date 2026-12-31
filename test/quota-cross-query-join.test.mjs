import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createClock(start) {
  let current = start;
  return {
    now: () => current,
    set(value) {
      current = value;
      return current;
    },
  };
}

function memoryCacheFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(text) {
      contents = text;
    },
    state() {
      return JSON.parse(contents);
    },
  };
}

function assertLimit(answer, source, retryAt) {
  assert.equal(answer.ok, false);
  assert.equal(answer.kind, "limit-reached");
  assert.match(answer.message, new RegExp(source));
  assert.equal(answer.retryAt, retryAt);
}

test("joined pending searches share one last slot across queries, failures, reopen, and UTC reset", async () => {
  const clock = createClock(Date.UTC(2026, 11, 30, 23, 59, 50));
  const file = memoryCacheFile();
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const open = () => createSearchCache({ file, now: clock.now });
  const cache = open();
  const calls = { alpha: 0, beta: 0 };

  const cachedAt = clock.now();
  const seeded = await cache.search(
    "alpha",
    { text: "saved", page: 1 },
    policy,
    async () => {
      calls.alpha++;
      return { ok: true, results: ["saved answer"] };
    },
  );
  assert.equal(seeded.fetchedAt, cachedAt);
  assert.equal(calls.alpha, 1);

  const successStarted = deferred();
  const successAnswer = deferred();
  const pendingSuccess = cache.search(
    "alpha",
    { text: "pending success", page: 1 },
    policy,
    () => {
      calls.alpha++;
      successStarted.resolve();
      return successAnswer.promise;
    },
  );
  await successStarted.promise;

  const successJoins = [0, 1, 2].map(() =>
    cache.search(
      "alpha",
      { text: "pending success", page: 1 },
      policy,
      async () => {
        calls.alpha++;
        return { ok: true, results: ["duplicate answer"] };
      },
    ),
  );
  const competing = await cache.search(
    "alpha",
    { text: "different query", page: 1 },
    policy,
    async () => {
      calls.alpha++;
      return { ok: true, results: ["over limit"] };
    },
  );
  assertLimit(competing, "alpha", DAY_TWO_MIDNIGHT);

  const savedHit = await cache.search(
    "alpha",
    { text: "saved", page: 1 },
    policy,
    async () => {
      calls.alpha++;
      return { ok: true, results: ["unexpected miss"] };
    },
  );
  assert.equal(savedHit.ok, true);
  assert.equal(savedHit.fromCache, true);
  assert.equal(savedHit.fetchedAt, cachedAt);
  assert.deepEqual(savedHit.results, ["saved answer"]);

  const betaAt = clock.set(Date.UTC(2026, 11, 30, 23, 59, 53));
  const independent = await cache.search(
    "beta",
    { text: "control", page: 1 },
    policy,
    async () => {
      calls.beta++;
      return { ok: true, results: ["beta answer"] };
    },
  );
  assert.equal(independent.ok, true);
  assert.equal(independent.fetchedAt, betaAt);
  assert.equal(calls.beta, 1);

  const successAt = clock.set(Date.UTC(2026, 11, 30, 23, 59, 55));
  successAnswer.resolve({ ok: true, results: ["shared success"] });
  const successResults = await Promise.all([pendingSuccess, ...successJoins]);
  for (const answer of successResults) {
    assert.equal(answer.ok, true);
    assert.equal(answer.fetchedAt, successAt);
    assert.deepEqual(answer.results, ["shared success"]);
  }
  assert.equal(calls.alpha, 2);

  // The failure uses alpha's next UTC-day budget, and callers still join its reservation.
  clock.set(DAY_TWO_MIDNIGHT);
  const reopened = open();
  const failurePolicy = { ...policy, dailyLimit: 1 };
  const failureStarted = deferred();
  const failureAnswer = deferred();
  const pendingFailure = reopened.search(
    "alpha",
    { text: "pending failure", page: 1 },
    failurePolicy,
    () => {
      calls.alpha++;
      failureStarted.resolve();
      return failureAnswer.promise;
    },
  );
  await failureStarted.promise;
  const failureJoins = [0, 1, 2].map(() =>
    reopened.search(
      "alpha",
      { text: "pending failure", page: 1 },
      failurePolicy,
      async () => {
        calls.alpha++;
        return { ok: true, results: ["duplicate failure request"] };
      },
    ),
  );
  const failureCompeting = await reopened.search(
    "alpha",
    { text: "different day-two query", page: 1 },
    failurePolicy,
    async () => {
      calls.alpha++;
      return { ok: true, results: ["over limit"] };
    },
  );
  assertLimit(failureCompeting, "alpha", Date.UTC(2027, 0, 1));

  const failedAt = clock.set(DAY_TWO_MIDNIGHT + 5);
  failureAnswer.resolve({
    ok: false,
    kind: "offline",
    message: "synthetic source failure",
  });
  const failureResults = await Promise.all([pendingFailure, ...failureJoins]);
  for (const answer of failureResults) {
    assert.equal(answer.ok, false);
    assert.equal(answer.kind, "offline");
    assert.equal(answer.message, "synthetic source failure");
    assert.equal(answer.fetchedAt, undefined);
  }
  assert.equal(failedAt, DAY_TWO_MIDNIGHT + 5);
  assert.equal(calls.alpha, 3);

  const nextDay = clock.set(Date.UTC(2027, 0, 1));
  const afterReset = await open().search(
    "alpha",
    { text: "after reset", page: 1 },
    failurePolicy,
    async () => {
      calls.alpha++;
      return { ok: true, results: ["new day"] };
    },
  );
  assert.equal(afterReset.ok, true);
  assert.equal(afterReset.fetchedAt, nextDay);
  assert.deepEqual(afterReset.results, ["new day"]);
  assert.equal(calls.alpha, 4);

  assert.deepEqual(file.state().counts, {
    [JSON.stringify(["alpha", DAY_ONE])]: 2,
    [JSON.stringify(["beta", DAY_ONE])]: 1,
    [JSON.stringify(["alpha", DAY_TWO])]: 1,
    [JSON.stringify(["alpha", "2027-01-01"])]: 1,
  });
});
