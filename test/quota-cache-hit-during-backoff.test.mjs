import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const DAY_THREE_MIDNIGHT = Date.UTC(2027, 0, 1, 0, 0, 0);

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advanceTo(nextMs) {
      assert.equal(
        nextMs > current,
        true,
        `expected clock to advance strictly past ${current}, got ${nextMs}`,
      );
      current = nextMs;
      return current;
    },
  };
}

function countKey(source, utcDay) {
  return JSON.stringify([source, utcDay]);
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-cache-hit-during-backoff-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

test("warm cache hit survives a cross-midnight retry deadline before expiring into backoff", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const warmFetchedAt = Date.UTC(2026, 11, 30, 23, 55, 0);
  const clock = createClock(warmFetchedAt);
  const keepMs = 10 * 60_000;
  const retryAt = Date.UTC(2026, 11, 31, 0, 10, 0);
  const policy = { saveToDisk: true, keepMs, dailyLimit: 2 };
  const open = () =>
    createSearchCache({
      file: nodeCacheFile(cachePath),
      now: clock.now,
    });

  const calls = { sourceA: 0, sourceB: 0 };

  // Day 1: seed a warm page on source-a and trigger a retry deadline across midnight.
  const initial = open();
  const warmAnswer = await initial.search(
    "source-a",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["source-a-warm"] };
    },
  );
  assert.deepEqual(warmAnswer, {
    ok: true,
    results: ["source-a-warm"],
    fetchedAt: warmFetchedAt,
  });
  assert.equal(warmAnswer.fromCache, undefined);
  assert.deepEqual(calls, { sourceA: 1, sourceB: 0 });

  clock.advanceTo(Date.UTC(2026, 11, 30, 23, 56, 0));
  const retryReply = {
    ok: false,
    kind: "rate-limited",
    message: "synthetic backoff across midnight",
    retryAt,
  };
  const backoffAnswer = await initial.search(
    "source-a",
    { text: "different query" },
    policy,
    async () => {
      calls.sourceA++;
      return retryReply;
    },
  );
  assert.deepEqual(backoffAnswer, retryReply);
  assert.deepEqual(calls, { sourceA: 2, sourceB: 0 });

  const afterBackoff = await readState(cachePath);
  assert.deepEqual(afterBackoff.counts, {
    [countKey("source-a", DAY_ONE)]: 2,
  });
  assert.deepEqual(afterBackoff.blocks, {
    "source-a": retryAt,
  });

  // Before midnight on a reopened handle: warm page hits, misses report backoff reason.
  const beforeMidnightTime = DAY_TWO_MIDNIGHT - 1;
  clock.advanceTo(beforeMidnightTime);
  const beforeMidnight = open();

  const warmBeforeMidnight = await beforeMidnight.search(
    "source-a",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected-refresh"] };
    },
  );
  assert.deepEqual(warmBeforeMidnight, {
    ok: true,
    results: ["source-a-warm"],
    fetchedAt: warmFetchedAt,
    fromCache: true,
  });

  const missBeforeMidnight = await beforeMidnight.search(
    "source-a",
    { text: "uncached before midnight" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected-miss"] };
    },
  );
  assert.deepEqual(missBeforeMidnight, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });
  assert.deepEqual(calls, { sourceA: 2, sourceB: 0 });

  // Control: a second source with the same query is unaffected by source-a's backoff.
  const controlAnswer = await beforeMidnight.search(
    "source-b",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceB++;
      return { ok: true, results: ["source-b-control"] };
    },
  );
  assert.deepEqual(controlAnswer, {
    ok: true,
    results: ["source-b-control"],
    fetchedAt: beforeMidnightTime,
  });
  assert.equal(controlAnswer.fromCache, undefined);
  assert.deepEqual(calls, { sourceA: 2, sourceB: 1 });

  // After midnight on a reopened handle: warm page still hits while backoff holds.
  clock.advanceTo(DAY_TWO_MIDNIGHT);
  const afterMidnight = open();

  const warmAfterMidnight = await afterMidnight.search(
    "source-a",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected-after-midnight"] };
    },
  );
  assert.deepEqual(warmAfterMidnight, {
    ok: true,
    results: ["source-a-warm"],
    fetchedAt: warmFetchedAt,
    fromCache: true,
  });

  const missAfterMidnight = await afterMidnight.search(
    "source-a",
    { text: "uncached after midnight" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected-after-midnight-miss"] };
    },
  );
  assert.deepEqual(missAfterMidnight, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });
  assert.deepEqual(calls, { sourceA: 2, sourceB: 1 });

  // Let the warm page expire while the retry deadline still applies.
  clock.advanceTo(warmFetchedAt + keepMs);
  const afterExpiry = open();

  const expiredDuringBackoff = await afterExpiry.search(
    "source-a",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected-expired-refresh"] };
    },
  );
  assert.deepEqual(expiredDuringBackoff, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });

  // Control source's own copy of the same query is still fresh with its own provenance.
  const controlHit = await afterExpiry.search(
    "source-b",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceB++;
      return { ok: true, results: ["unexpected-source-b-refresh"] };
    },
  );
  assert.deepEqual(controlHit, {
    ok: true,
    results: ["source-b-control"],
    fetchedAt: beforeMidnightTime,
    fromCache: true,
  });
  assert.deepEqual(calls, { sourceA: 2, sourceB: 1 });

  // One millisecond before the retry deadline, source-a is still blocked.
  clock.advanceTo(retryAt - 1);
  const stillBlocked = await open().search(
    "source-a",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected-early-recovery"] };
    },
  );
  assert.deepEqual(stillBlocked, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });
  assert.deepEqual(calls, { sourceA: 2, sourceB: 1 });

  // At the exact retry deadline, source-a recovers and has a full day-two allowance.
  clock.advanceTo(retryAt);
  const recovered = open();

  const recoveredAnswer = await recovered.search(
    "source-a",
    { text: "shared query" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["source-a-recovered"] };
    },
  );
  assert.deepEqual(recoveredAnswer, {
    ok: true,
    results: ["source-a-recovered"],
    fetchedAt: retryAt,
  });
  assert.equal(recoveredAnswer.fromCache, undefined);
  assert.deepEqual(calls, { sourceA: 3, sourceB: 1 });

  const afterRecovery = await readState(cachePath);
  assert.deepEqual(afterRecovery.blocks, {});
  assert.deepEqual(afterRecovery.counts, {
    [countKey("source-a", DAY_ONE)]: 2,
    [countKey("source-b", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
  });

  // One daily slot remains on source-a for day two.
  const secondDayTwoTime = retryAt + 1_000;
  clock.advanceTo(secondDayTwoTime);
  const secondDayTwo = await recovered.search(
    "source-a",
    { text: "day-two follow-up" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["source-a-day-two-second"] };
    },
  );
  assert.deepEqual(secondDayTwo, {
    ok: true,
    results: ["source-a-day-two-second"],
    fetchedAt: secondDayTwoTime,
  });
  assert.equal(secondDayTwo.fromCache, undefined);
  assert.deepEqual(calls, { sourceA: 4, sourceB: 1 });

  // A third distinct query on day two is skipped for daily quota, not backoff.
  const quotaExhausted = await recovered.search(
    "source-a",
    { text: "day-two third" },
    policy,
    async () => {
      calls.sourceA++;
      return { ok: true, results: ["unexpected-over-quota"] };
    },
  );
  assert.deepEqual(quotaExhausted, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: DAY_THREE_MIDNIGHT,
  });
  assert.deepEqual(calls, { sourceA: 4, sourceB: 1 });

  const finalState = await readState(cachePath);
  assert.deepEqual(finalState.blocks, {});
  assert.deepEqual(finalState.counts, {
    [countKey("source-a", DAY_ONE)]: 2,
    [countKey("source-b", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 2,
  });
});
