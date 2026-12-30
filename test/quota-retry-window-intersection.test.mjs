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
const DAY_THREE = "2027-01-01";
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const DAY_THREE_MIDNIGHT = Date.UTC(2027, 0, 1, 0, 0, 0);
const DAY_FOUR_MIDNIGHT = Date.UTC(2027, 0, 2, 0, 0, 0);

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

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-retry-window-"));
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

test("source retry expiring on a later day continues blocking past daily reset until the retry boundary", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const clock = createClock(Date.UTC(2026, 11, 30, 23, 59, 0));
  const retryAt = Date.UTC(2027, 0, 1, 0, 5, 0);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const open = () =>
    createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => clock.now(),
    });

  let sourceAAsks = 0;
  let sourceBAsks = 0;

  // Consume the last day-one allowance with a response asking to wait past day two.
  const initial = open();
  const retryReply = {
    ok: false,
    kind: "rate-limited",
    message: "synthetic upstream retry later",
    retryAt,
  };
  const firstAnswer = await initial.search(
    "source-a",
    { text: "day-one-retry-trigger" },
    policy,
    async () => {
      sourceAAsks++;
      return retryReply;
    },
  );
  assert.deepEqual(firstAnswer, retryReply);
  assert.equal(sourceAAsks, 1);

  const initialState = await readState(cachePath);
  assert.deepEqual(initialState.counts, {
    [countKey("source-a", DAY_ONE)]: 1,
  });
  assert.deepEqual(initialState.blocks, {
    "source-a": retryAt,
  });

  // Reopen before midnight: source retry takes precedence over daily quota.
  clock.advanceTo(DAY_TWO_MIDNIGHT - 1);
  const beforeMidnight = open();
  const skippedBeforeMidnight = await beforeMidnight.search(
    "source-a",
    { text: "before-midnight-check" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(skippedBeforeMidnight, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });
  assert.equal(sourceAAsks, 1);

  // Control source remains active on day one.
  const controlDayOneTime = clock.now();
  const controlDayOne = await beforeMidnight.search(
    "source-b",
    { text: "control-day-one" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["control-day-one"] };
    },
  );
  assert.equal(controlDayOne.ok, true);
  assert.equal(controlDayOne.fromCache, undefined);
  assert.equal(controlDayOne.fetchedAt, controlDayOneTime);
  assert.deepEqual(controlDayOne.results, ["control-day-one"]);
  assert.equal(sourceBAsks, 1);

  // Reopen after UTC midnight on day two: daily cap reset, but retry block still active.
  clock.advanceTo(DAY_TWO_MIDNIGHT);
  const afterMidnight = open();
  const skippedDayTwo = await afterMidnight.search(
    "source-a",
    { text: "after-midnight-day-two" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(skippedDayTwo, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });
  assert.equal(sourceAAsks, 1);

  // Control source stays active on day two while source-a is still blocked.
  const controlDayTwoTime = clock.now();
  const controlDayTwo = await afterMidnight.search(
    "source-b",
    { text: "control-day-two" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["control-day-two"] };
    },
  );
  assert.equal(controlDayTwo.ok, true);
  assert.equal(controlDayTwo.fromCache, undefined);
  assert.equal(controlDayTwo.fetchedAt, controlDayTwoTime);
  assert.deepEqual(controlDayTwo.results, ["control-day-two"]);
  assert.equal(sourceBAsks, 2);

  // Reopen one millisecond before the retry boundary on day three.
  clock.advanceTo(retryAt - 1);
  const justBeforeRetry = open();
  const skippedBeforeRetry = await justBeforeRetry.search(
    "source-a",
    { text: "just-before-retry" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(skippedBeforeRetry, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });
  assert.equal(sourceAAsks, 1);

  // Reopen at the exact retry boundary: first successful retry runs and consumes day three.
  const firstRetryTime = clock.advanceTo(retryAt);
  const atRetry = open();
  const succeeded = await atRetry.search(
    "source-a",
    { text: "first-allowed-retry" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["retry-succeeded"] };
    },
  );
  assert.equal(succeeded.ok, true);
  assert.equal(succeeded.fromCache, undefined);
  assert.equal(succeeded.fetchedAt, firstRetryTime);
  assert.deepEqual(succeeded.results, ["retry-succeeded"]);
  assert.equal(sourceAAsks, 2);

  const afterRetryState = await readState(cachePath);
  assert.deepEqual(afterRetryState.blocks, {});
  assert.deepEqual(afterRetryState.counts, {
    [countKey("source-a", DAY_ONE)]: 1,
    [countKey("source-b", DAY_ONE)]: 1,
    [countKey("source-b", DAY_TWO)]: 1,
    [countKey("source-a", DAY_THREE)]: 1,
  });

  // Next uncached reservation on day three is blocked by the daily cap, not the cleared retry.
  clock.advanceTo(retryAt + 1);
  const nextReservation = await atRetry.search(
    "source-a",
    { text: "second-day-three-query" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(nextReservation, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: DAY_FOUR_MIDNIGHT,
  });
  assert.equal(sourceAAsks, 2);

  // Control source still has its own day-three allowance.
  const controlDayThreeTime = clock.now();
  const controlDayThree = await atRetry.search(
    "source-b",
    { text: "control-day-three" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["control-day-three"] };
    },
  );
  assert.equal(controlDayThree.ok, true);
  assert.equal(controlDayThree.fromCache, undefined);
  assert.equal(controlDayThree.fetchedAt, controlDayThreeTime);
  assert.deepEqual(controlDayThree.results, ["control-day-three"]);
  assert.equal(sourceBAsks, 3);
});

test("source retry expiring before midnight hands blocking over to the daily cap until UTC reset", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const clock = createClock(Date.UTC(2026, 11, 30, 23, 50, 0));
  const retryAt = Date.UTC(2026, 11, 30, 23, 55, 0);
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const open = () =>
    createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => clock.now(),
    });

  let sourceAAsks = 0;
  let sourceBAsks = 0;

  // Consume the last day-one allowance with a retry window that expires before midnight.
  const initial = open();
  const retryReply = {
    ok: false,
    kind: "rate-limited",
    message: "synthetic short retry",
    retryAt,
  };
  const firstAnswer = await initial.search(
    "source-a",
    { text: "day-one-short-retry" },
    policy,
    async () => {
      sourceAAsks++;
      return retryReply;
    },
  );
  assert.deepEqual(firstAnswer, retryReply);
  assert.equal(sourceAAsks, 1);

  const initialState = await readState(cachePath);
  assert.deepEqual(initialState.counts, {
    [countKey("source-a", DAY_ONE)]: 1,
  });
  assert.deepEqual(initialState.blocks, {
    "source-a": retryAt,
  });

  // Reopen just before the retry boundary: source retry reason is reported.
  clock.advanceTo(retryAt - 1);
  const beforeRetry = open();
  const skippedByRetry = await beforeRetry.search(
    "source-a",
    { text: "before-short-retry" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(skippedByRetry, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-a asked to wait",
    retryAt,
  });
  assert.equal(sourceAAsks, 1);

  // Control source remains active on day one.
  const controlDayOneTime = clock.now();
  const controlDayOne = await beforeRetry.search(
    "source-b",
    { text: "control-day-one" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["control-day-one"] };
    },
  );
  assert.equal(controlDayOne.ok, true);
  assert.equal(controlDayOne.fromCache, undefined);
  assert.equal(controlDayOne.fetchedAt, controlDayOneTime);
  assert.deepEqual(controlDayOne.results, ["control-day-one"]);
  assert.equal(sourceBAsks, 1);

  // Reopen at the exact retry boundary before midnight: daily cap now blocks source-a.
  clock.advanceTo(retryAt);
  const atRetry = open();
  const skippedByQuotaAtRetry = await atRetry.search(
    "source-a",
    { text: "at-short-retry-boundary" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(skippedByQuotaAtRetry, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: DAY_TWO_MIDNIGHT,
  });
  assert.equal(sourceAAsks, 1);

  // Reopen just before midnight: daily cap still blocks source-a.
  clock.advanceTo(DAY_TWO_MIDNIGHT - 1);
  const beforeMidnight = open();
  const skippedBeforeMidnight = await beforeMidnight.search(
    "source-a",
    { text: "just-before-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(skippedBeforeMidnight, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: DAY_TWO_MIDNIGHT,
  });
  assert.equal(sourceAAsks, 1);

  // Reopen at UTC midnight: first successful retry runs and consumes day two.
  const firstRetryTime = clock.advanceTo(DAY_TWO_MIDNIGHT);
  const atMidnight = open();
  const succeeded = await atMidnight.search(
    "source-a",
    { text: "first-retry-after-midnight" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["midnight-retry-ok"] };
    },
  );
  assert.equal(succeeded.ok, true);
  assert.equal(succeeded.fromCache, undefined);
  assert.equal(succeeded.fetchedAt, firstRetryTime);
  assert.deepEqual(succeeded.results, ["midnight-retry-ok"]);
  assert.equal(sourceAAsks, 2);

  const afterRetryState = await readState(cachePath);
  assert.deepEqual(afterRetryState.blocks, {});
  assert.deepEqual(afterRetryState.counts, {
    [countKey("source-a", DAY_ONE)]: 1,
    [countKey("source-b", DAY_ONE)]: 1,
    [countKey("source-a", DAY_TWO)]: 1,
  });

  // Next uncached reservation on day two is blocked by the daily cap.
  clock.advanceTo(DAY_TWO_MIDNIGHT + 1);
  const nextReservation = await atMidnight.search(
    "source-a",
    { text: "second-day-two-query" },
    policy,
    async () => {
      sourceAAsks++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.deepEqual(nextReservation, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: DAY_THREE_MIDNIGHT,
  });
  assert.equal(sourceAAsks, 2);

  // Control source remains active on day two.
  const controlDayTwoTime = clock.now();
  const controlDayTwo = await atMidnight.search(
    "source-b",
    { text: "control-day-two" },
    policy,
    async () => {
      sourceBAsks++;
      return { ok: true, results: ["control-day-two"] };
    },
  );
  assert.equal(controlDayTwo.ok, true);
  assert.equal(controlDayTwo.fromCache, undefined);
  assert.equal(controlDayTwo.fetchedAt, controlDayTwoTime);
  assert.deepEqual(controlDayTwo.results, ["control-day-two"]);
  assert.equal(sourceBAsks, 2);
});
