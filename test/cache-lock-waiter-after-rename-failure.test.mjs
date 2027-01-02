import assert from "node:assert/strict";
import {
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const NOW = Date.UTC(2027, 0, 1, 12, 0, 0);
const SOURCE = "source-a";
const DAY_KEY = JSON.stringify([SOURCE, "2027-01-01"]);
const POLICY = { saveToDisk: true, keepMs: 60_000 };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function errno(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function setupCache(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-cache-lock-waiter-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cachePath = join(dir, "cache.json");
  const lockPath = `${cachePath}.lock`;

  const seed = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => NOW,
  });
  const seeded = await seed.search(
    SOURCE,
    { text: "seed" },
    POLICY,
    async () => ({
      ok: true,
      results: ["seed-result"],
    }),
  );
  assert.equal(seeded.ok, true);
  assert.deepEqual(seeded.results, ["seed-result"]);

  const initialText = await readFile(cachePath, "utf8");
  const initialState = JSON.parse(initialText);
  assert.equal(initialState.counts[DAY_KEY], 1);

  return { dir, cachePath, lockPath, initialText };
}

test("waiter recovers after writer exhausts Windows rename retries", async (t) => {
  const { dir, cachePath, lockPath, initialText } = await setupCache(t);

  const renameStarted = deferred();
  const waiterContended = deferred();
  const writerSettled = deferred();

  const finalError = errno("EBUSY", "rename locked on final retry");
  const renameErrors = [
    errno("EPERM", "transient rename 1"),
    errno("EACCES", "transient rename 2"),
    finalError,
  ];
  const writerWaits = [];
  const waiterWaits = [];
  const renameTargets = [];
  let renameAttempts = 0;
  let waiterSawEexist = 0;
  let waiterReadText;
  let writerAskCount = 0;
  let waiterAskCount = 0;

  const writerFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 2,
    delayMs: 7,
    open,
    delay: async (ms) => {
      writerWaits.push(ms);
      await waiterContended.promise;
    },
    rename: async (from, to) => {
      renameTargets.push({ from, to });
      const error = renameErrors[renameAttempts];
      renameAttempts += 1;
      if (renameAttempts === 1) renameStarted.resolve();
      throw error;
    },
  });

  const rawWaiterFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxAttempts: 5,
    maxTransientAttempts: 2,
    delayMs: 5,
    rename,
    delay: async (ms) => {
      waiterWaits.push(ms);
      await writerSettled.promise;
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      try {
        return await open(path, flags, mode);
      } catch (error) {
        if (error?.code === "EEXIST") {
          waiterSawEexist += 1;
          waiterContended.resolve();
        }
        throw error;
      }
    },
  });

  const waiterFile = {
    withLock: rawWaiterFile.withLock,
    replace: rawWaiterFile.replace,
    async read() {
      const text = await rawWaiterFile.read();
      if (waiterReadText === undefined) waiterReadText = text;
      return text;
    },
  };

  const writer = createSearchCache({ file: writerFile, now: () => NOW });
  const waiter = createSearchCache({ file: waiterFile, now: () => NOW });

  const writerPromise = writer
    .search(SOURCE, { text: "writer-query" }, POLICY, async () => {
      writerAskCount += 1;
      return { ok: true, results: ["from-writer"] };
    })
    .finally(() => writerSettled.resolve());

  await renameStarted.promise;

  const waiterPromise = waiter.search(
    SOURCE,
    { text: "waiter-query" },
    POLICY,
    async () => {
      waiterAskCount += 1;
      return { ok: true, results: ["from-waiter"] };
    },
  );

  await assert.rejects(writerPromise, (error) => error === finalError);
  const waiterAnswer = await waiterPromise;

  assert.equal(renameAttempts, 3);
  assert.deepEqual(writerWaits, [7, 7]);
  assert.equal(waiterSawEexist, 1);
  assert.deepEqual(waiterWaits, [5]);
  for (const target of renameTargets) {
    assert.equal(target.to, cachePath);
    assert.equal(target.from, renameTargets[0].from);
    assert.ok(target.from.startsWith(`${cachePath}.`));
    assert.ok(target.from.endsWith(".tmp"));
  }

  assert.equal(writerAskCount, 0);
  assert.equal(waiterAskCount, 1);
  assert.equal(waiterReadText, initialText);
  assert.equal(waiterAnswer.ok, true);
  assert.deepEqual(waiterAnswer.results, ["from-waiter"]);

  assert.deepEqual(await readdir(dir), ["cache.json"]);

  const persisted = JSON.parse(await readFile(cachePath, "utf8"));
  assert.equal(persisted.counts[DAY_KEY], 2);

  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => NOW,
  });
  let reopenedAskCount = 0;
  const cachedWaiter = await reopened.search(
    SOURCE,
    { text: "waiter-query" },
    { ...POLICY, dailyLimit: 2 },
    async () => {
      reopenedAskCount += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(cachedWaiter.ok, true);
  assert.equal(cachedWaiter.fromCache, true);
  assert.deepEqual(cachedWaiter.results, ["from-waiter"]);

  const limited = await reopened.search(
    SOURCE,
    { text: "third-query" },
    { ...POLICY, dailyLimit: 2 },
    async () => {
      reopenedAskCount += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(limited.ok, false);
  assert.equal(limited.kind, "limit-reached");
  assert.equal(reopenedAskCount, 0);
});

test("writer succeeds on final Windows rename retry before waiter reserves", async (t) => {
  const { dir, cachePath, lockPath, initialText } = await setupCache(t);

  const renameStarted = deferred();
  const waiterContended = deferred();
  const writerSettled = deferred();

  const writerWaits = [];
  const waiterWaits = [];
  let renameAttempts = 0;
  let waiterSawEexist = 0;
  let waiterReadText;
  let writerAskCount = 0;
  let waiterAskCount = 0;

  const writerFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 2,
    delayMs: 7,
    open,
    delay: async (ms) => {
      writerWaits.push(ms);
      await waiterContended.promise;
    },
    rename: async (from, to) => {
      renameAttempts += 1;
      if (renameAttempts === 1) {
        renameStarted.resolve();
        throw errno("EPERM", "transient rename 1");
      }
      if (renameAttempts === 2) {
        throw errno("EBUSY", "transient rename 2");
      }
      await rename(from, to);
    },
  });

  const rawWaiterFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxAttempts: 5,
    maxTransientAttempts: 2,
    delayMs: 5,
    rename,
    delay: async (ms) => {
      waiterWaits.push(ms);
      await writerSettled.promise;
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      try {
        return await open(path, flags, mode);
      } catch (error) {
        if (error?.code === "EEXIST") {
          waiterSawEexist += 1;
          waiterContended.resolve();
        }
        throw error;
      }
    },
  });

  const waiterFile = {
    withLock: rawWaiterFile.withLock,
    replace: rawWaiterFile.replace,
    async read() {
      const text = await rawWaiterFile.read();
      if (waiterReadText === undefined) waiterReadText = text;
      return text;
    },
  };

  const writer = createSearchCache({ file: writerFile, now: () => NOW });
  const waiter = createSearchCache({ file: waiterFile, now: () => NOW });

  const writerPromise = writer
    .search(SOURCE, { text: "writer-query" }, POLICY, async () => {
      assert.equal(renameAttempts, 3);
      assert.deepEqual(writerWaits, [7, 7]);
      writerAskCount += 1;
      return { ok: true, results: ["from-writer"] };
    })
    .finally(() => writerSettled.resolve());

  await renameStarted.promise;

  const waiterPromise = waiter.search(
    SOURCE,
    { text: "waiter-query" },
    POLICY,
    async () => {
      waiterAskCount += 1;
      return { ok: true, results: ["from-waiter"] };
    },
  );

  const [writerAnswer, waiterAnswer] = await Promise.all([
    writerPromise,
    waiterPromise,
  ]);

  assert.equal(renameAttempts, 4);
  assert.deepEqual(writerWaits, [7, 7]);
  assert.equal(waiterSawEexist, 1);
  assert.deepEqual(waiterWaits, [5]);

  assert.equal(writerAskCount, 1);
  assert.equal(waiterAskCount, 1);
  assert.notEqual(waiterReadText, initialText);
  assert.equal(JSON.parse(waiterReadText).counts[DAY_KEY], 2);

  assert.equal(writerAnswer.ok, true);
  assert.deepEqual(writerAnswer.results, ["from-writer"]);
  assert.equal(waiterAnswer.ok, true);
  assert.deepEqual(waiterAnswer.results, ["from-waiter"]);

  assert.deepEqual(await readdir(dir), ["cache.json"]);

  const persisted = JSON.parse(await readFile(cachePath, "utf8"));
  assert.equal(persisted.counts[DAY_KEY], 3);

  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => NOW,
  });
  let reopenedAskCount = 0;
  const cachedWriter = await reopened.search(
    SOURCE,
    { text: "writer-query" },
    { ...POLICY, dailyLimit: 3 },
    async () => {
      reopenedAskCount += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  const cachedWaiter = await reopened.search(
    SOURCE,
    { text: "waiter-query" },
    { ...POLICY, dailyLimit: 3 },
    async () => {
      reopenedAskCount += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(cachedWriter.fromCache, true);
  assert.equal(cachedWaiter.fromCache, true);

  const limited = await reopened.search(
    SOURCE,
    { text: "fourth-query" },
    { ...POLICY, dailyLimit: 3 },
    async () => {
      reopenedAskCount += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(limited.ok, false);
  assert.equal(limited.kind, "limit-reached");
  assert.equal(reopenedAskCount, 0);
});

test("non-Windows rename error fails immediately and waiter reserves previous state", async (t) => {
  const { dir, cachePath, lockPath, initialText } = await setupCache(t);

  const renameStarted = deferred();
  const waiterContended = deferred();
  const writerSettled = deferred();

  const finalError = errno("EPERM", "operation not permitted on linux");
  const writerWaits = [];
  const waiterWaits = [];
  let renameAttempts = 0;
  let waiterSawEexist = 0;
  let waiterReadText;
  let writerAskCount = 0;
  let waiterAskCount = 0;

  const writerFile = nodeCacheFile(cachePath, {
    platform: "linux",
    maxTransientAttempts: 2,
    delayMs: 7,
    open,
    delay: async (ms) => {
      writerWaits.push(ms);
    },
    rename: async () => {
      renameAttempts += 1;
      renameStarted.resolve();
      await waiterContended.promise;
      throw finalError;
    },
  });

  const rawWaiterFile = nodeCacheFile(cachePath, {
    platform: "linux",
    maxAttempts: 5,
    maxTransientAttempts: 2,
    delayMs: 5,
    rename,
    delay: async (ms) => {
      waiterWaits.push(ms);
      await writerSettled.promise;
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      try {
        return await open(path, flags, mode);
      } catch (error) {
        if (error?.code === "EEXIST") {
          waiterSawEexist += 1;
          waiterContended.resolve();
        }
        throw error;
      }
    },
  });

  const waiterFile = {
    withLock: rawWaiterFile.withLock,
    replace: rawWaiterFile.replace,
    async read() {
      const text = await rawWaiterFile.read();
      if (waiterReadText === undefined) waiterReadText = text;
      return text;
    },
  };

  const writer = createSearchCache({ file: writerFile, now: () => NOW });
  const waiter = createSearchCache({ file: waiterFile, now: () => NOW });

  const writerPromise = writer
    .search(SOURCE, { text: "writer-query" }, POLICY, async () => {
      writerAskCount += 1;
      return { ok: true, results: ["from-writer"] };
    })
    .finally(() => writerSettled.resolve());

  await renameStarted.promise;

  const waiterPromise = waiter.search(
    SOURCE,
    { text: "waiter-query" },
    POLICY,
    async () => {
      waiterAskCount += 1;
      return { ok: true, results: ["from-waiter"] };
    },
  );

  await assert.rejects(writerPromise, (error) => error === finalError);
  const waiterAnswer = await waiterPromise;

  assert.equal(renameAttempts, 1);
  assert.deepEqual(writerWaits, []);
  assert.equal(waiterSawEexist, 1);
  assert.deepEqual(waiterWaits, [5]);

  assert.equal(writerAskCount, 0);
  assert.equal(waiterAskCount, 1);
  assert.equal(waiterReadText, initialText);
  assert.equal(waiterAnswer.ok, true);
  assert.deepEqual(waiterAnswer.results, ["from-waiter"]);

  assert.deepEqual(await readdir(dir), ["cache.json"]);

  const persisted = JSON.parse(await readFile(cachePath, "utf8"));
  assert.equal(persisted.counts[DAY_KEY], 2);

  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: () => NOW,
  });
  let reopenedAskCount = 0;
  const cachedWaiter = await reopened.search(
    SOURCE,
    { text: "waiter-query" },
    { ...POLICY, dailyLimit: 2 },
    async () => {
      reopenedAskCount += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(cachedWaiter.fromCache, true);
  assert.deepEqual(cachedWaiter.results, ["from-waiter"]);

  const limited = await reopened.search(
    SOURCE,
    { text: "third-query" },
    { ...POLICY, dailyLimit: 2 },
    async () => {
      reopenedAskCount += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(limited.ok, false);
  assert.equal(limited.kind, "limit-reached");
  assert.equal(reopenedAskCount, 0);
});
