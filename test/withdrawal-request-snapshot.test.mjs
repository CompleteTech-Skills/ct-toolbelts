import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";

const MAX_AGE_MS = 1_000;
const T0 = "2026-12-20T10:00:00.000Z";
const atOffset = (ms) => new Date(Date.parse(T0) + ms).toISOString();
const cachePath = resolve("cache", "withdrawal-request-snapshot.json");

const alphaV1Notice = {
  belt: "alpha",
  version: "1.0.0",
  state: "withdrawn",
  reason: "Synthetic withdrawal for alpha 1.0.0.",
  at: "2026-12-19T08:00:00.000Z",
};

const alphaV2Notice = {
  belt: "alpha",
  version: "1.1.0",
  state: "withdrawn",
  reason: "Synthetic withdrawal for alpha 1.1.0.",
  at: "2026-12-19T09:00:00.000Z",
};

const betaNotice = {
  belt: "beta",
  version: "2.0.0",
  state: "withdrawn",
  reason: "Synthetic withdrawal for beta 2.0.0.",
  at: "2026-12-19T10:00:00.000Z",
};

const noticeList = (notices, generated_at = T0) => ({
  format_version: 1,
  generated_at,
  notices,
});

const savedEnvelope = (notices, checkedAt) =>
  `${JSON.stringify({ format: 1, value: { list: noticeList(notices, checkedAt), checkedAt } })}\n`;

function deferred() {
  let resolvePromise;
  let rejectPromise;
  const promise = new Promise((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

function makeClock(iso) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set(nextIso) {
      current = new Date(nextIso);
    },
  };
}

function memoryFiles(initial = new Map()) {
  const values = new Map(initial);
  const locks = new Map();
  let readCount = 0;
  let writeCount = 0;
  let lockCount = 0;
  let beforeRead = null;
  return {
    values,
    get readCount() {
      return readCount;
    },
    get writeCount() {
      return writeCount;
    },
    get lockCount() {
      return lockCount;
    },
    setBeforeRead(hook) {
      beforeRead = hook;
    },
    api: {
      async read(path) {
        readCount += 1;
        if (beforeRead !== null) await beforeRead(path);
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        writeCount += 1;
        values.set(path, text);
      },
      async withLock(path, action) {
        lockCount += 1;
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

test("fresh cache hit keeps original target when selection changes while read is pending", async () => {
  const storage = memoryFiles(
    new Map([[cachePath, savedEnvelope([alphaV1Notice, betaNotice], T0)]]),
  );
  const readStarted = deferred();
  const allowRead = deferred();
  storage.setBeforeRead(async () => {
    readStarted.resolve();
    await allowRead.promise;
  });

  const clock = makeClock(atOffset(500));
  let supplierCalls = 0;
  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierCalls += 1;
      throw new Error("supplier must not run for a fresh cache hit");
    },
  });

  const selection = { belt: "alpha", version: "1.0.0" };
  const pending = cache.check(selection);
  await readStarted.promise;

  // Caller reuses the selection object for another belt while read is pending.
  selection.belt = "beta";
  selection.version = "2.0.0";
  allowRead.resolve();

  const result = await pending;
  assert.equal(supplierCalls, 0);
  assert.equal(storage.writeCount, 0);
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "cache");
  assert.equal(result.refreshError, null);
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.needsPerson, true);
  assert.equal(result.noticeCheck.stale, false);
  assert.equal(result.noticeCheck.lastChecked, T0);
  assert.equal(result.noticeCheck.notice.belt, "alpha");
  assert.equal(result.noticeCheck.notice.version, "1.0.0");
  assert.equal(result.noticeCheck.notice.reason, alphaV1Notice.reason);
  assert.match(result.noticeCheck.text, /alpha/);
  assert.doesNotMatch(result.noticeCheck.text, /beta/);

  // A subsequent request using the mutated selection sees beta's own target.
  storage.setBeforeRead(null);
  const later = await cache.check(selection);
  assert.equal(later.source, "cache");
  assert.equal(later.noticeCheck.notice.belt, "beta");
  assert.equal(later.noticeCheck.notice.version, "2.0.0");
  assert.equal(later.noticeCheck.notice.reason, betaNotice.reason);
  assert.equal(later.noticeCheck.lastChecked, T0);
});

test("successful refresh keeps original target when selection changes while supplier is pending", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const supplierStarted = deferred();
  const supplierResult = deferred();

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierStarted.resolve();
      return supplierResult.promise;
    },
  });

  const selection = { belt: "alpha", version: "1.0.0" };
  const pending = cache.check(selection);
  await supplierStarted.promise;

  selection.belt = "beta";
  selection.version = "2.0.0";

  const completedAt = atOffset(2_000);
  clock.set(completedAt);
  supplierResult.resolve(noticeList([alphaV1Notice, betaNotice], completedAt));

  const result = await pending;
  assert.equal(storage.writeCount, 1);
  assert.equal(result.refreshed, true);
  assert.equal(result.source, "supplier");
  assert.equal(result.refreshError, null);
  assert.equal(result.saved.checkedAt, completedAt);
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.needsPerson, true);
  assert.equal(result.noticeCheck.stale, false);
  assert.equal(result.noticeCheck.lastChecked, completedAt);
  assert.equal(result.noticeCheck.notice.belt, "alpha");
  assert.equal(result.noticeCheck.notice.version, "1.0.0");
  assert.equal(result.noticeCheck.notice.reason, alphaV1Notice.reason);
  assert.match(result.noticeCheck.text, /alpha/);
  assert.doesNotMatch(result.noticeCheck.text, /beta/);

  // Later request with the mutated selection reads beta from the refreshed cache.
  const later = await cache.check(selection);
  assert.equal(later.refreshed, false);
  assert.equal(later.source, "cache");
  assert.equal(later.noticeCheck.notice.belt, "beta");
  assert.equal(later.noticeCheck.notice.version, "2.0.0");
  assert.equal(later.noticeCheck.notice.reason, betaNotice.reason);
  assert.equal(later.noticeCheck.lastChecked, completedAt);
});

test("offline fallback keeps original target, reason, and last check time when selection changes", async () => {
  const storage = memoryFiles(
    new Map([[cachePath, savedEnvelope([alphaV1Notice, betaNotice], T0)]]),
  );
  const clock = makeClock(atOffset(MAX_AGE_MS + 500));
  const supplierStarted = deferred();
  const supplierResult = deferred();

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierStarted.resolve();
      return supplierResult.promise;
    },
  });

  const selection = { belt: "alpha", version: "1.0.0" };
  const pending = cache.check(selection);
  await supplierStarted.promise;

  selection.belt = "beta";
  selection.version = "2.0.0";
  supplierResult.reject(new Error("offline"));

  const result = await pending;
  assert.equal(storage.writeCount, 0);
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "cache");
  assert.equal(result.refreshError, "offline");
  assert.equal(result.saved.checkedAt, T0);
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.needsPerson, true);
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.lastChecked, T0);
  assert.equal(result.noticeCheck.notice.belt, "alpha");
  assert.equal(result.noticeCheck.notice.version, "1.0.0");
  assert.equal(result.noticeCheck.notice.reason, alphaV1Notice.reason);
  assert.match(result.noticeCheck.text, /alpha/);
  assert.doesNotMatch(result.noticeCheck.text, /beta/);
});

test("offline fallback with no saved cache keeps original belt in unknown notice text", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const supplierStarted = deferred();
  const supplierResult = deferred();

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierStarted.resolve();
      return supplierResult.promise;
    },
  });

  const selection = { belt: "alpha", version: "1.0.0" };
  const pending = cache.check(selection);
  await supplierStarted.promise;

  selection.belt = "beta";
  selection.version = "2.0.0";
  supplierResult.reject(new Error("offline"));

  const result = await pending;
  assert.equal(storage.writeCount, 0);
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "none");
  assert.equal(result.saved, null);
  assert.equal(result.refreshError, "offline");
  assert.equal(result.noticeCheck.status, "unknown");
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.lastChecked, null);
  assert.match(result.noticeCheck.text, /alpha/);
  assert.doesNotMatch(result.noticeCheck.text, /beta/);
});

test("overlapping requests for different versions reusing one selection object each see their own target", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const supplierStarted = deferred();
  const supplierResult = deferred();
  let supplierCalls = 0;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierCalls += 1;
      supplierStarted.resolve();
      return supplierResult.promise;
    },
  });

  const selection = { belt: "alpha", version: "1.0.0" };
  const firstPending = cache.check(selection);
  await supplierStarted.promise;

  // Reuse the same selection object for a second version while the first holds the lock.
  selection.version = "1.1.0";
  const secondPending = cache.check(selection);

  // Mutate the object again while the second request waits on the lock.
  selection.belt = "beta";
  selection.version = "2.0.0";

  const completedAt = atOffset(1_500);
  clock.set(completedAt);
  supplierResult.resolve(
    noticeList([alphaV1Notice, alphaV2Notice, betaNotice], completedAt),
  );

  const [first, second] = await Promise.all([firstPending, secondPending]);
  assert.equal(supplierCalls, 1);
  assert.equal(storage.writeCount, 1);

  assert.equal(first.refreshed, true);
  assert.equal(first.source, "supplier");
  assert.equal(first.noticeCheck.status, "warn");
  assert.equal(first.noticeCheck.stale, false);
  assert.equal(first.noticeCheck.lastChecked, completedAt);
  assert.equal(first.noticeCheck.notice.belt, "alpha");
  assert.equal(first.noticeCheck.notice.version, "1.0.0");
  assert.equal(first.noticeCheck.notice.reason, alphaV1Notice.reason);

  assert.equal(second.refreshed, false);
  assert.equal(second.source, "cache");
  assert.equal(second.noticeCheck.status, "warn");
  assert.equal(second.noticeCheck.stale, false);
  assert.equal(second.noticeCheck.lastChecked, completedAt);
  assert.equal(second.noticeCheck.notice.belt, "alpha");
  assert.equal(second.noticeCheck.notice.version, "1.1.0");
  assert.equal(second.noticeCheck.notice.reason, alphaV2Notice.reason);

  // A later request sees the new target on the mutated selection object.
  const third = await cache.check(selection);
  assert.equal(supplierCalls, 1);
  assert.equal(third.refreshed, false);
  assert.equal(third.source, "cache");
  assert.equal(third.noticeCheck.status, "warn");
  assert.equal(third.noticeCheck.stale, false);
  assert.equal(third.noticeCheck.lastChecked, completedAt);
  assert.equal(third.noticeCheck.notice.belt, "beta");
  assert.equal(third.noticeCheck.notice.version, "2.0.0");
  assert.equal(third.noticeCheck.notice.reason, betaNotice.reason);

  // And an unlisted version reports clear for that version.
  const clearResult = await cache.check({ belt: "alpha", version: "9.0.0" });
  assert.equal(clearResult.source, "cache");
  assert.equal(clearResult.noticeCheck.status, "clear");
  assert.equal(clearResult.noticeCheck.notice, null);
  assert.equal(clearResult.noticeCheck.lastChecked, completedAt);
});

test("invalid input is rejected before lock or supplier calls", async () => {
  const storage = memoryFiles();
  let supplierCalls = 0;
  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => new Date(T0),
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierCalls += 1;
      return noticeList([alphaV1Notice], T0);
    },
  });

  await assert.rejects(
    () => cache.check({ belt: 123, version: "1.0.0" }),
    TypeError,
  );
  await assert.rejects(
    () => cache.check({ belt: "alpha", version: null }),
    TypeError,
  );
  assert.equal(storage.lockCount, 0);
  assert.equal(storage.readCount, 0);
  assert.equal(storage.writeCount, 0);
  assert.equal(supplierCalls, 0);
});
