import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { createNoticeCacheReopen } from "../packages/core/src/notice-cache-reopen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { withdrawalReviewScreen } from "../packages/picker/src/withdrawal-review-screen.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = "2026-12-20T10:00:00.000Z";
const T1 = "2026-12-25T10:00:00.000Z";
const cachePath = resolve("cache", "belt-notices-handoff.json");

const notice = (overrides = {}) => ({
  belt: "starter",
  version: "1.0.0",
  state: "withdrawn",
  reason: "Synthetic withdrawal from the committed list.",
  at: "2026-12-24T08:00:00.000Z",
  ...overrides,
});

const noticeList = (notices = [], generated_at = T0) => ({
  format_version: 1,
  generated_at,
  notices,
});

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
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

function memoryFiles(initial) {
  const values = new Map([
    [cachePath, JSON.stringify({ format: 1, value: initial }) + "\n"],
  ]);
  const locks = new Map();
  let writeCount = 0;
  let failNextWrite = false;
  const queued = deferred();

  return {
    values,
    get writeCount() {
      return writeCount;
    },
    failNextWrite() {
      failNextWrite = true;
    },
    queued: queued.promise,
    api: {
      async read(path) {
        return values.get(path) ?? null;
      },
      async replace(path, text) {
        if (failNextWrite) {
          failNextWrite = false;
          throw new Error("controlled replacement failure");
        }
        writeCount += 1;
        values.set(path, text);
      },
      async withLock(path, action) {
        const previous = locks.get(path);
        let release;
        const current = new Promise((resolve) => {
          release = resolve;
        });
        locks.set(path, current);
        if (previous) queued.resolve();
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

function saved(list, checkedAt = T0) {
  return { list, checkedAt };
}

function makeCache(files, clock, supplier) {
  return createNoticeCacheReopen({
    path: cachePath,
    files: files.api,
    now: clock.now,
    maxAgeMs: DAY,
    supplier,
  });
}

test("failed first writer releases the lock for a different version's refresh", async () => {
  const original = saved(noticeList([], T0));
  const files = memoryFiles(original);
  const oldRaw = files.values.get(cachePath);
  const clock = makeClock(T1);
  const firstSupplierStarted = deferred();
  const allowFirstSupplier = deferred();
  const secondSupplierStarted = deferred();
  const allowSecondSupplier = deferred();
  const first = makeCache(files, clock, async () => {
    firstSupplierStarted.resolve();
    await allowFirstSupplier.promise;
    return noticeList([], T1);
  });
  let secondSupplierCalls = 0;
  const second = makeCache(files, clock, () => {
    secondSupplierCalls += 1;
    secondSupplierStarted.resolve();
    return allowSecondSupplier.promise;
  });

  files.failNextWrite();
  const failedWrite = first.check({ belt: "starter", version: "1.0.0" });
  await firstSupplierStarted.promise;
  const queuedCheck = second.check({ belt: "starter", version: "2.0.0" });
  await files.queued;
  allowFirstSupplier.resolve();

  await assert.rejects(failedWrite, /controlled replacement failure/);
  assert.equal(files.values.get(cachePath), oldRaw);
  await secondSupplierStarted.promise;
  assert.equal(files.values.get(cachePath), oldRaw);
  allowSecondSupplier.resolve(noticeList([notice()], T1));
  assert.equal(secondSupplierCalls, 1);
  const committedForSecondVersion = await queuedCheck;
  assert.equal(committedForSecondVersion.refreshed, true);
  assert.equal(committedForSecondVersion.saved.checkedAt, T1);
  assert.equal(committedForSecondVersion.noticeCheck.status, "clear");
  assert.equal(files.writeCount, 1);

  const offline = makeCache(files, clock, () => {
    throw new Error("offline reopen must use committed copy");
  });
  const matchingVersion = await offline.check({
    belt: "starter",
    version: "1.0.0",
  });
  const otherVersion = await offline.check({
    belt: "starter",
    version: "2.0.0",
  });
  assert.equal(matchingVersion.refreshed, false);
  assert.equal(matchingVersion.noticeCheck.status, "warn");
  assert.equal(matchingVersion.noticeCheck.notice.reason, notice().reason);
  assert.equal(matchingVersion.noticeCheck.lastChecked, T1);
  assert.equal(otherVersion.noticeCheck.status, "clear");
  assert.equal(otherVersion.noticeCheck.lastChecked, T1);

  const screen = withdrawalReviewScreen({
    belt: {
      requestId: "handoff-request",
      name: "Starter belt",
      description: "Synthetic belt details.",
      warning: { display: "10", level: "good", message: "" },
      items: [],
    },
    beltName: "Starter belt",
    version: "1.0.0",
    noticeCheck: matchingVersion.noticeCheck,
  });
  const html = renderNodes(screen.body);
  assert.match(html, /Reason: Synthetic withdrawal from the committed list\./);
  assert.match(html, new RegExp(`Last checked: ${T1.replace(/\./g, "\\.")}`));
});

test("queued reader reuses a successful first writer's fresh copy", async () => {
  const files = memoryFiles(saved(noticeList([], T0)));
  const clock = makeClock(T1);
  const firstSupplierStarted = deferred();
  const allowFirstSupplier = deferred();
  let firstCalls = 0;
  const first = makeCache(files, clock, async () => {
    firstCalls += 1;
    firstSupplierStarted.resolve();
    await allowFirstSupplier.promise;
    return noticeList([notice()], T1);
  });
  let queuedSupplierCalls = 0;
  const queued = makeCache(files, clock, () => {
    queuedSupplierCalls += 1;
    return noticeList([], T1);
  });

  const firstCheck = first.check({ belt: "starter", version: "1.0.0" });
  await firstSupplierStarted.promise;
  const queuedCheck = queued.check({ belt: "starter", version: "2.0.0" });
  await files.queued;
  allowFirstSupplier.resolve();

  const firstResult = await firstCheck;
  const queuedResult = await queuedCheck;
  assert.equal(firstCalls, 1);
  assert.equal(queuedSupplierCalls, 0);
  assert.equal(files.writeCount, 1);
  assert.equal(firstResult.noticeCheck.status, "warn");
  assert.equal(queuedResult.refreshed, false);
  assert.equal(queuedResult.source, "cache");
  assert.equal(queuedResult.noticeCheck.status, "clear");
  assert.equal(queuedResult.noticeCheck.lastChecked, T1);
});
