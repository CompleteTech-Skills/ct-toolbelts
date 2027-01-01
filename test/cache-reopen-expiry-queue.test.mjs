import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const source = "fixture-primary";
const otherSource = "fixture-independent";
const start = Date.UTC(2026, 10, 3, 12);
const dayEnd = Date.UTC(2026, 10, 4);
const policy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 4 };
const freshPolicy = { saveToDisk: true, keepMs: 10_000, dailyLimit: 4 };
const otherPolicy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 1 };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-reopen-expiry-queue-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "search-cache.json");
}

async function exercise(t, independentCompletesFirst) {
  const path = await sandbox(t);
  let now = start;
  const asks = [];
  const open = () =>
    createSearchCache({ file: nodeCacheFile(path), now: () => now });
  const first = open();
  const input = (text) => ({ text, limit: 5, page: 1 });
  const seed = async (text, sourceName = source, keepMs = 1_000) =>
    first.search(
      sourceName,
      input(text),
      { saveToDisk: true, keepMs, dailyLimit: sourceName === source ? 4 : 1 },
      async () => {
        asks.push(`${sourceName}:${text}`);
        return { ok: true, results: [`${text}-seed`] };
      },
    );

  await seed("duplicate", source, 100);
  await seed("other-expired");
  await seed("fresh", source, 10_000);
  assert.deepEqual(asks, [
    `${source}:duplicate`,
    `${source}:other-expired`,
    `${source}:fresh`,
  ]);

  // Reopen after two entries expire. The fresh entry remains reusable, and
  // exactly one daily request remains for the primary source.
  now = start + 2_000;
  const reopened = open();
  const primaryGate = deferred();
  const independentGate = deferred();
  const primaryStarted = deferred();
  const independentStarted = deferred();
  const primaryAsk = async () => {
    asks.push(`${source}:duplicate-refresh`);
    primaryStarted.resolve();
    return primaryGate.promise;
  };
  const independentAsk = async () => {
    asks.push(`${otherSource}:independent`);
    independentStarted.resolve();
    return independentGate.promise;
  };

  const duplicateA = reopened.search(
    source,
    input("duplicate"),
    policy,
    primaryAsk,
  );
  const duplicateB = reopened.search(
    source,
    input("duplicate"),
    policy,
    primaryAsk,
  );
  const distinct = reopened.search(
    source,
    input("other-expired"),
    policy,
    async () => {
      asks.push(`${source}:other-expired-refresh`);
      return { ok: true, results: ["unexpected"] };
    },
  );
  const fresh = reopened.search(
    source,
    input("fresh"),
    freshPolicy,
    async () => {
      asks.push(`${source}:fresh-unexpected`);
      return { ok: true, results: ["unexpected"] };
    },
  );
  const independent = reopened.search(
    otherSource,
    input("independent"),
    otherPolicy,
    independentAsk,
  );

  await Promise.all([primaryStarted.promise, independentStarted.promise]);
  assert.deepEqual(asks.slice(3), [
    `${source}:duplicate-refresh`,
    `${otherSource}:independent`,
  ]);
  if (independentCompletesFirst) {
    independentGate.resolve({ ok: true, results: ["independent-new"] });
    primaryGate.resolve({ ok: true, results: ["duplicate-new"] });
  } else {
    primaryGate.resolve({ ok: true, results: ["duplicate-new"] });
    independentGate.resolve({ ok: true, results: ["independent-new"] });
  }

  const [a, b, limited, freshResult, independentResult] = await Promise.all([
    duplicateA,
    duplicateB,
    distinct,
    fresh,
    independent,
  ]);
  assert.equal(a.ok, true);
  assert.equal(a.fetchedAt, now);
  assert.equal(b.ok, true);
  assert.equal(b.fetchedAt, now);
  assert.deepEqual(a.results, ["duplicate-new"]);
  assert.deepEqual(b.results, ["duplicate-new"]);
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt: dayEnd,
  });
  assert.deepEqual(freshResult, {
    ok: true,
    results: ["fresh-seed"],
    fetchedAt: start,
    fromCache: true,
  });
  assert.equal(independentResult.ok, true);
  assert.equal(independentResult.fetchedAt, now);
  assert.deepEqual(independentResult.results, ["independent-new"]);
  assert.deepEqual(asks.slice(3), [
    `${source}:duplicate-refresh`,
    `${otherSource}:independent`,
  ]);

  const persisted = open();
  const persistedDuplicate = await persisted.search(
    source,
    input("duplicate"),
    policy,
    async () => {
      asks.push(`${source}:duplicate-reopen-unexpected`);
      return { ok: true, results: [] };
    },
  );
  const persistedIndependent = await persisted.search(
    otherSource,
    input("independent"),
    otherPolicy,
    async () => {
      asks.push(`${otherSource}:reopen-unexpected`);
      return { ok: true, results: [] };
    },
  );
  assert.equal(persistedDuplicate.fromCache, true);
  assert.equal(persistedDuplicate.fetchedAt, now);
  assert.deepEqual(persistedDuplicate.results, ["duplicate-new"]);
  assert.equal(persistedIndependent.fromCache, true);
  assert.equal(persistedIndependent.fetchedAt, now);
  assert.deepEqual(persistedIndependent.results, ["independent-new"]);
  assert.equal(asks.length, 5);

  now = dayEnd;
  const afterReset = await persisted.search(
    source,
    input("other-expired"),
    policy,
    async () => {
      asks.push(`${source}:after-reset`);
      return { ok: true, results: ["after-reset"] };
    },
  );
  assert.equal(afterReset.ok, true);
  assert.equal(afterReset.fetchedAt, dayEnd);
  assert.deepEqual(afterReset.results, ["after-reset"]);
  assert.equal(asks.length, 6);
}

test("reopen expiry queue persists quota and results when primary completes first", async (t) => {
  await exercise(t, false);
});

test("reopen expiry queue persists quota and results when independent source completes first", async (t) => {
  await exercise(t, true);
});
