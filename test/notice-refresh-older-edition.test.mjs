import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";

const MAX_AGE_MS = 1_000;
const T0 = "2026-12-20T10:00:00.000Z";
const cachePath = resolve("cache", "belt-notices-older-edition.json");

const withdrawnNotice = {
  belt: "starter",
  version: "1.2.0",
  state: "withdrawn",
  reason: "Synthetic withdrawal notice.",
  at: "2026-12-19T08:00:00.000Z",
};

const noticeList = (notices, generated_at) => ({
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
    set(iso) {
      current = new Date(iso);
    },
  };
}

function makeCache(storage, clock, supplier) {
  return createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: MAX_AGE_MS,
    supplier,
  });
}

test("older empty publication after withdrawal fails refresh and survives offline reopen", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  let calls = 0;
  const cache = makeCache(storage, clock, () => {
    calls += 1;
    if (calls === 1) return noticeList([withdrawnNotice], T0);
    return noticeList([], "2026-12-20T09:59:59.999Z");
  });

  const first = await cache.check({ belt: "starter", version: "1.2.0" });
  const originalText = storage.values.get(cachePath);
  assert.equal(first.noticeCheck.status, "warn");
  assert.equal(first.noticeCheck.stale, false);

  clock.set("2026-12-20T10:00:01.001Z");
  const rejected = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(rejected.refreshed, false);
  assert.equal(rejected.source, "cache");
  assert.equal(rejected.saved.checkedAt, T0);
  assert.equal(rejected.noticeCheck.lastChecked, T0);
  assert.equal(rejected.noticeCheck.stale, true);
  assert.equal(rejected.noticeCheck.status, "warn");
  assert.equal(rejected.noticeCheck.needsPerson, true);
  assert.match(rejected.refreshError, /older publication/i);
  assert.equal(storage.writeCount, 1);
  assert.equal(storage.values.get(cachePath), originalText);

  const reopened = makeCache(storage, clock, () => {
    throw new Error("offline");
  });
  const offline = await reopened.check({ belt: "starter", version: "1.2.0" });
  assert.equal(offline.refreshed, false);
  assert.equal(offline.source, "cache");
  assert.equal(offline.saved.checkedAt, T0);
  assert.equal(offline.noticeCheck.lastChecked, T0);
  assert.equal(offline.noticeCheck.stale, true);
  assert.equal(offline.noticeCheck.status, "warn");
});

test("equivalent publication instants with different offsets are accepted", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  let calls = 0;
  const cache = makeCache(storage, clock, () => {
    calls += 1;
    return calls === 1
      ? noticeList([withdrawnNotice], T0)
      : noticeList([], "2026-12-20T05:00:00.000-05:00");
  });

  await cache.check({ belt: "starter", version: "1.2.0" });
  clock.set("2026-12-20T10:00:01.001Z");
  const result = await cache.check({ belt: "starter", version: "1.2.0" });

  assert.equal(result.refreshed, true);
  assert.equal(result.refreshError, null);
  assert.equal(result.saved.list.generated_at, "2026-12-20T05:00:00.000-05:00");
  assert.equal(result.noticeCheck.status, "clear");
  assert.equal(storage.writeCount, 2);
});

test("a genuinely newer publication replaces the saved edition", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  let calls = 0;
  const cache = makeCache(storage, clock, () => {
    calls += 1;
    return calls === 1
      ? noticeList([], T0)
      : noticeList([withdrawnNotice], "2026-12-20T10:00:00.001Z");
  });

  await cache.check({ belt: "starter", version: "1.2.0" });
  clock.set("2026-12-20T10:00:01.001Z");
  const result = await cache.check({ belt: "starter", version: "1.2.0" });

  assert.equal(result.refreshed, true);
  assert.equal(result.refreshError, null);
  assert.equal(result.saved.list.generated_at, "2026-12-20T10:00:00.001Z");
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(storage.writeCount, 2);
});
