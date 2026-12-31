import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const ALPHA = "fixture-alpha";
const BETA = "fixture-beta";
const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31);
const DAY_THREE_MIDNIGHT = Date.UTC(2027, 0, 1);

const QUERY_TEXT = "cross-source paged fixture";
const PAGE_LIMIT = 10;

const ALPHA_POLICY = { saveToDisk: true, keepMs: 180_000, dailyLimit: 2 };
const BETA_POLICY = { saveToDisk: true, keepMs: 180_000, dailyLimit: 3 };

function controlledClock(start) {
  let current = start;
  return {
    now: () => current,
    advanceTo(next) {
      assert.ok(next > current, "clock must move forward");
      current = next;
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryLockedFile() {
  let contents;
  let queue = Promise.resolve();
  let lockHolder = false;
  let lockCount = 0;

  return {
    withLock(operation) {
      const run = queue.then(async () => {
        assert.equal(lockHolder, false, "lock must serialize callers");
        lockHolder = true;
        lockCount++;
        try {
          return await operation();
        } finally {
          lockHolder = false;
        }
      });
      queue = run.then(
        () => undefined,
        () => undefined,
      );
      return run;
    },
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
    snapshot: () => JSON.parse(contents),
    locks: () => lockCount,
  };
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function pageInput(page) {
  return { text: QUERY_TEXT, limit: PAGE_LIMIT, page };
}

async function runCrossSourceMidnight(delayedOutcome) {
  const file = memoryLockedFile();
  const t0 = Date.UTC(2026, 11, 30, 23, 57, 30);
  const t1 = Date.UTC(2026, 11, 30, 23, 58, 10);
  const t2 = Date.UTC(2026, 11, 30, 23, 58, 50);
  const t3 = Date.UTC(2026, 11, 30, 23, 59, 55);
  const t4 = Date.UTC(2026, 11, 31, 0, 0, 35);
  const t5 = Date.UTC(2026, 11, 31, 0, 0, 40);

  const clock = controlledClock(t0);
  const openCache = () => createSearchCache({ file, now: clock.now });
  const asks = { [ALPHA]: 0, [BETA]: 0 };

  const ask = (source, label) => async () => {
    asks[source]++;
    return { ok: true, results: [label] };
  };

  // Day 1: populate pages at different ages across two budgets.
  const initial = openCache();

  const alphaPage1 = await initial.search(
    ALPHA,
    pageInput(1),
    ALPHA_POLICY,
    ask(ALPHA, "alpha-page-1-day-1"),
  );
  assert.equal(alphaPage1.ok, true);
  assert.equal(alphaPage1.fetchedAt, t0);
  assert.equal(alphaPage1.fromCache, undefined);
  assert.deepEqual(alphaPage1.results, ["alpha-page-1-day-1"]);

  clock.advanceTo(t1);
  const betaPage1 = await initial.search(
    BETA,
    pageInput(1),
    BETA_POLICY,
    ask(BETA, "beta-page-1-day-1"),
  );
  assert.equal(betaPage1.ok, true);
  assert.equal(betaPage1.fetchedAt, t1);
  assert.equal(betaPage1.fromCache, undefined);
  assert.deepEqual(betaPage1.results, ["beta-page-1-day-1"]);

  clock.advanceTo(t2);
  const alphaPage2 = await initial.search(
    ALPHA,
    pageInput(2),
    ALPHA_POLICY,
    ask(ALPHA, "alpha-page-2-day-1"),
  );
  assert.equal(alphaPage2.ok, true);
  assert.equal(alphaPage2.fetchedAt, t2);
  assert.equal(alphaPage2.fromCache, undefined);
  assert.deepEqual(alphaPage2.results, ["alpha-page-2-day-1"]);

  // Alpha's Day 1 budget (2) is now exhausted.
  const alphaDay1Blocked = await initial.search(
    ALPHA,
    pageInput(3),
    ALPHA_POLICY,
    ask(ALPHA, "unexpected-alpha-page-3-day-1"),
  );
  assert.deepEqual(alphaDay1Blocked, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${ALPHA}`,
    retryAt: DAY_TWO_MIDNIGHT,
  });
  assert.deepEqual(asks, { [ALPHA]: 2, [BETA]: 1 });

  // Leave a continuation on beta outstanding across UTC midnight.
  clock.advanceTo(t3);
  const betaStarted = deferred();
  const betaHeld = deferred();
  const betaContinuation = initial.search(
    BETA,
    pageInput(2),
    BETA_POLICY,
    async () => {
      asks[BETA]++;
      betaStarted.resolve();
      return betaHeld.promise;
    },
  );
  await betaStarted.promise;
  assert.deepEqual(file.snapshot().counts, {
    [countKey(ALPHA, DAY_ONE)]: 2,
    [countKey(BETA, DAY_ONE)]: 2,
  });

  // Advance across midnight: alpha page 1 has expired (t0 + 180s = 00:00:30),
  // while beta page 1 (expires 00:01:10) and alpha page 2 (expires 00:01:50)
  // are still fresh independently of the day boundary.
  clock.advanceTo(t4);
  const reopenedBefore = openCache();

  // Replay in reverse source order (beta before alpha) BEFORE delayed answer arrives.
  const betaPage2ReplayBefore = await reopenedBefore.search(
    BETA,
    pageInput(2),
    BETA_POLICY,
    ask(BETA, "beta-page-2-day-2"),
  );
  assert.equal(betaPage2ReplayBefore.ok, true);
  assert.equal(betaPage2ReplayBefore.fetchedAt, t4);
  assert.equal(betaPage2ReplayBefore.fromCache, undefined);
  assert.deepEqual(betaPage2ReplayBefore.results, ["beta-page-2-day-2"]);

  const betaPage1ReplayBefore = await reopenedBefore.search(
    BETA,
    pageInput(1),
    BETA_POLICY,
    ask(BETA, "unexpected-beta-page-1-refetch"),
  );
  assert.equal(betaPage1ReplayBefore.ok, true);
  assert.equal(betaPage1ReplayBefore.fromCache, true);
  assert.equal(betaPage1ReplayBefore.fetchedAt, t1);
  assert.deepEqual(betaPage1ReplayBefore.results, ["beta-page-1-day-1"]);

  const alphaPage2ReplayBefore = await reopenedBefore.search(
    ALPHA,
    pageInput(2),
    ALPHA_POLICY,
    ask(ALPHA, "unexpected-alpha-page-2-refetch"),
  );
  assert.equal(alphaPage2ReplayBefore.ok, true);
  assert.equal(alphaPage2ReplayBefore.fromCache, true);
  assert.equal(alphaPage2ReplayBefore.fetchedAt, t2);
  assert.deepEqual(alphaPage2ReplayBefore.results, ["alpha-page-2-day-1"]);

  const alphaPage1ReplayBefore = await reopenedBefore.search(
    ALPHA,
    pageInput(1),
    ALPHA_POLICY,
    ask(ALPHA, "alpha-page-1-day-2"),
  );
  assert.equal(alphaPage1ReplayBefore.ok, true);
  assert.equal(alphaPage1ReplayBefore.fetchedAt, t4);
  assert.equal(alphaPage1ReplayBefore.fromCache, undefined);
  assert.deepEqual(alphaPage1ReplayBefore.results, ["alpha-page-1-day-2"]);

  const alphaPage3Day2 = await reopenedBefore.search(
    ALPHA,
    pageInput(3),
    ALPHA_POLICY,
    ask(ALPHA, "alpha-page-3-day-2"),
  );
  assert.equal(alphaPage3Day2.ok, true);
  assert.equal(alphaPage3Day2.fetchedAt, t4);
  assert.deepEqual(alphaPage3Day2.results, ["alpha-page-3-day-2"]);

  // Alpha's Day 2 budget (2) is now exhausted as well.
  const alphaDay2BlockedBefore = await reopenedBefore.search(
    ALPHA,
    pageInput(4),
    ALPHA_POLICY,
    ask(ALPHA, "unexpected-alpha-page-4-day-2"),
  );
  assert.deepEqual(alphaDay2BlockedBefore, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${ALPHA}`,
    retryAt: DAY_THREE_MIDNIGHT,
  });

  assert.deepEqual(asks, { [ALPHA]: 4, [BETA]: 3 });
  assert.deepEqual(file.snapshot().counts, {
    [countKey(ALPHA, DAY_ONE)]: 2,
    [countKey(BETA, DAY_ONE)]: 2,
    [countKey(BETA, DAY_TWO)]: 1,
    [countKey(ALPHA, DAY_TWO)]: 2,
  });

  // Now settle the delayed Day 1 continuation on beta.
  clock.advanceTo(t5);
  if (delayedOutcome === "success") {
    betaHeld.resolve({ ok: true, results: ["beta-page-2-day-1-delayed"] });
    const delayed = await betaContinuation;
    assert.equal(delayed.ok, true);
    assert.equal(delayed.fetchedAt, t5);
    assert.deepEqual(delayed.results, ["beta-page-2-day-1-delayed"]);
  } else {
    betaHeld.resolve({
      ok: false,
      kind: "network-error",
      message: "synthetic delayed failure",
    });
    const delayed = await betaContinuation;
    assert.deepEqual(delayed, {
      ok: false,
      kind: "network-error",
      message: "synthetic delayed failure",
    });
  }

  // Reopen again and replay in reverse source order (beta before alpha) AFTER arrival.
  const reopenedAfter = openCache();

  const betaPage2ReplayAfter = await reopenedAfter.search(
    BETA,
    pageInput(2),
    BETA_POLICY,
    ask(BETA, "unexpected-beta-page-2-refetch"),
  );
  assert.equal(betaPage2ReplayAfter.ok, true);
  assert.equal(betaPage2ReplayAfter.fromCache, true);
  if (delayedOutcome === "success") {
    assert.equal(betaPage2ReplayAfter.fetchedAt, t5);
    assert.deepEqual(betaPage2ReplayAfter.results, [
      "beta-page-2-day-1-delayed",
    ]);
  } else {
    assert.equal(betaPage2ReplayAfter.fetchedAt, t4);
    assert.deepEqual(betaPage2ReplayAfter.results, ["beta-page-2-day-2"]);
  }

  const betaPage1ReplayAfter = await reopenedAfter.search(
    BETA,
    pageInput(1),
    BETA_POLICY,
    ask(BETA, "unexpected-beta-page-1-refetch-after"),
  );
  assert.equal(betaPage1ReplayAfter.ok, true);
  assert.equal(betaPage1ReplayAfter.fromCache, true);
  assert.equal(betaPage1ReplayAfter.fetchedAt, t1);
  assert.deepEqual(betaPage1ReplayAfter.results, ["beta-page-1-day-1"]);

  const alphaPage2ReplayAfter = await reopenedAfter.search(
    ALPHA,
    pageInput(2),
    ALPHA_POLICY,
    ask(ALPHA, "unexpected-alpha-page-2-refetch-after"),
  );
  assert.equal(alphaPage2ReplayAfter.ok, true);
  assert.equal(alphaPage2ReplayAfter.fromCache, true);
  assert.equal(alphaPage2ReplayAfter.fetchedAt, t2);
  assert.deepEqual(alphaPage2ReplayAfter.results, ["alpha-page-2-day-1"]);

  const alphaPage1ReplayAfter = await reopenedAfter.search(
    ALPHA,
    pageInput(1),
    ALPHA_POLICY,
    ask(ALPHA, "unexpected-alpha-page-1-refetch-after"),
  );
  assert.equal(alphaPage1ReplayAfter.ok, true);
  assert.equal(alphaPage1ReplayAfter.fromCache, true);
  assert.equal(alphaPage1ReplayAfter.fetchedAt, t4);
  assert.deepEqual(alphaPage1ReplayAfter.results, ["alpha-page-1-day-2"]);

  const alphaPage3ReplayAfter = await reopenedAfter.search(
    ALPHA,
    pageInput(3),
    ALPHA_POLICY,
    ask(ALPHA, "unexpected-alpha-page-3-refetch-after"),
  );
  assert.equal(alphaPage3ReplayAfter.ok, true);
  assert.equal(alphaPage3ReplayAfter.fromCache, true);
  assert.equal(alphaPage3ReplayAfter.fetchedAt, t4);
  assert.deepEqual(alphaPage3ReplayAfter.results, ["alpha-page-3-day-2"]);

  const alphaDay2BlockedAfter = await reopenedAfter.search(
    ALPHA,
    pageInput(4),
    ALPHA_POLICY,
    ask(ALPHA, "unexpected-alpha-page-4-refetch-after"),
  );
  assert.deepEqual(alphaDay2BlockedAfter, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${ALPHA}`,
    retryAt: DAY_THREE_MIDNIGHT,
  });

  // Final counts and total requests stay exact across both days.
  assert.deepEqual(asks, { [ALPHA]: 4, [BETA]: 3 });
  assert.deepEqual(file.snapshot().counts, {
    [countKey(ALPHA, DAY_ONE)]: 2,
    [countKey(BETA, DAY_ONE)]: 2,
    [countKey(BETA, DAY_TWO)]: 1,
    [countKey(ALPHA, DAY_TWO)]: 2,
  });
  assert.ok(file.locks() > 0);
}

test("cross-source paged search replays cleanly across midnight with delayed success", async () => {
  await runCrossSourceMidnight("success");
});

test("cross-source paged search replays cleanly across midnight with delayed failure", async () => {
  await runCrossSourceMidnight("failure");
});
