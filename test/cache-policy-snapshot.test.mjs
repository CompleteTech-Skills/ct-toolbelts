import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function gatedFile(initialText) {
  let text = initialText;
  let lockGate = null;
  let enteredLock = null;
  let chain = Promise.resolve();
  return {
    gateNextLock() {
      const gate = deferred();
      const entered = deferred();
      lockGate = gate;
      enteredLock = entered;
      return {
        entered: entered.promise,
        open: () => gate.resolve(),
      };
    },
    withLock(operation) {
      const next = chain.then(async () => {
        if (lockGate) {
          const gate = lockGate;
          const entered = enteredLock;
          lockGate = null;
          enteredLock = null;
          entered.resolve();
          await gate.promise;
        }
        return operation();
      });
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    state() {
      return text === undefined ? undefined : JSON.parse(text);
    },
  };
}

const input = (text) => ({ text });
const answer = (value) => ({ ok: true, results: [value] });

test("snapshots disk policy before waiting for the lock and while answer is pending", async () => {
  const file = gatedFile();
  let now = Date.UTC(2026, 11, 30, 12);
  const cache = createSearchCache({ file, now: () => now });
  const dayKey = JSON.stringify(["source", "2026-12-30"]);
  const askGate = deferred();
  const askStarted = deferred();
  let asks = 0;

  const lock = file.gateNextLock();
  const policy = {
    saveToDisk: true,
    keepMs: 60_000,
    dailyLimit: 2,
  };

  const pending = cache.search("source", input("item"), policy, async () => {
    asks++;
    askStarted.resolve();
    await askGate.promise;
    return answer("persisted value");
  });

  await lock.entered;
  // Mutate before the lock opens: should not turn into memory-only, shorten keepMs, or deny.
  policy.saveToDisk = false;
  policy.keepMs = 1_000;
  policy.dailyLimit = 0;
  lock.open();

  await Promise.race([
    askStarted.promise,
    pending.then(() => {
      throw new Error("request finished before ask started");
    }),
  ]);
  // Mutate again while ask() is pending: should not alter persisted keepMs.
  policy.keepMs = 500_000;
  now += 5_000;
  askGate.resolve();

  const result = await pending;
  assert.equal(result.ok, true);
  assert.deepEqual(result.results, ["persisted value"]);
  assert.equal(result.fetchedAt, Date.UTC(2026, 11, 30, 12) + 5_000);
  assert.equal(asks, 1);

  const saved = file.state();
  assert.equal(saved.counts[dayKey], 1);
  const storedEntries = Object.values(saved.results);
  assert.equal(storedEntries.length, 1);
  assert.equal(storedEntries[0].keepMs, 60_000);
  assert.equal(storedEntries[0].fetchedAt, result.fetchedAt);

  // Verify persisted expiry against the original keepMs on a reopened cache.
  const reopened = createSearchCache({ file, now: () => now });
  now = result.fetchedAt + 59_999;
  const hit = await reopened.search(
    "source",
    input("item"),
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 },
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.equal(hit.fromCache, true);
  assert.deepEqual(hit.results, ["persisted value"]);
  assert.equal(asks, 1);

  now = result.fetchedAt + 60_000;
  const miss = await reopened.search(
    "source",
    input("item"),
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 },
    async () => {
      asks++;
      return answer("refreshed");
    },
  );
  assert.equal(miss.fromCache, undefined);
  assert.deepEqual(miss.results, ["refreshed"]);
  assert.equal(asks, 2);
});

test("snapshots memory-only policy and daily limit before lock wait", async () => {
  const file = gatedFile();
  let now = Date.UTC(2026, 11, 30, 13);
  const cache = createSearchCache({ file, now: () => now });
  const dayKey = JSON.stringify(["private", "2026-12-30"]);
  let asks = 0;

  const firstLock = file.gateNextLock();
  const firstPolicy = {
    saveToDisk: false,
    keepMs: 30_000,
    dailyLimit: 1,
  };
  const firstPromise = cache.search(
    "private",
    input("secret"),
    firstPolicy,
    async () => {
      asks++;
      return answer("memory value");
    },
  );

  await firstLock.entered;
  // Mutate to allow disk persistence, longer lifetime, and higher daily limit.
  firstPolicy.saveToDisk = true;
  firstPolicy.keepMs = 900_000;
  firstPolicy.dailyLimit = 10;
  firstLock.open();

  const first = await firstPromise;
  assert.equal(first.ok, true);
  assert.deepEqual(first.results, ["memory value"]);
  assert.equal(asks, 1);

  const savedAfterFirst = file.state();
  assert.equal(savedAfterFirst.counts[dayKey], 1);
  assert.deepEqual(savedAfterFirst.results, {});

  // Memory hit works before original keepMs expires.
  now += 29_999;
  const memHit = await cache.search(
    "private",
    input("secret"),
    { saveToDisk: false, keepMs: 30_000, dailyLimit: 1 },
    async () => {
      asks++;
      return answer("unexpected");
    },
  );
  assert.equal(memHit.fromCache, true);
  assert.deepEqual(memHit.results, ["memory value"]);
  assert.equal(asks, 1);

  // Follow-up request with dailyLimit: 1 mutated to 10 before lock opens must be denied.
  now += 1;
  const secondLock = file.gateNextLock();
  const secondPolicy = {
    saveToDisk: false,
    keepMs: 30_000,
    dailyLimit: 1,
  };
  const secondPromise = cache.search(
    "private",
    input("secret"),
    secondPolicy,
    async () => {
      asks++;
      return answer("must not run");
    },
  );

  await secondLock.entered;
  secondPolicy.dailyLimit = 10;
  secondPolicy.saveToDisk = true;
  secondLock.open();

  const denied = await secondPromise;
  assert.equal(denied.ok, false);
  assert.equal(denied.kind, "limit-reached");
  assert.equal(asks, 1);
  assert.equal(file.state().counts[dayKey], 1);
  assert.deepEqual(file.state().results, {});
});

test("separate caller with stricter disk policy still restricts shared in-flight work", async () => {
  const file = gatedFile();
  const now = Date.UTC(2026, 11, 30, 14);
  const cache = createSearchCache({ file, now: () => now });
  const dayKey = JSON.stringify(["shared", "2026-12-30"]);
  const askGate = deferred();
  const askStarted = deferred();
  let asks = 0;

  const firstPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 };
  const firstPromise = cache.search(
    "shared",
    input("query"),
    firstPolicy,
    async () => {
      asks++;
      askStarted.resolve();
      await askGate.promise;
      return answer("shared answer");
    },
  );

  await askStarted.promise;

  // Separate caller joins the same in-flight key with saveToDisk: false.
  const secondLock = file.gateNextLock();
  const secondPolicy = { saveToDisk: false, keepMs: 60_000, dailyLimit: 5 };
  const secondPromise = cache.search(
    "shared",
    input("query"),
    secondPolicy,
    async () => {
      asks++;
      return answer("second should not run");
    },
  );

  await secondLock.entered;
  // Mutating the second caller's object must not weaken its stricter policy.
  secondPolicy.saveToDisk = true;
  secondLock.open();

  askGate.resolve();
  const [first, second] = await Promise.all([firstPromise, secondPromise]);

  assert.equal(asks, 1);
  assert.deepEqual(first.results, ["shared answer"]);
  assert.deepEqual(second.results, ["shared answer"]);

  const saved = file.state();
  assert.equal(saved.counts[dayKey], 1);
  assert.deepEqual(saved.results, {});
});
