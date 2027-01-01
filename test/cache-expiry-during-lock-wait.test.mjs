import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const source = "fixture-source";
const input = (text) => ({ text, owner: "fixture", limit: 10, page: 1 });
const policy = (keepMs, dailyLimit = 10) => ({
  saveToDisk: true,
  keepMs,
  dailyLimit,
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function controlledClock(start) {
  let current = start;
  return {
    now: () => current,
    set(value) {
      current = value;
    },
  };
}

function gatedCacheFile() {
  let contents;
  let tail = Promise.resolve();
  let lockAttempts = 0;
  const attemptWaiters = [];
  let replacePause;

  const file = {
    async withLock(operation) {
      lockAttempts++;
      for (const waiter of attemptWaiters.splice(0)) waiter();
      const previous = tail;
      const turn = deferred();
      tail = turn.promise;
      await previous;
      try {
        return await operation();
      } finally {
        turn.resolve();
      }
    },
    read: async () => contents,
    replace: async (next) => {
      contents = next;
      if (replacePause) {
        const pause = replacePause;
        replacePause = undefined;
        pause.entered.resolve();
        await pause.release.promise;
      }
    },
    async waitForAttempts(expected) {
      while (lockAttempts < expected) {
        const waiter = deferred();
        attemptWaiters.push(waiter.resolve);
        if (lockAttempts >= expected) break;
        await waiter.promise;
      }
    },
    state: () => JSON.parse(contents),
    attempts: () => lockAttempts,
    pauseNextReplace() {
      const entered = deferred();
      const release = deferred();
      replacePause = { entered, release };
      return { entered: entered.promise, release };
    },
  };
  file.handle = () => ({
    withLock: file.withLock,
    read: file.read,
    replace: file.replace,
  });
  return file;
}

function countKey(day = "2026-12-30") {
  return JSON.stringify([source, day]);
}

async function seed(cache, ask, entries) {
  for (const [query, keepMs] of entries) {
    const result = await cache.search(
      source,
      input(query),
      policy(keepMs),
      ask,
    );
    assert.equal(result.ok, true);
  }
}

test("cache readers recheck expiry and budget after waiting for the store lock", async (t) => {
  await t.test(
    "serves the still-fresh query and refreshes the expired query at the current time",
    async () => {
      const file = gatedCacheFile();
      const clock = controlledClock(Date.UTC(2026, 11, 30, 12));
      const cache = createSearchCache({ file: file.handle(), now: clock.now });
      const answers = new Map();
      const asks = [];
      const ask = async () => {
        const answer = answers.get(asks.length);
        asks.push(clock.now());
        return { ok: true, results: [answer ?? `answer-${asks.length}`] };
      };
      answers.set(0, "fresh-original");
      answers.set(1, "expired-original");
      await seed(cache, ask, [
        ["fresh", 100],
        ["expired", 50],
      ]);

      const held = deferred();
      const release = deferred();
      const owner = file.handle().withLock(async () => {
        held.resolve();
        await release.promise;
      });
      await held.promise;

      const freshRead = createSearchCache({
        file: file.handle(),
        now: clock.now,
      }).search(source, input("fresh"), policy(100, 4), ask);
      const expiredRead = createSearchCache({
        file: file.handle(),
        now: clock.now,
      }).search(source, input("expired"), policy(50, 4), ask);
      await file.waitForAttempts(file.attempts() + 2);
      clock.set(Date.UTC(2026, 11, 30, 12) + 60);
      answers.set(2, "expired-refreshed");
      release.resolve();

      const [fresh, expired] = await Promise.all([freshRead, expiredRead]);
      await owner;
      assert.equal(fresh.fromCache, true);
      assert.deepEqual(fresh.results, ["fresh-original"]);
      assert.equal(expired.fromCache, undefined);
      assert.deepEqual(expired.results, ["expired-refreshed"]);
      assert.equal(expired.fetchedAt, clock.now());
      assert.deepEqual(asks, [clock.now() - 60, clock.now() - 60, clock.now()]);

      const reopened = createSearchCache({
        file: file.handle(),
        now: clock.now,
      });
      const distinct = await reopened.search(
        source,
        input("distinct-after-reopen"),
        policy(100, 4),
        async () => ({ ok: true, results: ["distinct"] }),
      );
      assert.equal(distinct.ok, true);
      assert.equal(file.state().counts[countKey()], 4);
    },
  );

  await t.test(
    "uses the last request slot consumed while the expired reader waits",
    async () => {
      const file = gatedCacheFile();
      const clock = controlledClock(Date.UTC(2026, 11, 30, 12));
      const cache = createSearchCache({ file: file.handle(), now: clock.now });
      let asks = 0;
      const ask = async () => ({ ok: true, results: [`answer-${++asks}`] });
      await seed(cache, ask, [["expires", 10]]);

      const held = deferred();
      const release = deferred();
      const owner = file.handle().withLock(async () => {
        held.resolve();
        await release.promise;
      });
      await held.promise;

      const slotConsumer = createSearchCache({
        file: file.handle(),
        now: clock.now,
      }).search(source, input("slot-consumer"), policy(100, 2), ask);
      const expiredReader = createSearchCache({
        file: file.handle(),
        now: clock.now,
      }).search(source, input("expires"), policy(10, 2), ask);
      await file.waitForAttempts(file.attempts() + 2);
      clock.set(clock.now() + 20);
      release.resolve();

      const [consumed, expired] = await Promise.all([
        slotConsumer,
        expiredReader,
      ]);
      await owner;
      assert.equal(consumed.ok, true);
      assert.deepEqual(expired, {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${source}`,
        retryAt: Date.UTC(2026, 11, 31),
      });
      assert.equal(asks, 2);
      assert.equal(file.state().counts[countKey()], 2);
    },
  );

  await t.test(
    "uses a replacement answer published while a reader waits",
    async () => {
      const file = gatedCacheFile();
      const clock = controlledClock(Date.UTC(2026, 11, 30, 12));
      const seedCache = createSearchCache({
        file: file.handle(),
        now: clock.now,
      });
      let asks = 0;
      const ask = async () => ({ ok: true, results: [`answer-${++asks}`] });
      await seed(seedCache, ask, [["replace-me", 10]]);

      clock.set(clock.now() + 20);
      const publisherCache = createSearchCache({
        file: file.handle(),
        now: clock.now,
      });
      const answerStarted = deferred();
      const allowAnswer = deferred();
      const replacement = publisherCache.search(
        source,
        input("replace-me"),
        policy(100, 5),
        async () => {
          answerStarted.resolve();
          await allowAnswer.promise;
          return ask();
        },
      );
      await answerStarted.promise;
      const pausedWrite = file.pauseNextReplace();
      allowAnswer.resolve();
      await pausedWrite.entered;

      const staleReaderCache = createSearchCache({
        file: file.handle(),
        now: clock.now,
      });
      const waitingAttempts = file.attempts() + 1;
      const staleReader = staleReaderCache.search(
        source,
        input("replace-me"),
        policy(100, 5),
        ask,
      );
      await file.waitForAttempts(waitingAttempts);
      pausedWrite.release.resolve();

      const published = await replacement;
      const observed = await staleReader;
      assert.deepEqual(published.results, ["answer-2"]);
      assert.equal(observed.fromCache, true);
      assert.deepEqual(observed.results, ["answer-2"]);
      assert.equal(observed.fetchedAt, clock.now());
      assert.equal(asks, 2);
    },
  );
});
