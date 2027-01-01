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

function controlledFile() {
  let text;
  let readGate = null;
  let failNextReplace = 0;
  let replaceAttempts = 0;
  return {
    holdNextRead() {
      const entered = deferred();
      const gate = deferred();
      readGate = { entered, gate };
      return {
        entered: entered.promise,
        release: () => gate.resolve(),
      };
    },
    failNextReplaces(count = 1) {
      failNextReplace = count;
    },
    async read() {
      if (readGate) {
        const current = readGate;
        readGate = null;
        current.entered.resolve();
        await current.gate.promise;
      }
      return text;
    },
    async replace(next) {
      replaceAttempts++;
      if (failNextReplace > 0) {
        failNextReplace--;
        throw new Error("simulated disk write failure");
      }
      text = next;
    },
    state() {
      return text === undefined ? undefined : JSON.parse(text);
    },
    replaceAttempts() {
      return replaceAttempts;
    },
  };
}

function makeFixture() {
  const scores = [0.95, 0.8];
  const provider = {
    name: "fixture-source",
    meta: { region: "eu", tags: ["verified", "pinned"] },
  };
  const answer = {
    ok: true,
    results: [
      {
        name: "skill-alpha",
        scores,
        provider,
      },
    ],
    page: 1,
    providerNote: "original-response",
  };
  const expected = structuredClone(answer);
  function reuseForAnotherResponse() {
    scores[0] = 0.12;
    scores.push(0.01);
    provider.name = "reused-source";
    provider.meta.region = "us";
    provider.meta.tags.splice(0, provider.meta.tags.length, "mutated");
    answer.results[0].name = "skill-beta";
    answer.providerNote = "reused-response";
  }
  return { answer, expected, reuseForAnotherResponse };
}

function dayKey(source, timestamp) {
  return JSON.stringify([
    source,
    new Date(timestamp).toISOString().slice(0, 10),
  ]);
}

async function flushMicrotasks(turns = 10) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

test("captures disk-cached answer before write queue runs", async () => {
  const file = controlledFile();
  const start = Date.UTC(2026, 11, 30, 10, 0, 0);
  let now = start;
  const keepMs = 60_000;
  const cache = createSearchCache({ file, now: () => now });
  const fixture = makeFixture();
  const askGate = deferred();
  const askStarted = deferred();
  let asks = 0;

  const policy = { saveToDisk: true, keepMs, dailyLimit: 5 };
  const input = { text: "alpha", page: 1 };

  const firstPromise = cache.search("src", input, policy, async () => {
    asks++;
    askStarted.resolve();
    await askGate.promise;
    return fixture.answer;
  });
  await askStarted.promise;

  // Join a second caller onto the same in-flight request.
  const joinedPromise = cache.search("src", input, policy, async () => {
    asks++;
    throw new Error("joined caller must not ask upstream");
  });
  await flushMicrotasks();

  // Hold the shared file queue with another operation after dispatch.
  const readHold = file.holdNextRead();
  const blockerPromise = cache.search(
    "other",
    { text: "blocker" },
    { saveToDisk: true, keepMs, dailyLimit: 5 },
    async () => ({ ok: true, results: [{ name: "blocker-item" }] }),
  );
  await readHold.entered;

  // Resolve ask while the queue is still held, then reuse the fixture objects.
  now = start + 2_000;
  const expectedFetchedAt = now;
  askGate.resolve();
  await flushMicrotasks();
  fixture.reuseForAnotherResponse();

  readHold.release();

  const [first, joined, blocker] = await Promise.all([
    firstPromise,
    joinedPromise,
    blockerPromise,
  ]);
  assert.equal(asks, 1);
  assert.equal(blocker.ok, true);

  assert.deepEqual(first, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
  });
  assert.equal(first.fromCache, undefined);
  assert.deepEqual(joined, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
  });
  assert.equal(joined.fromCache, undefined);

  // Subsequent cache hit in the same instance sees the original answer.
  first.results[0].scores[0] = 0.0;
  const hit = await cache.search("src", input, policy, async () => {
    asks++;
    throw new Error("cache hit must not ask upstream");
  });
  assert.equal(asks, 1);
  assert.deepEqual(hit, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
    fromCache: true,
  });

  // Reopened disk reader sees the original answer, count, and fetchedAt.
  const reopened = createSearchCache({ file, now: () => now });
  now = expectedFetchedAt + keepMs - 1;
  const diskHit = await reopened.search("src", input, policy, async () => {
    asks++;
    throw new Error("disk hit before expiry must not ask upstream");
  });
  assert.equal(asks, 1);
  assert.deepEqual(diskHit, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
    fromCache: true,
  });

  const saved = file.state();
  assert.equal(saved.counts[dayKey("src", start)], 1);
  assert.equal(saved.counts[dayKey("other", start)], 1);

  // After expiry, the cache asks upstream again and stores the new response.
  now = expectedFetchedAt + keepMs;
  const refreshed = await reopened.search("src", input, policy, async () => {
    asks++;
    return fixture.answer;
  });
  assert.equal(asks, 2);
  assert.equal(refreshed.fromCache, undefined);
  assert.equal(refreshed.fetchedAt, now);
  assert.equal(refreshed.results[0].name, "skill-beta");
  assert.deepEqual(refreshed.results[0].scores, [0.12, 0.8, 0.01]);
  assert.equal(file.state().counts[dayKey("src", start)], 2);
});

test("captures memory-only answer before write queue runs", async () => {
  const file = controlledFile();
  const start = Date.UTC(2026, 11, 30, 11, 0, 0);
  let now = start;
  const keepMs = 30_000;
  const cache = createSearchCache({ file, now: () => now });
  const fixture = makeFixture();
  const askGate = deferred();
  const askStarted = deferred();
  let asks = 0;

  const policy = { saveToDisk: false, keepMs, dailyLimit: 3 };
  const input = { text: "private-alpha" };

  const firstPromise = cache.search("priv", input, policy, async () => {
    asks++;
    askStarted.resolve();
    await askGate.promise;
    return fixture.answer;
  });
  await askStarted.promise;

  const joinedPromise = cache.search("priv", input, policy, async () => {
    asks++;
    throw new Error("joined caller must not ask upstream");
  });
  await flushMicrotasks();

  const readHold = file.holdNextRead();
  const blockerPromise = cache.search(
    "other",
    { text: "blocker" },
    { saveToDisk: false, keepMs, dailyLimit: 3 },
    async () => ({ ok: true, results: [{ name: "blocker-item" }] }),
  );
  await readHold.entered;

  now = start + 1_500;
  const expectedFetchedAt = now;
  askGate.resolve();
  await flushMicrotasks();
  fixture.reuseForAnotherResponse();

  readHold.release();

  const [first, joined] = await Promise.all([
    firstPromise,
    joinedPromise,
    blockerPromise,
  ]);
  assert.equal(asks, 1);

  assert.deepEqual(first, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
  });
  assert.deepEqual(joined, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
  });

  // Memory-only hit preserves original answer and expiry, writes no result to disk.
  assert.deepEqual(file.state().results, {});
  assert.equal(file.state().counts[dayKey("priv", start)], 1);

  now = expectedFetchedAt + keepMs - 1;
  const memHit = await cache.search("priv", input, policy, async () => {
    asks++;
    throw new Error("memory hit before expiry must not ask upstream");
  });
  assert.equal(asks, 1);
  assert.deepEqual(memHit, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
    fromCache: true,
  });

  // Reopened reader does not see memory-only entries.
  const reopened = createSearchCache({ file, now: () => now });
  const reopenedResult = await reopened.search(
    "priv",
    input,
    policy,
    async () => {
      asks++;
      return { ok: true, results: [{ name: "fresh-after-reopen" }] };
    },
  );
  assert.equal(asks, 2);
  assert.equal(reopenedResult.fromCache, undefined);
  assert.deepEqual(reopenedResult.results, [{ name: "fresh-after-reopen" }]);
  assert.equal(file.state().counts[dayKey("priv", start)], 2);
});

test("preserves captured answer across write failure and recovers on next write", async () => {
  const file = controlledFile();
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  let now = start;
  const keepMs = 45_000;
  const cache = createSearchCache({ file, now: () => now });
  const fixture = makeFixture();
  const askGate = deferred();
  const askStarted = deferred();
  let asks = 0;

  const policy = { saveToDisk: true, keepMs, dailyLimit: 5 };
  const input = { text: "retry-alpha" };

  const firstPromise = cache.search("flaky", input, policy, async () => {
    asks++;
    askStarted.resolve();
    await askGate.promise;
    return fixture.answer;
  });
  await askStarted.promise;

  const joinedPromise = cache.search("flaky", input, policy, async () => {
    asks++;
    throw new Error("joined caller must not ask upstream");
  });
  await flushMicrotasks();

  const readHold = file.holdNextRead();
  const blockerPromise = cache.search(
    "other",
    { text: "blocker" },
    { saveToDisk: true, keepMs, dailyLimit: 5 },
    async () => ({ ok: true, results: [{ name: "blocker-item" }] }),
  );
  await readHold.entered;

  // Fail recordSuccess write for the first search while leaving blocker writes to succeed.
  now = start + 3_000;
  const expectedFetchedAt = now;
  askGate.resolve();
  await flushMicrotasks();
  fixture.reuseForAnotherResponse();

  file.failNextReplaces(1);
  readHold.release();

  const [first, joined] = await Promise.all([
    firstPromise,
    joinedPromise,
    blockerPromise,
  ]);
  assert.equal(asks, 1);

  assert.deepEqual(first, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
  });
  assert.deepEqual(joined, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
  });

  // Memory fallback still serves the original answer before expiry.
  now = expectedFetchedAt + keepMs - 1;
  const hit = await cache.search("flaky", input, policy, async () => {
    asks++;
    throw new Error("in-memory fallback hit must not ask upstream");
  });
  assert.equal(asks, 1);
  assert.deepEqual(hit, {
    ...fixture.expected,
    fetchedAt: expectedFetchedAt,
    fromCache: true,
  });

  // After expiry, write succeeds again and reopened disk reader sees the recovered entry.
  now = expectedFetchedAt + keepMs;
  const recovered = await cache.search("flaky", input, policy, async () => {
    asks++;
    return fixture.answer;
  });
  assert.equal(asks, 2);
  assert.equal(recovered.fromCache, undefined);
  assert.equal(recovered.fetchedAt, now);

  const reopened = createSearchCache({ file, now: () => now });
  const diskHit = await reopened.search("flaky", input, policy, async () => {
    asks++;
    throw new Error("recovered disk entry must not ask upstream");
  });
  assert.equal(asks, 2);
  assert.equal(diskHit.fromCache, true);
  assert.equal(diskHit.fetchedAt, now);
  assert.equal(diskHit.results[0].name, "skill-beta");
  assert.deepEqual(diskHit.results[0].scores, [0.12, 0.8, 0.01]);
  assert.equal(file.state().counts[dayKey("flaky", start)], 2);
});
