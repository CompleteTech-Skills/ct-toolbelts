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
const MIDNIGHT = Date.UTC(2026, 11, 31);
const RETRY_AT = MIDNIGHT + 10 * 60_000;

function controlledClock(start) {
  let current = start;
  return {
    now: () => current,
    advanceTo(next) {
      assert.ok(next > current, `clock must advance beyond ${current}`);
      current = next;
      return current;
    },
  };
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-freshness-versus-backoff-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("backoff skips expired entries while preserving fresh entries across midnight", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const oldFetchedAt = Date.UTC(2026, 11, 30, 23, 40);
  const laterFetchedAt = Date.UTC(2026, 11, 30, 23, 52);
  const controlFetchedAt = Date.UTC(2026, 11, 30, 23, 53);
  const oldKeepMs = 15 * 60_000;
  const laterKeepMs = 23 * 60_000;
  const controlKeepMs = 30 * 60_000;
  const retryStartedAt = Date.UTC(2026, 11, 30, 23, 56);
  const clock = controlledClock(oldFetchedAt);
  const open = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: clock.now });
  const calls = { sourceA: 0, sourceB: 0 };
  const input = (text) => ({ text });
  const policy = (keepMs) => ({ saveToDisk: true, keepMs, dailyLimit: 4 });
  const ask = (source, results) => async () => {
    calls[source]++;
    return { ok: true, results };
  };

  const initial = open();
  const oldAnswer = await initial.search(
    "source-a",
    input("older query"),
    policy(oldKeepMs),
    ask("sourceA", ["source-a-old"]),
  );
  assert.deepEqual(oldAnswer, {
    ok: true,
    results: ["source-a-old"],
    fetchedAt: oldFetchedAt,
  });

  clock.advanceTo(laterFetchedAt);
  const laterAnswer = await initial.search(
    "source-a",
    input("later query"),
    policy(laterKeepMs),
    ask("sourceA", ["source-a-later"]),
  );
  assert.deepEqual(laterAnswer, {
    ok: true,
    results: ["source-a-later"],
    fetchedAt: laterFetchedAt,
  });

  // The control uses the same query key as the older source-a answer.
  clock.advanceTo(controlFetchedAt);
  const controlAnswer = await initial.search(
    "source-b",
    input("older query"),
    policy(controlKeepMs),
    ask("sourceB", ["source-b-control"]),
  );
  assert.deepEqual(controlAnswer, {
    ok: true,
    results: ["source-b-control"],
    fetchedAt: controlFetchedAt,
  });

  clock.advanceTo(retryStartedAt);
  const retryReply = {
    ok: false,
    kind: "rate-limited",
    message: "synthetic source backoff",
    retryAt: RETRY_AT,
  };
  const blocked = await initial.search(
    "source-a",
    input("trigger retry"),
    policy(laterKeepMs),
    async () => {
      calls.sourceA++;
      return retryReply;
    },
  );
  assert.deepEqual(blocked, retryReply);
  assert.deepEqual(calls, { sourceA: 3, sourceB: 1 });

  // The old answer expires before midnight; the later answer expires after it.
  assert.equal(oldFetchedAt + oldKeepMs, Date.UTC(2026, 11, 30, 23, 55));
  assert.equal(laterFetchedAt + laterKeepMs, MIDNIGHT + 15 * 60_000);
  clock.advanceTo(MIDNIGHT);
  const afterMidnight = open();

  const expiredOld = await afterMidnight.search(
    "source-a",
    input("older query"),
    policy(oldKeepMs),
    ask("sourceA", ["unexpected-old-refresh"]),
  );
  assert.deepEqual(expiredOld, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt: RETRY_AT,
  });

  const freshLater = await afterMidnight.search(
    "source-a",
    input("later query"),
    policy(laterKeepMs),
    ask("sourceA", ["unexpected-later-refresh"]),
  );
  assert.deepEqual(freshLater, {
    ok: true,
    results: ["source-a-later"],
    fetchedAt: laterFetchedAt,
    fromCache: true,
  });

  const controlHit = await afterMidnight.search(
    "source-b",
    input("older query"),
    policy(controlKeepMs),
    ask("sourceB", ["unexpected-control-refresh"]),
  );
  assert.deepEqual(controlHit, {
    ok: true,
    results: ["source-b-control"],
    fetchedAt: controlFetchedAt,
    fromCache: true,
  });
  assert.deepEqual(calls, { sourceA: 3, sourceB: 1 });

  const duringRetry = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(duringRetry.counts, {
    [countKey("source-a", DAY_ONE)]: 3,
    [countKey("source-b", DAY_ONE)]: 1,
  });
  assert.deepEqual(duringRetry.blocks, { "source-a": RETRY_AT });
  assert.equal(Object.values(duringRetry.results).length, 2);
  assert.ok(
    Object.values(duringRetry.results).some(
      (entry) => entry.fetchedAt === laterFetchedAt,
    ),
  );

  // Reopen exactly when backoff ends. The old query can refresh on day two;
  // the later cached answer still hits with its original fetch timestamp.
  clock.advanceTo(RETRY_AT);
  const recovered = open();
  const refreshedOld = await recovered.search(
    "source-a",
    input("older query"),
    policy(oldKeepMs),
    ask("sourceA", ["source-a-old-refreshed"]),
  );
  assert.deepEqual(refreshedOld, {
    ok: true,
    results: ["source-a-old-refreshed"],
    fetchedAt: RETRY_AT,
  });
  const stillFreshLater = await recovered.search(
    "source-a",
    input("later query"),
    policy(laterKeepMs),
    ask("sourceA", ["unexpected-final-refresh"]),
  );
  assert.deepEqual(stillFreshLater, {
    ok: true,
    results: ["source-a-later"],
    fetchedAt: laterFetchedAt,
    fromCache: true,
  });
  assert.deepEqual(calls, { sourceA: 4, sourceB: 1 });

  const finalState = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(finalState.counts, {
    [countKey("source-a", DAY_ONE)]: 3,
    [countKey("source-b", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
  });
  assert.deepEqual(finalState.blocks, {});
  assert.ok(
    Object.values(finalState.results).some(
      (entry) => entry.fetchedAt === RETRY_AT,
    ),
  );
  assert.ok(
    Object.values(finalState.results).some(
      (entry) => entry.fetchedAt === laterFetchedAt,
    ),
  );
});
