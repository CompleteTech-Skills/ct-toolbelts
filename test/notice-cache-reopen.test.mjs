import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import {
  nodeSettingsFiles,
  SettingsFileError,
} from "../packages/core/src/settings-file.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = "2026-12-20T10:00:00.000Z";
const T1 = "2026-12-21T10:00:00.000Z";
const T_EXPIRED = "2026-12-25T10:00:00.000Z";
const cachePath = resolve("cache", "belt-notices.json");

const notice = (overrides = {}) => ({
  belt: "starter",
  version: "1.2.0",
  state: "withdrawn",
  reason: "A synthetic security issue was confirmed.",
  at: "2026-12-19T08:00:00.000Z",
  ...overrides,
});

const noticeList = (notices = [notice()], generated_at = T0) => ({
  format_version: 1,
  generated_at,
  notices,
});

function memoryFiles(initial = new Map()) {
  const values = new Map(initial);
  const locks = new Map();
  let writeCount = 0;
  let failWrite = false;
  return {
    values,
    get writeCount() {
      return writeCount;
    },
    failWrites(value = true) {
      failWrite = value;
    },
    api: {
      async read(path) {
        return values.has(path) ? values.get(path) : null;
      },
      async replace(path, text) {
        if (failWrite) throw new Error("write failed");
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
  };
}

function reviewInput(noticeCheck, beltName = "starter", version = "1.2.0") {
  return {
    belt: {
      requestId: "request-1",
      name: "Starter belt",
      description: "Synthetic belt details.",
      warning: describeScore(
        { display: "10", level: "good" },
        { estimate: false, personPresent: true },
      ),
      items: [
        {
          id: "skill-1",
          kind: "skill",
          name: "Writer",
          provider: "Example",
          trust: "community",
          tokens: 10,
        },
      ],
    },
    beltName,
    version,
    noticeCheck,
  };
}

test("reopen reuses a fresh saved copy without calling the supplier", async () => {
  const storage = memoryFiles();
  let firstCalls = 0;
  const first = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => new Date(T0),
    maxAgeMs: 2 * DAY,
    supplier: () => {
      firstCalls += 1;
      return noticeList();
    },
  });

  const initial = await first.check({ belt: "starter", version: "1.2.0" });
  assert.equal(firstCalls, 1);
  assert.equal(storage.writeCount, 1);
  assert.equal(initial.refreshed, true);
  assert.equal(initial.source, "supplier");
  assert.equal(initial.refreshError, null);
  assert.equal(initial.noticeCheck.status, "warn");
  assert.equal(initial.noticeCheck.needsPerson, true);
  assert.equal(initial.noticeCheck.stale, false);
  assert.equal(initial.noticeCheck.lastChecked, T0);

  let secondCalls = 0;
  const reopened = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => new Date(T1),
    maxAgeMs: 2 * DAY,
    supplier: () => {
      secondCalls += 1;
      throw new Error("should not be called while fresh");
    },
  });

  const reused = await reopened.check({ belt: "starter", version: "1.2.0" });
  assert.equal(secondCalls, 0);
  assert.equal(storage.writeCount, 1);
  assert.equal(reused.refreshed, false);
  assert.equal(reused.source, "cache");
  assert.equal(reused.refreshError, null);
  assert.equal(reused.noticeCheck.status, "warn");
  assert.equal(reused.noticeCheck.lastChecked, T0);

  // Exact boundary (age === maxAgeMs) is still fresh.
  const atBoundary = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => new Date(Date.parse(T0) + 2 * DAY),
    maxAgeMs: 2 * DAY,
    supplier: () => {
      throw new Error("boundary should still reuse cache");
    },
  });
  const boundaryResult = await atBoundary.check({
    belt: "starter",
    version: "9.9.9",
  });
  assert.equal(boundaryResult.source, "cache");
  assert.equal(boundaryResult.noticeCheck.status, "clear");
  assert.equal(boundaryResult.noticeCheck.lastChecked, T0);
});

test("reopen persists and reads notices from a real temporary file", async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-notice-cache-")));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const filePath = join(dir, "notices.json");
  const files = nodeSettingsFiles();

  const writer = createNoticeCacheReopen({
    path: filePath,
    files,
    now: () => new Date(T0),
    maxAgeMs: DAY,
    supplier: () => noticeList([notice({ version: null })]),
  });
  const saved = await writer.check({ belt: "starter", version: "2.0.0" });
  assert.equal(saved.refreshed, true);
  assert.equal(saved.noticeCheck.status, "warn");

  let supplierCalls = 0;
  const reopened = createNoticeCacheReopen({
    path: filePath,
    files,
    now: () => new Date(Date.parse(T0) + 60_000),
    maxAgeMs: DAY,
    supplier: () => {
      supplierCalls += 1;
      return noticeList([]);
    },
  });
  const result = await reopened.check({ belt: "starter", version: "3.0.0" });
  assert.equal(supplierCalls, 0);
  assert.equal(result.source, "cache");
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.lastChecked, T0);
});

test("exact-version and all-version notices match properly while fresh", async () => {
  const storage = memoryFiles();
  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => new Date(T0),
    maxAgeMs: DAY,
    supplier: () =>
      noticeList([
        notice({ belt: "exact", version: "1.0.0", state: "withdrawn" }),
        notice({ belt: "all", version: null, state: "on-hold" }),
      ]),
  });

  const exactMatch = await cache.check({ belt: "exact", version: "1.0.0" });
  assert.equal(exactMatch.noticeCheck.status, "warn");
  assert.equal(exactMatch.noticeCheck.notice.state, "withdrawn");

  const exactOther = await cache.check({ belt: "exact", version: "1.0.1" });
  assert.equal(exactOther.noticeCheck.status, "clear");
  assert.equal(exactOther.noticeCheck.notice, null);

  const allMatch = await cache.check({ belt: "all", version: "9.9.9" });
  assert.equal(allMatch.noticeCheck.status, "warn");
  assert.equal(allMatch.noticeCheck.notice.state, "on-hold");

  const differentBelt = await cache.check({ belt: "other", version: "1.0.0" });
  assert.equal(differentBelt.noticeCheck.status, "clear");
});

test("expired data with a match preserves last check and still warns offline", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  let shouldFail = false;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: DAY,
    supplier: async () => {
      if (shouldFail) throw new Error("offline\u202Efailure");
      return noticeList();
    },
  });

  await cache.check({ belt: "starter", version: "1.2.0" });
  const rawBefore = storage.values.get(cachePath);
  const writesBefore = storage.writeCount;

  clock.set(T_EXPIRED);
  shouldFail = true;

  const result = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "cache");
  assert.equal(result.noticeCheck.status, "warn");
  assert.equal(result.noticeCheck.needsPerson, true);
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.lastChecked, T0);
  assert.equal(result.saved.checkedAt, T0);
  assert.equal(storage.writeCount, writesBefore);
  assert.equal(storage.values.get(cachePath), rawBefore);
  assert.doesNotMatch(result.refreshError, /[\p{Cc}\p{Cf}\u2028\u2029]/u);

  const screen = withdrawalReviewScreen(reviewInput(result.noticeCheck));
  assert.equal(screen.stage, "notice-review");
  const html = renderNodes(screen.body);
  assert.match(html, new RegExp(`Last checked: ${T0.replace(/\./g, "\\.")}`));
  assert.match(html, /saved result is stale/);
  assert.match(html, /Notice issued: 2026-12-19T08:00:00\.000Z/);
});

test("expired data without a match returns unknown instead of clear", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  let shouldFail = false;

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: DAY,
    supplier: () => {
      if (shouldFail) throw new Error("network unavailable");
      return noticeList([]);
    },
  });

  const fresh = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(fresh.noticeCheck.status, "clear");

  clock.set(T_EXPIRED);
  shouldFail = true;
  const writesBefore = storage.writeCount;

  const stale = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(stale.refreshed, false);
  assert.equal(stale.source, "cache");
  assert.equal(stale.noticeCheck.status, "unknown");
  assert.notEqual(stale.noticeCheck.status, "clear");
  assert.equal(stale.noticeCheck.needsPerson, false);
  assert.equal(stale.noticeCheck.stale, true);
  assert.equal(stale.noticeCheck.lastChecked, T0);
  assert.match(stale.noticeCheck.text, /2026-12-20T10:00:00\.000Z/);
  assert.equal(storage.writeCount, writesBefore);

  const screen = withdrawalReviewScreen(reviewInput(stale.noticeCheck));
  assert.equal(screen.stage, "belt");
  const html = renderNodes(screen.body);
  assert.match(html, new RegExp(`Last checked: ${T0.replace(/\./g, "\\.")}`));
});

test("a check waiting for the cache lock samples the clock after the wait", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  const initial = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: 1_000,
    supplier: () => noticeList([], T0),
  });
  await initial.check({ belt: "starter", version: "1.2.0" });

  let calls = 0;
  const queued = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: 1_000,
    supplier: () => {
      calls += 1;
      throw new Error("offline");
    },
  });

  let pending;
  await storage.api.withLock(cachePath, async () => {
    pending = queued.check({ belt: "starter", version: "1.2.0" });
    clock.set(new Date(Date.parse(T0) + 2_000).toISOString());
  });
  const result = await pending;

  assert.equal(calls, 1);
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "cache");
  assert.equal(result.noticeCheck.status, "unknown");
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.saved.checkedAt, T0);
});

test("no previous check returns unknown distinct from clear and never saves a check date", async () => {
  const storage = memoryFiles();
  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => new Date(T0),
    maxAgeMs: DAY,
    supplier: async () => {
      throw new Error("no fixture available");
    },
  });

  const result = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(result.refreshed, false);
  assert.equal(result.source, "none");
  assert.equal(result.saved, null);
  assert.equal(result.noticeCheck.status, "unknown");
  assert.notEqual(result.noticeCheck.status, "clear");
  assert.equal(result.noticeCheck.stale, true);
  assert.equal(result.noticeCheck.lastChecked, null);
  assert.match(result.noticeCheck.text, /never checked/i);
  assert.equal(result.refreshError, "no fixture available");
  assert.equal(storage.writeCount, 0);
  assert.equal(storage.values.has(cachePath), false);

  const screen = withdrawalReviewScreen(reviewInput(result.noticeCheck));
  assert.match(renderNodes(screen.body), /No saved check is available/);
});

test("malformed replacement data is rejected before saving its check date and preserves last good copy", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  let nextValue = noticeList();

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: DAY,
    supplier: () => nextValue,
  });

  const initial = await cache.check({ belt: "starter", version: "1.2.0" });
  assert.equal(initial.refreshed, true);
  const rawGood = storage.values.get(cachePath);
  const writesAfterGood = storage.writeCount;

  clock.set(T_EXPIRED);
  for (const malformed of [
    null,
    "not-an-object",
    { format_version: 2, generated_at: T_EXPIRED, notices: [] },
    { format_version: 1, generated_at: "bad-date", notices: [] },
    {
      format_version: 1,
      generated_at: T_EXPIRED,
      notices: [notice({ extra: true })],
    },
  ]) {
    nextValue = malformed;
    const result = await cache.check({ belt: "starter", version: "1.2.0" });
    assert.equal(result.refreshed, false);
    assert.equal(result.source, "cache");
    assert.equal(result.saved.checkedAt, T0);
    assert.equal(result.noticeCheck.lastChecked, T0);
    assert.equal(result.noticeCheck.stale, true);
    assert.equal(typeof result.refreshError, "string");
    assert.equal(storage.writeCount, writesAfterGood);
    assert.equal(storage.values.get(cachePath), rawGood);
  }
});

test("write failure during replacement rejects and leaves previous saved copy intact", async () => {
  const storage = memoryFiles();
  const clock = makeClock(T0);
  let payload = noticeList();

  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: clock.now,
    maxAgeMs: DAY,
    supplier: () => payload,
  });

  await cache.check({ belt: "starter", version: "1.2.0" });
  const rawBefore = storage.values.get(cachePath);

  clock.set(T_EXPIRED);
  payload = noticeList([]);
  storage.failWrites(true);

  await assert.rejects(
    cache.check({ belt: "starter", version: "1.2.0" }),
    /write failed/,
  );
  assert.equal(storage.values.get(cachePath), rawBefore);
});

test("concurrent checks on an empty cache refresh once and reuse the saved copy", async () => {
  const storage = memoryFiles();
  let calls = 0;

  const makeHandle = () =>
    createNoticeCacheReopen({
      path: cachePath,
      files: storage.api,
      now: () => new Date(T0),
      maxAgeMs: DAY,
      supplier: async () => {
        calls += 1;
        await Promise.resolve();
        return noticeList();
      },
    });

  const [first, second] = await Promise.all([
    makeHandle().check({ belt: "starter", version: "1.2.0" }),
    makeHandle().check({ belt: "starter", version: "1.2.0" }),
  ]);

  assert.equal(calls, 1);
  assert.equal(storage.writeCount, 1);
  assert.equal([first, second].filter((r) => r.refreshed).length, 1);
  assert.equal([first, second].filter((r) => r.source === "cache").length, 1);
});

test("damaged cache file rejects without overwriting or calling supplier", async () => {
  const raw = "{not valid json";
  const storage = memoryFiles(new Map([[cachePath, raw]]));
  let calls = 0;
  const cache = createNoticeCacheReopen({
    path: cachePath,
    files: storage.api,
    now: () => new Date(T0),
    maxAgeMs: DAY,
    supplier: () => {
      calls += 1;
      return noticeList();
    },
  });

  await assert.rejects(
    cache.check({ belt: "starter", version: "1.2.0" }),
    SettingsFileError,
  );
  assert.equal(calls, 0);
  assert.equal(storage.writeCount, 0);
  assert.equal(storage.values.get(cachePath), raw);
});

test("invalid options and inputs throw TypeError without side effects", async () => {
  const storage = memoryFiles();
  const base = {
    path: cachePath,
    files: storage.api,
    now: () => new Date(T0),
    maxAgeMs: DAY,
    supplier: () => noticeList(),
  };

  assert.throws(
    () => createNoticeCacheReopen({ ...base, path: "relative/path.json" }),
    TypeError,
  );
  assert.throws(
    () => createNoticeCacheReopen({ ...base, maxAgeMs: 0 }),
    TypeError,
  );
  assert.throws(
    () => createNoticeCacheReopen({ ...base, maxAgeMs: -1 }),
    TypeError,
  );
  assert.throws(
    () => createNoticeCacheReopen({ ...base, maxAgeMs: Infinity }),
    TypeError,
  );
  assert.throws(
    () => createNoticeCacheReopen({ ...base, now: null }),
    TypeError,
  );
  assert.throws(
    () => createNoticeCacheReopen({ ...base, supplier: null }),
    TypeError,
  );
  assert.throws(
    () => createNoticeCacheReopen({ ...base, files: {} }),
    TypeError,
  );

  const cache = createNoticeCacheReopen(base);
  await assert.rejects(cache.check({ belt: 123, version: "1.0.0" }), TypeError);
  await assert.rejects(
    cache.check({ belt: "starter", version: null }),
    TypeError,
  );
  assert.equal(storage.writeCount, 0);
});
