import assert from "node:assert/strict";
import { mkdtemp, open, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const TRIAL_COUNT = 50;
const DAY_1_NOON = Date.UTC(2026, 0, 1, 12);
const DAY_2_START = Date.UTC(2026, 0, 2);
const DAY_3_START = Date.UTC(2026, 0, 3);
const SHARED_POLICY = { saveToDisk: false, keepMs: 60_000, dailyLimit: 2 };

function createErrno(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function syntheticAnswer(value) {
  return { ok: true, results: [{ id: `synthetic-${value}` }] };
}

function formatError(error) {
  if (error instanceof Error) {
    const code =
      "code" in error && error.code ? ` [${String(error.code)}]` : "";
    return `${error.name}${code}: ${error.message}`;
  }
  return String(error);
}

/**
 * Run consecutive trials without retrying any failed trial. Records the first
 * failing 1-based iteration and its error so callers can inspect or report it.
 */
async function runConsecutiveTrials(total, runTrial) {
  let completed = 0;
  for (let iteration = 1; iteration <= total; iteration += 1) {
    try {
      await runTrial(iteration);
      completed = iteration;
    } catch (error) {
      return {
        completed,
        failure: { iteration, error },
      };
    }
  }
  return { completed, failure: null };
}

/**
 * Wraps exclusive lock opens on a temporary path, injecting two simulated
 * Windows EPERM errors during contention before delegating to real `open`.
 */
function createSimulatedWin32Open(expectedLockPath, isContending) {
  let injectedEperms = 0;
  let realOpens = 0;
  return {
    get injectedEperms() {
      return injectedEperms;
    },
    get realOpens() {
      return realOpens;
    },
    async open(lockPath, flags, mode) {
      assert.equal(resolve(lockPath), expectedLockPath);
      assert.equal(flags, "wx");
      if (isContending() && injectedEperms < 2) {
        injectedEperms += 1;
        throw createErrno(
          "EPERM",
          `simulated Windows lock contention (${injectedEperms}/2)`,
        );
      }
      realOpens += 1;
      return open(lockPath, flags, mode);
    },
  };
}

async function runSharedBudgetTrial(iteration) {
  const trialRoot = await realpath(
    await mkdtemp(join(tmpdir(), `ct-cache-retry-streak-${iteration}-`)),
  );
  try {
    const sharedDir = join(trialRoot, "shared");
    const cachePath = join(sharedDir, "cache.json");
    const expectedLockPath = resolve(`${cachePath}.lock`);
    let now = DAY_1_NOON;
    let contending = false;

    const makeCache = (injectDuringContention) => {
      const openTracker = createSimulatedWin32Open(
        expectedLockPath,
        () => injectDuringContention && contending,
      );
      const cache = createSearchCache({
        file: nodeCacheFile(cachePath, {
          platform: "win32",
          open: openTracker.open,
        }),
        now: () => now,
      });
      return { cache, openTracker };
    };

    const a = makeCache(true);
    const b = makeCache(true);
    await a.cache.clear();
    await b.cache.clear();

    let day1Callbacks = 0;
    let day2Callbacks = 0;
    const search = (cache, text, day) =>
      cache.search("synthetic-source", { text }, SHARED_POLICY, async () => {
        if (day === 1) {
          day1Callbacks += 1;
          return syntheticAnswer(`day1-${day1Callbacks}`);
        }
        day2Callbacks += 1;
        return syntheticAnswer(`day2-${day2Callbacks}`);
      });

    // Day 1: sequential reservations share a daily limit of 2.
    for (const [index, entry] of [a, b, a, b].entries()) {
      const response = await search(entry.cache, String(index), 1);
      if (index < 2) {
        assert.equal(response.ok, true);
      } else {
        assert.equal(response.ok, false);
        assert.equal(response.kind, "limit-reached");
        assert.equal(response.retryAt, DAY_2_START);
      }
    }
    assert.equal(day1Callbacks, 2);
    assert.deepEqual(await readdir(sharedDir), ["cache.json"]);

    // Day 2: advance past UTC midnight and run simultaneous distinct queries
    // while injecting two simulated Windows EPERMs per contending cache.
    now = DAY_2_START;
    contending = true;
    let day2Responses;
    try {
      day2Responses = await Promise.all(
        [a, b, a, b, a, b].map((entry, index) =>
          search(entry.cache, String(index), 2),
        ),
      );
    } finally {
      contending = false;
    }

    const allowed = day2Responses.filter((response) => response.ok);
    const blocked = day2Responses.filter((response) => !response.ok);
    assert.equal(allowed.length, 2);
    assert.equal(blocked.length, 4);
    for (const response of blocked) {
      assert.equal(response.kind, "limit-reached");
      assert.equal(response.retryAt, DAY_3_START);
    }
    assert.equal(day2Callbacks, 2);
    assert.equal(a.openTracker.injectedEperms, 2);
    assert.equal(b.openTracker.injectedEperms, 2);
    assert.ok(a.openTracker.realOpens > 0);
    assert.ok(b.openTracker.realOpens > 0);
    assert.deepEqual(await readdir(sharedDir), ["cache.json"]);

    // Fresh reader reopened on the same path observes the exhausted daily limit
    // without triggering another source callback or stranding a lock.
    const fresh = makeCache(false);
    const reopened = await search(fresh.cache, "restart", 2);
    assert.equal(reopened.ok, false);
    assert.equal(reopened.kind, "limit-reached");
    assert.equal(reopened.retryAt, DAY_3_START);
    assert.equal(day1Callbacks, 2);
    assert.equal(day2Callbacks, 2);
    assert.equal(fresh.openTracker.injectedEperms, 0);
    assert.ok(fresh.openTracker.realOpens > 0);
    assert.deepEqual(await readdir(sharedDir), ["cache.json"]);
  } finally {
    await rm(trialRoot, { recursive: true, force: true });
  }
}

test("simulated Windows EPERM retry passes 50 consecutive shared daily budget trials", async () => {
  const outcome = await runConsecutiveTrials(TRIAL_COUNT, runSharedBudgetTrial);
  if (outcome.failure !== null) {
    throw new Error(
      `Trial ${outcome.failure.iteration} of ${TRIAL_COUNT} failed: ${formatError(outcome.failure.error)}`,
      { cause: outcome.failure.error },
    );
  }
  assert.equal(outcome.completed, TRIAL_COUNT);
});

test("records the failing iteration and error without retrying a failed trial", async () => {
  const injectedError = createErrno(
    "EPERM",
    "simulated persistent lock error on trial 3",
  );
  const visited = [];

  const outcome = await runConsecutiveTrials(10, async (iteration) => {
    visited.push(iteration);
    if (iteration === 3) throw injectedError;
  });

  assert.deepEqual(visited, [1, 2, 3]);
  assert.equal(outcome.completed, 2);
  assert.notEqual(outcome.failure, null);
  assert.equal(outcome.failure.iteration, 3);
  assert.equal(outcome.failure.error, injectedError);
});

test("lasting simulated win32 EPERM fails a reservation without calling the source or stranding a lock", async (t) => {
  const trialRoot = await realpath(
    await mkdtemp(join(tmpdir(), "ct-cache-retry-lasting-eperm-")),
  );
  t.after(() => rm(trialRoot, { recursive: true, force: true }));

  const sharedDir = join(trialRoot, "shared");
  const cachePath = join(sharedDir, "cache.json");
  const persistentError = createErrno(
    "EPERM",
    "simulated lasting Windows permission error",
  );
  let openAttempts = 0;
  let sourceCallbacks = 0;

  const failingCache = createSearchCache({
    file: nodeCacheFile(cachePath, {
      platform: "win32",
      open: async () => {
        openAttempts += 1;
        throw persistentError;
      },
    }),
    now: () => DAY_1_NOON,
  });

  await assert.rejects(
    failingCache.search(
      "synthetic-source",
      { text: "blocked" },
      SHARED_POLICY,
      async () => {
        sourceCallbacks += 1;
        return syntheticAnswer("unexpected");
      },
    ),
    (caught) => caught === persistentError,
  );
  assert.ok(openAttempts > 1);
  assert.equal(sourceCallbacks, 0);
  assert.deepEqual(await readdir(sharedDir), []);

  // A healthy reader on the same path can still reserve the untouched budget.
  const healthyCache = createSearchCache({
    file: nodeCacheFile(cachePath, { platform: "win32" }),
    now: () => DAY_1_NOON,
  });
  const allowed = await healthyCache.search(
    "synthetic-source",
    { text: "after-failure" },
    SHARED_POLICY,
    async () => {
      sourceCallbacks += 1;
      return syntheticAnswer("recovered");
    },
  );
  assert.equal(allowed.ok, true);
  assert.equal(sourceCallbacks, 1);
  assert.deepEqual(await readdir(sharedDir), ["cache.json"]);
});
