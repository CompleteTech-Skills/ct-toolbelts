import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";

const MAX_AGE_MS = 1_000;
const T0 = "2026-12-20T10:00:00.000Z";
const atOffset = (ms) => new Date(Date.parse(T0) + ms).toISOString();
const cachePath = resolve("cache", "belt-notices-completion.json");

const withdrawnNotice = (overrides = {}) => ({
  belt: "starter",
  version: "1.2.0",
  state: "withdrawn",
  reason: "Synthetic withdrawal notice.",
  at: "2026-12-19T08:00:00.000Z",
  ...overrides,
});

const noticeList = (notices = [withdrawnNotice()], generated_at = T0) => ({
  format_version: 1,
  generated_at,
  notices,
});

function memoryFiles() {
  const values = new Map();
  const locks = new Map();
  let writeCount = 0;
  return {
    values,
    get writeCount() {
      return writeCount;
    },
    api: {
      async read(path) {
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        writeCount += 1;
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((res) => {
          release = res;
        });
        locks.set(path, current);
        await previous;
        try {
          return await action();
        } finally {
          if (locks.get(path) === current) locks.delete(path);
          release();
        }
      },
    },
  };
}

function makeClock(iso) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set(nextIso) {
      current = new Date(nextIso);
    },
    advance(ms) {
      current = new Date(current.getTime() + ms);
    },
  };
}

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

test("delayed refresh timestamps completion time and immediate reopen reuses replacement", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const firstStarted = deferred();
  const firstSupplier = deferred();
  const secondStarted = deferred();
  const secondSupplier = deferred();
  let calls = 0;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      calls += 1;
      if (calls === 1) {
        firstStarted.resolve();
        return firstSupplier.promise;
      }
      if (calls === 2) {
        secondStarted.resolve();
        return secondSupplier.promise;
      }
      throw new Error("unexpected extra supplier call");
    },
  });

  const pendingFirst = cache.check({ belt: "starter", version: "1.2.0" });
  await firstStarted.promise;
  assert.equal(calls, 1);

  // Advance clock by more than two maximum ages before the supplier completes.
  const completedAt1 = atOffset(2_500);
  clock.set(completedAt1);
  firstSupplier.resolve(noticeList([withdrawnNotice()], completedAt1));

  const first = await pendingFirst;
  assert.equal(first.refreshed, true);
  assert.equal(first.source, "supplier");
  assert.equal(first.refreshError, null);
  assert.equal(first.saved.checkedAt, completedAt1);
  assert.equal(first.noticeCheck.lastChecked, completedAt1);
  assert.equal(first.noticeCheck.stale, false);
  assert.equal(first.noticeCheck.status, "warn");
  assert.equal(storage.writeCount, 1);

  // Immediate reopen at completion time reuses the replacement without calling supplier.
  const reopened = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      throw new Error("should not call supplier on immediate reopen");
    },
  });
  const immediate = await reopened.check({ belt: "starter", version: "1.2.0" });
  assert.equal(immediate.refreshed, false);
  assert.equal(immediate.source, "cache");
  assert.equal(immediate.saved.checkedAt, completedAt1);
  assert.equal(immediate.noticeCheck.lastChecked, completedAt1);
  assert.equal(immediate.noticeCheck.stale, false);
  assert.equal(immediate.noticeCheck.status, "warn");

  // Exact boundary (completedAt1 + maxAgeMs) is still fresh.
  clock.set(atOffset(2_500 + MAX_AGE_MS));
  const atBoundary = await reopened.check({
    belt: "starter",
    version: "1.2.0",
  });
  assert.equal(atBoundary.refreshed, false);
  assert.equal(atBoundary.source, "cache");
  assert.equal(atBoundary.noticeCheck.stale, false);

  // One millisecond past boundary triggers a second refresh.
  clock.set(atOffset(2_500 + MAX_AGE_MS + 1));
  const pendingSecond = cache.check({ belt: "starter", version: "1.2.0" });
  await secondStarted.promise;
  assert.equal(calls, 2);

  const completedAt2 = atOffset(2_500 + MAX_AGE_MS + 1_200);
  clock.set(completedAt2);
  secondSupplier.resolve(noticeList([], completedAt2));

  const second = await pendingSecond;
  assert.equal(second.refreshed, true);
  assert.equal(second.source, "supplier");
  assert.equal(second.saved.checkedAt, completedAt2);
  assert.equal(second.noticeCheck.lastChecked, completedAt2);
  assert.equal(second.noticeCheck.stale, false);
  assert.equal(second.noticeCheck.status, "clear");
  assert.equal(storage.writeCount, 2);
});

test("delayed refresh replacing an expired copy records completion time and evaluates clear status consistently", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const started = deferred();
  const delayed = deferred();
  let calls = 0;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      calls += 1;
      if (calls === 1) return noticeList([withdrawnNotice()], T0);
      started.resolve();
      return delayed.promise;
    },
  });

  const seeded = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(seeded.saved.checkedAt, T0);
  assert.equal(seeded.noticeCheck.status, "warn");

  // Expire the saved copy.
  clock.set(atOffset(MAX_AGE_MS + 1_000));
  const pending = cache.check({ belt: "starter", version: "1.2.0" });
  await started.promise;
  assert.equal(calls, 2);

  // Advance another >1 maxAgeMs while supplier is in flight.
  const completedAt = atOffset(MAX_AGE_MS + 3_500);
  clock.set(completedAt);
  delayed.resolve(noticeList([], completedAt));

  const replaced = await pending;
  assert.equal(replaced.refreshed, true);
  assert.equal(replaced.source, "supplier");
  assert.equal(replaced.saved.checkedAt, completedAt);
  assert.equal(replaced.noticeCheck.lastChecked, completedAt);
  assert.equal(replaced.noticeCheck.stale, false);
  assert.equal(replaced.noticeCheck.status, "clear");

  // Reopen shortly after completion reuses the replacement.
  clock.advance(250);
  const reused = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(calls, 2);
  assert.equal(reused.refreshed, false);
  assert.equal(reused.source, "cache");
  assert.equal(reused.saved.checkedAt, completedAt);
  assert.equal(reused.noticeCheck.status, "clear");
  assert.equal(reused.noticeCheck.stale, false);
});

test("delayed failed refresh retains previous saved date and warning", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const started = deferred();
  const delayed = deferred();
  let calls = 0;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      calls += 1;
      if (calls === 1) return noticeList([withdrawnNotice()], T0);
      started.resolve();
      return delayed.promise;
    },
  });

  await cache.check({ belt: "starter", version: "1.2.0" });
  const rawBefore = storage.values.get(cachePath);
  const writesBefore = storage.writeCount;

  clock.set(atOffset(MAX_AGE_MS + 500));
  const pending = cache.check({ belt: "starter", version: "1.2.0" });
  await started.promise;
  assert.equal(calls, 2);

  clock.set(atOffset(MAX_AGE_MS + 4_000));
  delayed.reject(new Error("supplier timed out"));

  const failed = await pending;
  assert.equal(failed.refreshed, false);
  assert.equal(failed.source, "cache");
  assert.equal(failed.saved.checkedAt, T0);
  assert.equal(failed.noticeCheck.lastChecked, T0);
  assert.equal(failed.noticeCheck.stale, true);
  assert.equal(failed.noticeCheck.status, "warn");
  assert.equal(failed.noticeCheck.needsPerson, true);
  assert.equal(failed.refreshError, "supplier timed out");
  assert.equal(storage.writeCount, writesBefore);
  assert.equal(storage.values.get(cachePath), rawBefore);
});

test("delayed malformed replacement retains previous saved date and warning", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const started = deferred();
  const delayed = deferred();
  let calls = 0;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      calls += 1;
      if (calls === 1) return noticeList([withdrawnNotice()], T0);
      started.resolve();
      return delayed.promise;
    },
  });

  await cache.check({ belt: "starter", version: "1.2.0" });
  const rawBefore = storage.values.get(cachePath);
  const writesBefore = storage.writeCount;

  clock.set(atOffset(MAX_AGE_MS + 500));
  const pending = cache.check({ belt: "starter", version: "1.2.0" });
  await started.promise;
  assert.equal(calls, 2);

  clock.set(atOffset(MAX_AGE_MS + 4_000));
  delayed.resolve({ format_version: 2, generated_at: T0, notices: [] });

  const result = await pending;
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "cache");
  assert.equal(result.saved.checkedAt, T0);
  assert.equal(result.noticeCheck.lastChecked, T0);
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.needsPerson, true);
  assert.equal(typeof result.refreshError, "string");
  assert.equal(storage.writeCount, writesBefore);
  assert.equal(storage.values.get(cachePath), rawBefore);
});

test("invalid completion clock rejects without overwriting saved cache", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const started = deferred();
  const delayed = deferred();
  let failClock = false;
  let supplierCalls = 0;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => (failClock ? new Date("invalid") : clock.now()),
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierCalls += 1;
      if (supplierCalls === 1) return noticeList([withdrawnNotice()], T0);
      started.resolve();
      return delayed.promise;
    },
  });

  await cache.check({ belt: "starter", version: "1.2.0" });
  const rawBefore = storage.values.get(cachePath);
  const writesBefore = storage.writeCount;

  clock.set(atOffset(MAX_AGE_MS + 1_000));
  const pending = cache.check({ belt: "starter", version: "1.2.0" });
  await started.promise;
  failClock = true;
  delayed.resolve(noticeList([], T0));

  await assert.rejects(pending, TypeError);
  assert.equal(storage.writeCount, writesBefore);
  assert.equal(storage.values.get(cachePath), rawBefore);
});
