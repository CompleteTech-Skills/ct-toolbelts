import test from "node:test";
import assert from "node:assert/strict";
import {
  access,
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12, 0, 0);
const RETRY_AT = START + 60_000;
const LIMITED_SOURCE = "limited-source";
const OTHER_SOURCE = "other-source";
const POLICY = { saveToDisk: true, keepMs: 120_000, dailyLimit: 10 };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function errno(code, message = code) {
  return Object.assign(new Error(message), { code });
}

async function createTempCachePath(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-block-retry-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "cache.json");
}

async function readState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

async function assertLockAbsent(cachePath) {
  await assert.rejects(access(`${cachePath}.lock`), { code: "ENOENT" });
}

test("transient Windows lock errors (EPERM, EBUSY, EACCES) before recording a retry deadline preserve concurrent writes and block on reopen", async (t) => {
  const cachePath = await createTempCachePath(t);
  const lockPath = `${cachePath}.lock`;
  const queuedErrors = [errno("EPERM"), errno("EBUSY"), errno("EACCES")];
  const waits = [];
  const events = [];
  const retryWaiting = deferred();
  const otherFinished = deferred();
  let injectErrors = false;
  let openCallsDuringBlockRecord = 0;
  let pausedOnce = false;

  const limitedFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 3,
    delayMs: 11,
    delay: async (ms) => {
      waits.push(ms);
      if (!pausedOnce) {
        pausedOnce = true;
        events.push("block-write-waiting");
        retryWaiting.resolve();
        await otherFinished.promise;
        events.push("block-write-resumed");
      }
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      assert.equal(flags, "wx");
      if (injectErrors) {
        openCallsDuringBlockRecord += 1;
        const next = queuedErrors.shift();
        if (next) {
          events.push(`block-open-${next.code}`);
          throw next;
        }
        events.push("block-open-ok");
      }
      return open(path, flags, mode);
    },
  });

  const now = () => START;
  const limitedHandle = createSearchCache({ file: limitedFile, now });
  const otherHandle = createSearchCache({
    file: nodeCacheFile(cachePath),
    now,
  });

  const limitedPage1 = {
    text: "query",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const limitedPage2 = {
    text: "query",
    owner: "synthetic",
    limit: 5,
    page: 2,
  };
  const otherInput = {
    text: "unrelated",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };

  let limitedReaderCalls = 0;
  const limitedPromise = limitedHandle.search(
    LIMITED_SOURCE,
    limitedPage1,
    POLICY,
    async () => {
      limitedReaderCalls += 1;
      events.push("limited-request-finished");
      injectErrors = true;
      return {
        ok: false,
        kind: "rate-limited",
        message: "too many requests",
        retryAt: RETRY_AT,
      };
    },
  );

  // Wait until the limited handle has hit EPERM trying to save its block.
  await retryWaiting.promise;

  let otherReaderCalls = 0;
  const otherAnswer = await otherHandle.search(
    OTHER_SOURCE,
    otherInput,
    POLICY,
    async () => {
      otherReaderCalls += 1;
      return { ok: true, results: ["unrelated-result"] };
    },
  );
  events.push("other-search-finished");
  assert.equal(otherAnswer.ok, true);
  assert.deepEqual(otherAnswer.results, ["unrelated-result"]);
  assert.equal(otherReaderCalls, 1);
  otherFinished.resolve();

  const limitedAnswer = await limitedPromise;
  injectErrors = false;

  assert.equal(limitedAnswer.ok, false);
  assert.equal(limitedAnswer.kind, "rate-limited");
  assert.equal(limitedAnswer.retryAt, RETRY_AT);
  assert.equal(limitedReaderCalls, 1);
  assert.equal(openCallsDuringBlockRecord, 4);
  assert.deepEqual(waits, [11, 11, 11]);
  assert.deepEqual(events, [
    "limited-request-finished",
    "block-open-EPERM",
    "block-write-waiting",
    "other-search-finished",
    "block-write-resumed",
    "block-open-EBUSY",
    "block-open-EACCES",
    "block-open-ok",
  ]);
  await assertLockAbsent(cachePath);

  const saved = await readState(cachePath);
  assert.equal(saved.blocks[LIMITED_SOURCE], RETRY_AT);
  assert.equal(Object.keys(saved.results).length, 1);

  // Reopening must preserve both the unrelated result and the source block.
  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now,
  });

  let reopenedOtherCalls = 0;
  const reopenedOther = await reopened.search(
    OTHER_SOURCE,
    otherInput,
    POLICY,
    async () => {
      reopenedOtherCalls += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedOtherCalls, 0);
  assert.equal(reopenedOther.fromCache, true);
  assert.deepEqual(reopenedOther.results, ["unrelated-result"]);

  let blockedPage2Calls = 0;
  const blockedPage2 = await reopened.search(
    LIMITED_SOURCE,
    limitedPage2,
    POLICY,
    async () => {
      blockedPage2Calls += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(blockedPage2Calls, 0);
  assert.equal(blockedPage2.ok, false);
  assert.equal(blockedPage2.kind, "limit-reached");
  assert.equal(blockedPage2.retryAt, RETRY_AT);

  let blockedPage1Calls = 0;
  const blockedPage1 = await reopened.search(
    LIMITED_SOURCE,
    limitedPage1,
    POLICY,
    async () => {
      blockedPage1Calls += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(blockedPage1Calls, 0);
  assert.equal(blockedPage1.ok, false);
  assert.equal(blockedPage1.kind, "limit-reached");
  assert.equal(blockedPage1.retryAt, RETRY_AT);
  await assertLockAbsent(cachePath);
});

test("permanent Windows lock error control stops after retry bound while preserving unrelated writes", async (t) => {
  const cachePath = await createTempCachePath(t);
  const lockPath = `${cachePath}.lock`;
  const waits = [];
  const retryWaiting = deferred();
  const otherFinished = deferred();
  let injectPermanentError = false;
  let openCallsDuringBlockRecord = 0;
  let pausedOnce = false;

  const limitedFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 2,
    delayMs: 9,
    delay: async (ms) => {
      waits.push(ms);
      if (!pausedOnce) {
        pausedOnce = true;
        retryWaiting.resolve();
        await otherFinished.promise;
      }
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      if (injectPermanentError) {
        openCallsDuringBlockRecord += 1;
        throw errno("EPERM", "permanent denial");
      }
      return open(path, flags, mode);
    },
  });

  const now = () => START;
  const limitedHandle = createSearchCache({ file: limitedFile, now });
  const otherHandle = createSearchCache({
    file: nodeCacheFile(cachePath),
    now,
  });

  const limitedPage1 = {
    text: "query",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const limitedPage2 = {
    text: "query",
    owner: "synthetic",
    limit: 5,
    page: 2,
  };
  const otherInput = {
    text: "unrelated",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };

  let limitedReaderCalls = 0;
  const limitedPromise = limitedHandle.search(
    LIMITED_SOURCE,
    limitedPage1,
    POLICY,
    async () => {
      limitedReaderCalls += 1;
      injectPermanentError = true;
      return {
        ok: false,
        kind: "rate-limited",
        message: "too many requests",
        retryAt: RETRY_AT,
      };
    },
  );

  await retryWaiting.promise;

  const otherAnswer = await otherHandle.search(
    OTHER_SOURCE,
    otherInput,
    POLICY,
    async () => ({ ok: true, results: ["unrelated-result"] }),
  );
  assert.equal(otherAnswer.ok, true);
  otherFinished.resolve();

  const limitedAnswer = await limitedPromise;
  injectPermanentError = false;

  assert.equal(limitedAnswer.ok, false);
  assert.equal(limitedAnswer.kind, "rate-limited");
  assert.equal(limitedAnswer.retryAt, RETRY_AT);
  assert.equal(limitedReaderCalls, 1);
  assert.equal(openCallsDuringBlockRecord, 3);
  assert.deepEqual(waits, [9, 9]);
  await assertLockAbsent(cachePath);

  // Disk keeps the unrelated result, without the unsaved retry deadline.
  const saved = await readState(cachePath);
  assert.equal(saved.blocks[LIMITED_SOURCE], undefined);
  assert.equal(Object.keys(saved.results).length, 1);

  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now,
  });
  let reopenedOtherCalls = 0;
  const reopenedOther = await reopened.search(
    OTHER_SOURCE,
    otherInput,
    POLICY,
    async () => {
      reopenedOtherCalls += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedOtherCalls, 0);
  assert.equal(reopenedOther.fromCache, true);
  assert.deepEqual(reopenedOther.results, ["unrelated-result"]);

  // The original handle still honors its unsaved deadline in memory without new requests.
  let blockedPage2Calls = 0;
  const blockedPage2 = await limitedHandle.search(
    LIMITED_SOURCE,
    limitedPage2,
    POLICY,
    async () => {
      blockedPage2Calls += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(blockedPage2Calls, 0);
  assert.equal(blockedPage2.ok, false);
  assert.equal(blockedPage2.kind, "limit-reached");
  assert.equal(blockedPage2.retryAt, RETRY_AT);
  await assertLockAbsent(cachePath);
});

test("non-Windows EPERM and non-transient errors before recording a retry deadline fail without retrying", async (t) => {
  for (const [label, platform, code] of [
    ["linux EPERM", "linux", "EPERM"],
    ["win32 ENOENT", "win32", "ENOENT"],
  ]) {
    await t.test(label, async (t) => {
      const cachePath = await createTempCachePath(t);
      const lockPath = `${cachePath}.lock`;
      const waits = [];
      let injectError = false;
      let openCallsDuringBlockRecord = 0;

      const limitedFile = nodeCacheFile(cachePath, {
        platform,
        maxTransientAttempts: 4,
        delayMs: 13,
        delay: async (ms) => {
          waits.push(ms);
        },
        open: async (path, flags, mode) => {
          assert.equal(path, lockPath);
          if (injectError) {
            openCallsDuringBlockRecord += 1;
            throw errno(code, `${label} failure`);
          }
          return open(path, flags, mode);
        },
      });

      const now = () => START;
      const limitedHandle = createSearchCache({ file: limitedFile, now });
      const otherHandle = createSearchCache({
        file: nodeCacheFile(cachePath),
        now,
      });

      let limitedReaderCalls = 0;
      const limitedAnswer = await limitedHandle.search(
        LIMITED_SOURCE,
        { text: "query", owner: "synthetic", limit: 5, page: 1 },
        POLICY,
        async () => {
          limitedReaderCalls += 1;
          injectError = true;
          return {
            ok: false,
            kind: "rate-limited",
            message: "too many requests",
            retryAt: RETRY_AT,
          };
        },
      );
      injectError = false;

      assert.equal(limitedAnswer.ok, false);
      assert.equal(limitedAnswer.kind, "rate-limited");
      assert.equal(limitedAnswer.retryAt, RETRY_AT);
      assert.equal(limitedReaderCalls, 1);
      assert.equal(openCallsDuringBlockRecord, 1);
      assert.deepEqual(waits, []);
      await assertLockAbsent(cachePath);

      const otherAnswer = await otherHandle.search(
        OTHER_SOURCE,
        { text: "unrelated", owner: "synthetic", limit: 5, page: 1 },
        POLICY,
        async () => ({ ok: true, results: ["unrelated-result"] }),
      );
      assert.equal(otherAnswer.ok, true);
      assert.deepEqual(otherAnswer.results, ["unrelated-result"]);

      const saved = await readState(cachePath);
      assert.equal(saved.blocks[LIMITED_SOURCE], undefined);
      assert.equal(Object.keys(saved.results).length, 1);
    });
  }
});
