import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";

const MAX_AGE_MS = 1_000;
const T0 = "2026-12-20T10:00:00.000Z";
const atOffset = (milliseconds) =>
  new Date(Date.parse(T0) + milliseconds).toISOString();
const cachePath = resolve("cache", "notice-refresh-list-replacement.json");

const notice = (belt, version, state, reason) => ({
  belt,
  version,
  state,
  reason,
  at: T0,
});

const list = (notices, generatedAt) => ({
  format_version: 1,
  generated_at: generatedAt,
  notices,
});

function memoryFiles() {
  const values = new Map();
  const locks = new Map();
  return {
    values,
    api: {
      async read(path) {
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path) ?? Promise.resolve();
        let release;
        const current = new Promise((resolveLock) => {
          release = resolveLock;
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

function fakeClock(iso) {
  let current = new Date(iso);
  return {
    now: () => new Date(current.getTime()),
    set(when) {
      current = new Date(when);
    },
  };
}

const initialList = (generatedAt) =>
  list(
    [
      notice("keep", null, "withdrawn", "Retained withdrawal reason."),
      notice("remove", "2.0.0", "on-hold", "Removed hold reason."),
    ],
    generatedAt,
  );

test("successful replacement is authoritative on a later offline reopen", async () => {
  const storage = memoryFiles();
  const clock = fakeClock(T0);
  const replacementAt = atOffset(MAX_AGE_MS + 1);
  const replacementList = list(
    [
      notice("keep", null, "withdrawn", "Retained withdrawal reason."),
      notice("add", "3.4.0", "withdrawn", "New version-specific reason."),
    ],
    replacementAt,
  );
  const suppliedLists = [initialList(T0), replacementList];
  let supplierCalls = 0;
  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      const supplied = suppliedLists[supplierCalls];
      supplierCalls += 1;
      if (supplied === undefined) throw new Error("notice supplier offline");
      return supplied;
    },
  });

  const seeded = await cache.check({ belt: "keep", version: "9.0.0" });
  assert.equal(seeded.noticeCheck.status, "warn");
  assert.equal(seeded.noticeCheck.notice.reason, "Retained withdrawal reason.");
  assert.equal(seeded.noticeCheck.lastChecked, T0);
  assert.equal(seeded.noticeCheck.stale, false);

  clock.set(replacementAt);
  const refreshed = await cache.check({ belt: "remove", version: "2.0.0" });
  assert.equal(refreshed.refreshed, true);
  assert.equal(refreshed.source, "supplier");
  assert.equal(refreshed.noticeCheck.status, "clear");
  assert.equal(refreshed.saved.checkedAt, replacementAt);
  assert.equal(supplierCalls, 2);

  clock.set(atOffset(MAX_AGE_MS * 2 + 2));
  const offlineReopen = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      throw new Error("notice supplier offline");
    },
  });

  const retained = await offlineReopen.check({
    belt: "keep",
    version: "9.0.0",
  });
  assert.equal(retained.noticeCheck.status, "warn");
  assert.equal(retained.noticeCheck.notice.state, "withdrawn");
  assert.equal(
    retained.noticeCheck.notice.reason,
    "Retained withdrawal reason.",
  );
  assert.equal(retained.noticeCheck.notice.version, null);
  assert.equal(retained.noticeCheck.lastChecked, replacementAt);
  assert.equal(retained.noticeCheck.stale, true);

  const removed = await offlineReopen.check({
    belt: "remove",
    version: "2.0.0",
  });
  assert.equal(removed.noticeCheck.status, "unknown");
  assert.equal(removed.noticeCheck.notice, null);
  assert.equal(removed.noticeCheck.lastChecked, replacementAt);
  assert.equal(removed.noticeCheck.stale, true);

  const addedVersion = await offlineReopen.check({
    belt: "add",
    version: "3.4.0",
  });
  assert.equal(addedVersion.noticeCheck.status, "warn");
  assert.equal(addedVersion.noticeCheck.notice.state, "withdrawn");
  assert.equal(
    addedVersion.noticeCheck.notice.reason,
    "New version-specific reason.",
  );
  assert.equal(addedVersion.noticeCheck.notice.version, "3.4.0");
  assert.equal(addedVersion.noticeCheck.lastChecked, replacementAt);
  assert.equal(addedVersion.noticeCheck.stale, true);

  const otherVersion = await offlineReopen.check({
    belt: "add",
    version: "3.4.1",
  });
  assert.equal(otherVersion.noticeCheck.status, "unknown");
  assert.equal(otherVersion.noticeCheck.notice, null);
  assert.equal(otherVersion.noticeCheck.lastChecked, replacementAt);
  assert.equal(otherVersion.noticeCheck.stale, true);
});

test("failed replacement preserves original warning evidence for offline reopen", async () => {
  const storage = memoryFiles();
  const clock = fakeClock(T0);
  let supplierCalls = 0;
  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      supplierCalls += 1;
      if (supplierCalls === 1) return initialList(T0);
      throw new Error("replacement unavailable");
    },
  });

  await cache.check({ belt: "keep", version: "8.0.0" });
  const originalText = storage.values.get(cachePath);
  clock.set(atOffset(MAX_AGE_MS + 1));
  const failedRefresh = await cache.check({ belt: "remove", version: "2.0.0" });
  assert.equal(failedRefresh.refreshed, false);
  assert.equal(failedRefresh.source, "cache");
  assert.equal(failedRefresh.refreshError, "replacement unavailable");
  assert.equal(failedRefresh.saved.checkedAt, T0);
  assert.equal(failedRefresh.noticeCheck.stale, true);

  const offlineReopen = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier: () => {
      throw new Error("still offline");
    },
  });
  const keep = await offlineReopen.check({ belt: "keep", version: "8.0.0" });
  assert.equal(keep.noticeCheck.status, "warn");
  assert.equal(keep.noticeCheck.notice.reason, "Retained withdrawal reason.");
  assert.equal(keep.noticeCheck.notice.version, null);
  assert.equal(keep.noticeCheck.lastChecked, T0);
  assert.equal(keep.noticeCheck.stale, true);

  const remove = await offlineReopen.check({
    belt: "remove",
    version: "2.0.0",
  });
  assert.equal(remove.noticeCheck.status, "warn");
  assert.equal(remove.noticeCheck.notice.state, "on-hold");
  assert.equal(remove.noticeCheck.notice.reason, "Removed hold reason.");
  assert.equal(remove.noticeCheck.notice.version, "2.0.0");
  assert.equal(remove.noticeCheck.lastChecked, T0);
  assert.equal(remove.noticeCheck.stale, true);
  assert.equal(supplierCalls, 2);
  assert.equal(storage.values.get(cachePath), originalText);
});
