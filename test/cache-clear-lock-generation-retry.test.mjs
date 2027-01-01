import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  open,
  readFile,
  realpath,
  rm,
  access,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 11, 30, 12, 0, 0);
const SOURCE = "synthetic-source";
const POLICY = { saveToDisk: true, keepMs: 60_000, dailyLimit: 10 };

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
  const dir = await realpath(await mkdtemp(join(tmpdir(), "ct-cache-clear-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "cache.json");
}

async function readState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

async function assertLockAbsent(cachePath) {
  await assert.rejects(access(`${cachePath}.lock`), { code: "ENOENT" });
}

test("clear succeeds after transient Windows lock errors and blocks stale in-flight response from fresh reader", async (t) => {
  const cachePath = await createTempCachePath(t);
  const lockPath = `${cachePath}.lock`;
  const queuedErrors = [errno("EPERM"), errno("EBUSY"), errno("EACCES")];
  const waits = [];
  let injectErrors = false;
  let openCallsDuringClear = 0;

  const file = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 3,
    delayMs: 12,
    delay: async (ms) => {
      waits.push(ms);
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      assert.equal(flags, "wx");
      if (injectErrors) {
        openCallsDuringClear += 1;
        const next = queuedErrors.shift();
        if (next) throw next;
      }
      return open(path, flags, mode);
    },
  });

  const now = () => START;
  const writer = createSearchCache({ file, now });
  const input = { text: "alpha", owner: "synthetic", limit: 5, page: 1 };

  const started = deferred();
  const gate = deferred();
  const oldSearch = writer.search(SOURCE, input, POLICY, async () => {
    started.resolve();
    return gate.promise;
  });

  await started.promise;

  // Trigger clear while the earlier synthetic search is still outstanding.
  injectErrors = true;
  await writer.clear();
  injectErrors = false;

  assert.equal(openCallsDuringClear, 4);
  assert.deepEqual(waits, [12, 12, 12]);
  await assertLockAbsent(cachePath);

  const clearedState = await readState(cachePath);
  assert.equal(typeof clearedState.generation, "string");
  assert.ok(clearedState.generation.length > 0);
  assert.deepEqual(clearedState.results, {});

  // Release the old response after clear has committed the new generation.
  gate.resolve({ ok: true, results: ["stale-answer"] });
  const oldAnswer = await oldSearch;
  assert.equal(oldAnswer.ok, true);
  assert.deepEqual(oldAnswer.results, ["stale-answer"]);

  const stateAfterRelease = await readState(cachePath);
  assert.equal(stateAfterRelease.generation, clearedState.generation);
  assert.deepEqual(stateAfterRelease.results, {});

  // A fresh reader on the same cache file must not reuse the stale response.
  const freshReader = createSearchCache({
    file: nodeCacheFile(cachePath),
    now,
  });
  let freshAsks = 0;
  const freshAnswer = await freshReader.search(
    SOURCE,
    input,
    POLICY,
    async () => {
      freshAsks += 1;
      return { ok: true, results: ["fresh-answer"] };
    },
  );
  assert.equal(freshAsks, 1);
  assert.equal(freshAnswer.ok, true);
  assert.equal(freshAnswer.fromCache, undefined);
  assert.deepEqual(freshAnswer.results, ["fresh-answer"]);
  await assertLockAbsent(cachePath);

  // The original handle must also see the new value rather than its old in-flight answer.
  let writerFollowUpAsks = 0;
  const followUp = await writer.search(SOURCE, input, POLICY, async () => {
    writerFollowUpAsks += 1;
    return { ok: true, results: ["unexpected-ask"] };
  });
  assert.equal(writerFollowUpAsks, 0);
  assert.equal(followUp.fromCache, true);
  assert.deepEqual(followUp.results, ["fresh-answer"]);
});

test("transient lock exhaustion during clear commits no new generation and lets a subsequent writer proceed", async (t) => {
  const cachePath = await createTempCachePath(t);
  const lockPath = `${cachePath}.lock`;
  const finalError = errno("EACCES", "still locked");
  const sequence = [errno("EPERM"), errno("EBUSY"), finalError];
  const waits = [];
  let injectErrors = false;
  let openCallsDuringClear = 0;

  const file = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 2,
    delayMs: 7,
    delay: async (ms) => {
      waits.push(ms);
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      if (injectErrors) {
        openCallsDuringClear += 1;
        const next = sequence.shift();
        if (next) throw next;
      }
      return open(path, flags, mode);
    },
  });

  const now = () => START;
  const cache = createSearchCache({ file, now });
  const seededInput = { text: "seeded", owner: "synthetic", limit: 5, page: 1 };
  const inFlightInput = {
    text: "pending",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };

  // Seed a committed cached entry before attempting the failing clear.
  const seeded = await cache.search(SOURCE, seededInput, POLICY, async () => ({
    ok: true,
    results: ["seeded-answer"],
  }));
  assert.equal(seeded.ok, true);
  const beforeClear = await readState(cachePath);
  const beforeKeys = Object.keys(beforeClear.results);
  assert.equal(beforeKeys.length, 1);

  const started = deferred();
  const gate = deferred();
  const pendingSearch = cache.search(
    SOURCE,
    inFlightInput,
    POLICY,
    async () => {
      started.resolve();
      return gate.promise;
    },
  );
  await started.promise;
  const beforeClearWithReservation = await readState(cachePath);

  injectErrors = true;
  await assert.rejects(cache.clear(), (error) => error === finalError);
  injectErrors = false;

  assert.equal(openCallsDuringClear, 3);
  assert.deepEqual(waits, [7, 7]);
  await assertLockAbsent(cachePath);

  // No new generation should have been committed when lock acquisition exhausted.
  const afterFailedClear = await readState(cachePath);
  assert.equal(
    afterFailedClear.generation,
    beforeClearWithReservation.generation,
  );
  assert.deepEqual(
    afterFailedClear.results,
    beforeClearWithReservation.results,
  );
  assert.deepEqual(afterFailedClear.counts, beforeClearWithReservation.counts);

  // The earlier search can still finish and persist its result cleanly.
  gate.resolve({ ok: true, results: ["pending-answer"] });
  const pendingAnswer = await pendingSearch;
  assert.equal(pendingAnswer.ok, true);
  assert.deepEqual(pendingAnswer.results, ["pending-answer"]);

  // A subsequent writer on the same path can proceed and commit a new generation.
  const nextWriter = createSearchCache({
    file: nodeCacheFile(cachePath),
    now,
  });
  const afterPending = await readState(cachePath);
  assert.equal(Object.keys(afterPending.results).length, 2);

  await nextWriter.clear();
  const afterNextClear = await readState(cachePath);
  assert.equal(typeof afterNextClear.generation, "string");
  assert.notEqual(afterNextClear.generation, beforeClear.generation);
  assert.deepEqual(afterNextClear.results, {});
  await assertLockAbsent(cachePath);
});

test("unrelated open errors and non-Windows EPERM surface promptly without retrying", async (t) => {
  for (const [label, platform, code] of [
    ["win32 unrelated ENOENT", "win32", "ENOENT"],
    ["linux EPERM", "linux", "EPERM"],
    ["darwin EBUSY", "darwin", "EBUSY"],
  ]) {
    await t.test(label, async (t) => {
      const cachePath = await createTempCachePath(t);
      const lockPath = `${cachePath}.lock`;
      const expectedError = errno(code, `${label} failure`);
      const waits = [];
      let injectError = false;
      let callsDuringClear = 0;

      const file = nodeCacheFile(cachePath, {
        platform,
        maxTransientAttempts: 5,
        delayMs: 15,
        delay: async (ms) => {
          waits.push(ms);
        },
        open: async (path, flags, mode) => {
          assert.equal(path, lockPath);
          if (injectError) {
            callsDuringClear += 1;
            throw expectedError;
          }
          return open(path, flags, mode);
        },
      });

      const now = () => START;
      const cache = createSearchCache({ file, now });
      const input = { text: "keep-me", owner: "synthetic", limit: 5, page: 1 };

      await cache.search(SOURCE, input, POLICY, async () => ({
        ok: true,
        results: ["kept-answer"],
      }));
      const before = await readState(cachePath);

      injectError = true;
      await assert.rejects(cache.clear(), (error) => error === expectedError);
      injectError = false;

      assert.equal(callsDuringClear, 1);
      assert.deepEqual(waits, []);
      await assertLockAbsent(cachePath);

      const after = await readState(cachePath);
      assert.equal(after.generation, before.generation);
      assert.deepEqual(after.results, before.results);

      // A subsequent writer can still acquire the lock and update the cache.
      const nextWriter = createSearchCache({
        file: nodeCacheFile(cachePath),
        now,
      });
      await nextWriter.clear();
      const cleared = await readState(cachePath);
      assert.equal(typeof cleared.generation, "string");
      assert.deepEqual(cleared.results, {});
      await assertLockAbsent(cachePath);
    });
  }
});
