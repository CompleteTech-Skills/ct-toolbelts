import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
const SOURCE = "synthetic-source";
const DAY_KEY = JSON.stringify([
  SOURCE,
  new Date(START).toISOString().slice(0, 10),
]);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);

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

function expectedKey(source, input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit,
        input.page,
      ]),
    )
    .digest("hex");
}

async function createTempCachePath(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-cache-writer-retry-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "cache.json");
}

async function readState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

async function assertLockAbsent(cachePath) {
  await assert.rejects(access(`${cachePath}.lock`), { code: "ENOENT" });
}

test("peer clear and newer answer during Windows lock retry discard stale writer save while keeping daily counts and other query", async (t) => {
  const cachePath = await createTempCachePath(t);
  const lockPath = `${cachePath}.lock`;
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 };
  const primaryInput = {
    text: "alpha",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const otherInput = {
    text: "beta",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const thirdInput = {
    text: "gamma",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const primaryKey = expectedKey(SOURCE, primaryInput);
  const otherKey = expectedKey(SOURCE, otherInput);

  let nowMs = START;
  const now = () => nowMs;

  const retryEntered = deferred();
  const retryGate = deferred();
  const queuedErrors = [errno("EPERM"), errno("EBUSY"), errno("EACCES")];
  const waits = [];
  let injectErrors = false;
  let openAttemptsDuringPersist = 0;

  const writerFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 3,
    delayMs: 11,
    delay: async (ms) => {
      waits.push(ms);
      if (waits.length === 1) {
        retryEntered.resolve();
        await retryGate.promise;
      }
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      assert.equal(flags, "wx");
      if (injectErrors) {
        openAttemptsDuringPersist += 1;
        const next = queuedErrors.shift();
        if (next) throw next;
      }
      return open(path, flags, mode);
    },
  });

  const writer = createSearchCache({ file: writerFile, now });
  const peer = createSearchCache({ file: nodeCacheFile(cachePath), now });

  const writerStarted = deferred();
  const writerGate = deferred();
  const firstSearch = writer.search(SOURCE, primaryInput, policy, async () => {
    writerStarted.resolve();
    return writerGate.promise;
  });

  await writerStarted.promise;

  const afterReserve = await readState(cachePath);
  assert.equal(afterReserve.generation, undefined);
  assert.equal(afterReserve.counts[DAY_KEY], 1);
  assert.deepEqual(afterReserve.results, {});

  // Inject transient Windows open errors only when writer returns to persist.
  injectErrors = true;
  nowMs = START + 1_000;
  const firstFetchedAt = nowMs;
  writerGate.resolve({ ok: true, results: ["first-answer"] });

  await retryEntered.promise;
  assert.equal(openAttemptsDuringPersist, 1);
  assert.deepEqual(waits, [11]);

  // While writer waits in the retry delay, peer clears and writes newer answers.
  await peer.clear();
  const afterClear = await readState(cachePath);
  assert.equal(typeof afterClear.generation, "string");
  assert.ok(afterClear.generation.length > 0);
  assert.equal(afterClear.counts[DAY_KEY], 1);
  assert.deepEqual(afterClear.results, {});

  nowMs = START + 3_000;
  const newerFetchedAt = nowMs;
  let peerPrimaryAsks = 0;
  const peerPrimary = await peer.search(
    SOURCE,
    primaryInput,
    policy,
    async () => {
      peerPrimaryAsks += 1;
      return { ok: true, results: ["newer-answer"] };
    },
  );
  assert.equal(peerPrimaryAsks, 1);
  assert.equal(peerPrimary.ok, true);
  assert.deepEqual(peerPrimary.results, ["newer-answer"]);
  assert.equal(peerPrimary.fetchedAt, newerFetchedAt);

  nowMs = START + 4_000;
  const otherFetchedAt = nowMs;
  let peerOtherAsks = 0;
  const peerOther = await peer.search(SOURCE, otherInput, policy, async () => {
    peerOtherAsks += 1;
    return { ok: true, results: ["other-answer"] };
  });
  assert.equal(peerOtherAsks, 1);
  assert.equal(peerOther.ok, true);
  assert.deepEqual(peerOther.results, ["other-answer"]);
  assert.equal(peerOther.fetchedAt, otherFetchedAt);

  // Release the retry delay so writer exhausts the remaining errors and acquires the lock.
  retryGate.resolve();
  const firstAnswer = await firstSearch;
  injectErrors = false;

  assert.equal(openAttemptsDuringPersist, 4);
  assert.deepEqual(waits, [11, 11, 11]);
  await assertLockAbsent(cachePath);

  assert.equal(firstAnswer.ok, true);
  assert.equal(firstAnswer.fromCache, undefined);
  assert.equal(firstAnswer.fetchedAt, firstFetchedAt);
  assert.deepEqual(firstAnswer.results, ["first-answer"]);

  const finalState = await readState(cachePath);
  assert.equal(finalState.generation, afterClear.generation);
  assert.equal(finalState.counts[DAY_KEY], 3);
  assert.deepEqual(
    Object.keys(finalState.results).sort(),
    [otherKey, primaryKey].sort(),
  );
  assert.deepEqual(finalState.results[primaryKey].answer.results, [
    "newer-answer",
  ]);
  assert.equal(finalState.results[primaryKey].fetchedAt, newerFetchedAt);
  assert.deepEqual(finalState.results[otherKey].answer.results, [
    "other-answer",
  ]);
  assert.equal(finalState.results[otherKey].fetchedAt, otherFetchedAt);

  // A reopened cache sees only the newer generation and enforces the daily limit.
  const reopened = createSearchCache({ file: nodeCacheFile(cachePath), now });
  let reopenedAsks = 0;

  const reopenedPrimary = await reopened.search(
    SOURCE,
    primaryInput,
    policy,
    async () => {
      reopenedAsks += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedPrimary.fromCache, true);
  assert.equal(reopenedPrimary.fetchedAt, newerFetchedAt);
  assert.deepEqual(reopenedPrimary.results, ["newer-answer"]);

  const reopenedOther = await reopened.search(
    SOURCE,
    otherInput,
    policy,
    async () => {
      reopenedAsks += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedOther.fromCache, true);
  assert.equal(reopenedOther.fetchedAt, otherFetchedAt);
  assert.deepEqual(reopenedOther.results, ["other-answer"]);

  const limited = await reopened.search(
    SOURCE,
    thirdInput,
    policy,
    async () => {
      reopenedAsks += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedAsks, 0);
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: NEXT_UTC_MIDNIGHT,
  });

  // The original writer handle also reads the newer generation on follow-up searches.
  let writerFollowUpAsks = 0;
  const writerFollowUp = await writer.search(
    SOURCE,
    primaryInput,
    policy,
    async () => {
      writerFollowUpAsks += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(writerFollowUpAsks, 0);
  assert.equal(writerFollowUp.fromCache, true);
  assert.deepEqual(writerFollowUp.results, ["newer-answer"]);
  await assertLockAbsent(cachePath);
});

test("control without peer clear persists writer answer after Windows lock retry and preserves peer query and daily counts", async (t) => {
  const cachePath = await createTempCachePath(t);
  const lockPath = `${cachePath}.lock`;
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
  const primaryInput = {
    text: "alpha",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const otherInput = {
    text: "beta",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const thirdInput = {
    text: "gamma",
    owner: "synthetic",
    limit: 5,
    page: 1,
  };
  const primaryKey = expectedKey(SOURCE, primaryInput);
  const otherKey = expectedKey(SOURCE, otherInput);

  let nowMs = START;
  const now = () => nowMs;

  const retryEntered = deferred();
  const retryGate = deferred();
  const queuedErrors = [errno("EPERM"), errno("EBUSY"), errno("EACCES")];
  const waits = [];
  let injectErrors = false;
  let openAttemptsDuringPersist = 0;

  const writerFile = nodeCacheFile(cachePath, {
    platform: "win32",
    maxTransientAttempts: 3,
    delayMs: 11,
    delay: async (ms) => {
      waits.push(ms);
      if (waits.length === 1) {
        retryEntered.resolve();
        await retryGate.promise;
      }
    },
    open: async (path, flags, mode) => {
      assert.equal(path, lockPath);
      assert.equal(flags, "wx");
      if (injectErrors) {
        openAttemptsDuringPersist += 1;
        const next = queuedErrors.shift();
        if (next) throw next;
      }
      return open(path, flags, mode);
    },
  });

  const writer = createSearchCache({ file: writerFile, now });
  const peer = createSearchCache({ file: nodeCacheFile(cachePath), now });

  const writerStarted = deferred();
  const writerGate = deferred();
  const firstSearch = writer.search(SOURCE, primaryInput, policy, async () => {
    writerStarted.resolve();
    return writerGate.promise;
  });

  await writerStarted.promise;

  injectErrors = true;
  nowMs = START + 1_000;
  const firstFetchedAt = nowMs;
  writerGate.resolve({ ok: true, results: ["first-answer"] });

  await retryEntered.promise;
  assert.equal(openAttemptsDuringPersist, 1);

  // Without clearing, peer saves a different query while writer retries.
  nowMs = START + 2_000;
  const otherFetchedAt = nowMs;
  const peerOther = await peer.search(SOURCE, otherInput, policy, async () => ({
    ok: true,
    results: ["other-answer"],
  }));
  assert.equal(peerOther.ok, true);
  assert.deepEqual(peerOther.results, ["other-answer"]);

  retryGate.resolve();
  const firstAnswer = await firstSearch;
  injectErrors = false;

  assert.equal(openAttemptsDuringPersist, 4);
  assert.deepEqual(waits, [11, 11, 11]);
  await assertLockAbsent(cachePath);

  assert.equal(firstAnswer.ok, true);
  assert.equal(firstAnswer.fromCache, undefined);
  assert.equal(firstAnswer.fetchedAt, firstFetchedAt);
  assert.deepEqual(firstAnswer.results, ["first-answer"]);

  const finalState = await readState(cachePath);
  assert.equal(finalState.generation, undefined);
  assert.equal(finalState.counts[DAY_KEY], 2);
  assert.deepEqual(
    Object.keys(finalState.results).sort(),
    [otherKey, primaryKey].sort(),
  );
  assert.deepEqual(finalState.results[primaryKey].answer.results, [
    "first-answer",
  ]);
  assert.deepEqual(finalState.results[otherKey].answer.results, [
    "other-answer",
  ]);

  const reopened = createSearchCache({ file: nodeCacheFile(cachePath), now });
  let reopenedAsks = 0;

  const reopenedPrimary = await reopened.search(
    SOURCE,
    primaryInput,
    policy,
    async () => {
      reopenedAsks += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedPrimary.fromCache, true);
  assert.equal(reopenedPrimary.fetchedAt, firstFetchedAt);
  assert.deepEqual(reopenedPrimary.results, ["first-answer"]);

  const reopenedOther = await reopened.search(
    SOURCE,
    otherInput,
    policy,
    async () => {
      reopenedAsks += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedOther.fromCache, true);
  assert.equal(reopenedOther.fetchedAt, otherFetchedAt);
  assert.deepEqual(reopenedOther.results, ["other-answer"]);

  const limited = await reopened.search(
    SOURCE,
    thirdInput,
    policy,
    async () => {
      reopenedAsks += 1;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(reopenedAsks, 0);
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: NEXT_UTC_MIDNIGHT,
  });
  await assertLockAbsent(cachePath);
});
