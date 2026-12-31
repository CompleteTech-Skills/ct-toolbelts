import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const DAY = "2026-12-30";
const START = Date.UTC(2026, 11, 30, 12, 0, 0);
const SHORTER_RETRY_AT = START + 60_000;
const LONGER_RETRY_AT = START + 300_000;
const POLICY = { saveToDisk: true, keepMs: 600_000, dailyLimit: 5 };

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

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-concurrent-retry-order-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function countKey(source, utcDay) {
  return JSON.stringify([source, utcDay]);
}

async function readState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

function assertLimitReached(answer, source, retryAt) {
  assert.deepEqual(answer, {
    ok: false,
    kind: "limit-reached",
    message: `Search source ${source} asked to wait`,
    retryAt,
  });
}

async function runConcurrentRetryOrderCase(
  t,
  { separateHandles, firstRetryAt, secondRetryAt },
) {
  const cachePath = join(await sandbox(t), "cache.json");
  const clock = createClock(START);
  const open = () =>
    createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => clock.now(),
    });

  const handleOne = open();
  const handleTwo = separateHandles ? open() : handleOne;
  const handleThree = separateHandles ? open() : handleOne;

  const firstStarted = deferred();
  const secondStarted = deferred();
  const thirdStarted = deferred();
  const firstReply = deferred();
  const secondReply = deferred();
  const thirdReply = deferred();

  let sourceAAsks = 0;
  let sourceBAsks = 0;

  // Start three independent searches of the same source before any settles.
  const firstPromise = handleOne.search(
    "source-a",
    { text: "query-first" },
    POLICY,
    async () => {
      sourceAAsks++;
      firstStarted.resolve();
      return firstReply.promise;
    },
  );
  const secondPromise = handleTwo.search(
    "source-a",
    { text: "query-second" },
    POLICY,
    async () => {
      sourceAAsks++;
      secondStarted.resolve();
      return secondReply.promise;
    },
  );
  const thirdPromise = handleThree.search(
    "source-a",
    { text: "query-third" },
    POLICY,
    async () => {
      sourceAAsks++;
      thirdStarted.resolve();
      return thirdReply.promise;
    },
  );

  await Promise.all([
    firstStarted.promise,
    secondStarted.promise,
    thirdStarted.promise,
  ]);
  assert.equal(sourceAAsks, 3);
  assert.deepEqual((await readState(cachePath)).counts, {
    [countKey("source-a", DAY)]: 3,
  });

  // Settle the first failing query and verify its retry deadline is persisted.
  clock.advanceTo(START + 1_000);
  const firstError = {
    ok: false,
    kind: "rate-limited",
    message: "synthetic first retry limit",
    retryAt: firstRetryAt,
  };
  firstReply.resolve(firstError);
  assert.deepEqual(await firstPromise, firstError);
  assert.deepEqual((await readState(cachePath)).blocks, {
    "source-a": firstRetryAt,
  });

  // Settle the second failing query; the longer retry deadline must survive.
  clock.advanceTo(START + 2_000);
  const secondError = {
    ok: false,
    kind: "rate-limited",
    message: "synthetic second retry limit",
    retryAt: secondRetryAt,
  };
  secondReply.resolve(secondError);
  assert.deepEqual(await secondPromise, secondError);
  assert.deepEqual((await readState(cachePath)).blocks, {
    "source-a": LONGER_RETRY_AT,
  });

  // Settle the third query late with a successful response alongside the failures.
  const lateSuccessAt = clock.advanceTo(START + 3_000);
  thirdReply.resolve({ ok: true, results: ["late-third-result"] });
  const thirdAnswer = await thirdPromise;
  assert.equal(thirdAnswer.ok, true);
  assert.equal(thirdAnswer.fromCache, undefined);
  assert.equal(thirdAnswer.fetchedAt, lateSuccessAt);
  assert.deepEqual(thirdAnswer.results, ["late-third-result"]);

  const afterSettlementState = await readState(cachePath);
  assert.deepEqual(afterSettlementState.blocks, {
    "source-a": LONGER_RETRY_AT,
  });
  assert.deepEqual(afterSettlementState.counts, {
    [countKey("source-a", DAY)]: 3,
  });

  // Reopen right after settlement: blocked with the longer wait, no allowance spent.
  clock.advanceTo(START + 4_000);
  const reopened = open();
  const blockedEarly = await reopened.search(
    "source-a",
    { text: "blocked-before-shorter" },
    POLICY,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assertLimitReached(blockedEarly, "source-a", LONGER_RETRY_AT);
  assert.equal(sourceAAsks, 3);

  // The late successful response is still readable from cache without asking or spending quota.
  const cachedThird = await reopened.search(
    "source-a",
    { text: "query-third" },
    POLICY,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected-cache-miss"] };
    },
  );
  assert.equal(cachedThird.ok, true);
  assert.equal(cachedThird.fromCache, true);
  assert.equal(cachedThird.fetchedAt, lateSuccessAt);
  assert.deepEqual(cachedThird.results, ["late-third-result"]);
  assert.equal(sourceAAsks, 3);

  // An unrelated source remains usable while source-a is blocked.
  const controlAt = clock.now();
  const unrelated = await reopened.search(
    "source-b",
    { text: "control-query" },
    POLICY,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["control-ok"] };
    },
  );
  assert.equal(unrelated.ok, true);
  assert.equal(unrelated.fromCache, undefined);
  assert.equal(unrelated.fetchedAt, controlAt);
  assert.deepEqual(unrelated.results, ["control-ok"]);
  assert.equal(sourceBAsks, 1);

  // Reopen at the shorter retry boundary: still blocked until the longer wait.
  clock.advanceTo(SHORTER_RETRY_AT);
  const atShorter = open();
  const blockedAtShorter = await atShorter.search(
    "source-a",
    { text: "blocked-at-shorter" },
    POLICY,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assertLimitReached(blockedAtShorter, "source-a", LONGER_RETRY_AT);
  assert.equal(sourceAAsks, 3);

  // Reopen 1 ms before the longer retry boundary: still blocked.
  clock.advanceTo(LONGER_RETRY_AT - 1);
  const justBeforeLonger = open();
  const blockedBeforeLonger = await justBeforeLonger.search(
    "source-a",
    { text: "blocked-before-longer" },
    POLICY,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assertLimitReached(blockedBeforeLonger, "source-a", LONGER_RETRY_AT);
  assert.equal(sourceAAsks, 3);

  // None of the blocked attempts spent daily allowance.
  const stillBlockedState = await readState(cachePath);
  assert.deepEqual(stillBlockedState.blocks, {
    "source-a": LONGER_RETRY_AT,
  });
  assert.deepEqual(stillBlockedState.counts, {
    [countKey("source-a", DAY)]: 3,
    [countKey("source-b", DAY)]: 1,
  });

  // At exactly the longer retry boundary, a new search succeeds and clears the block.
  const unblockedAt = clock.advanceTo(LONGER_RETRY_AT);
  const atLonger = open();
  const recovered = await atLonger.search(
    "source-a",
    { text: "recovered-query" },
    POLICY,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["recovered-ok"] };
    },
  );
  assert.equal(recovered.ok, true);
  assert.equal(recovered.fromCache, undefined);
  assert.equal(recovered.fetchedAt, unblockedAt);
  assert.deepEqual(recovered.results, ["recovered-ok"]);
  assert.equal(sourceAAsks, 4);

  const recoveredState = await readState(cachePath);
  assert.deepEqual(recoveredState.blocks, {});
  assert.deepEqual(recoveredState.counts, {
    [countKey("source-a", DAY)]: 4,
    [countKey("source-b", DAY)]: 1,
  });
}

test("same handle keeps the longer wait when the longer limit returns first", async (t) => {
  await runConcurrentRetryOrderCase(t, {
    separateHandles: false,
    firstRetryAt: LONGER_RETRY_AT,
    secondRetryAt: SHORTER_RETRY_AT,
  });
});

test("same handle keeps the longer wait when the shorter limit returns first", async (t) => {
  await runConcurrentRetryOrderCase(t, {
    separateHandles: false,
    firstRetryAt: SHORTER_RETRY_AT,
    secondRetryAt: LONGER_RETRY_AT,
  });
});

test("separate handles keep the longer wait when the longer limit returns first", async (t) => {
  await runConcurrentRetryOrderCase(t, {
    separateHandles: true,
    firstRetryAt: LONGER_RETRY_AT,
    secondRetryAt: SHORTER_RETRY_AT,
  });
});

test("separate handles keep the longer wait when the shorter limit returns first", async (t) => {
  await runConcurrentRetryOrderCase(t, {
    separateHandles: true,
    firstRetryAt: SHORTER_RETRY_AT,
    secondRetryAt: LONGER_RETRY_AT,
  });
});
