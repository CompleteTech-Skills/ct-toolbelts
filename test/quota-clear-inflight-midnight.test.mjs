import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const answer = (value) => ({ ok: true, results: [value] });
const countKey = (source, day) => JSON.stringify([source, day]);

function memoryFile() {
  let text;
  return {
    read: async () => text,
    replace: async (next) => {
      text = next;
    },
  };
}

function deferred() {
  let resolve;
  let started;
  const promise = new Promise((r) => {
    resolve = r;
  });
  const ready = new Promise((r) => {
    started = r;
  });
  return {
    ready,
    wait: async () => {
      started();
      return promise;
    },
    resolve,
  };
}

const day1 = "2026-04-02";
const day2 = "2026-04-03";
const day1Start = Date.UTC(2026, 3, 2, 23, 59, 59, 0);
const day1FinalRequest = Date.UTC(2026, 3, 2, 23, 59, 59, 500);
const day1Midnight = Date.UTC(2026, 3, 3, 0, 0, 0, 0);
const day2Request = Date.UTC(2026, 3, 3, 0, 0, 0, 100);
const day2Midnight = Date.UTC(2026, 3, 4, 0, 0, 0, 0);

const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };
const baseInput = { text: "synthetic query", owner: "alice", limit: 5 };

for (const order of ["old-first", "new-first"]) {
  test(`clear separates pre-midnight in-flight request from new-day requests (${order})`, async () => {
    let now = day1Start;
    const file = memoryFile();
    const cache = createSearchCache({ file, now: () => now });
    const asks = { primary: 0, control: 0 };

    // Day 1 warmup: both sources use 1 of 2 allowed requests.
    const warmupPrimary = await cache.search(
      "primary",
      { ...baseInput, page: 0 },
      policy,
      async () => {
        asks.primary++;
        return answer("primary-day1-warmup");
      },
    );
    const warmupControl = await cache.search(
      "control",
      { ...baseInput, page: 0 },
      policy,
      async () => {
        asks.control++;
        return answer("control-day1-warmup");
      },
    );
    assert.equal(warmupPrimary.fetchedAt, day1Start);
    assert.equal(warmupPrimary.fromCache, undefined);
    assert.equal(warmupControl.fetchedAt, day1Start);
    assert.equal(warmupControl.fromCache, undefined);

    // Start primary's final allowed request before UTC midnight.
    now = day1FinalRequest;
    const oldGate = deferred();
    const oldPromise = cache.search(
      "primary",
      { ...baseInput, page: 1 },
      policy,
      async () => {
        asks.primary++;
        return oldGate.wait();
      },
    );
    await oldGate.ready;

    // Clear the cache while the pre-midnight request is still pending.
    await cache.clear();

    // Still on day 1: clear preserves daily counts and blocks further primary requests.
    const blockedDay1 = await cache.search(
      "primary",
      { ...baseInput, page: 9 },
      policy,
      async () => {
        asks.primary++;
        return answer("unexpected-day1");
      },
    );
    assert.deepEqual(blockedDay1, {
      ok: false,
      kind: "limit-reached",
      message: "Daily search limit reached for primary",
      retryAt: day1Midnight,
    });

    const clearedState = JSON.parse(await file.read());
    assert.deepEqual(clearedState.results, {});
    assert.equal(clearedState.counts[countKey("primary", day1)], 2);
    assert.equal(clearedState.counts[countKey("control", day1)], 1);

    // Cross UTC midnight and issue identical query plus a different page on primary,
    // and a control request on the second source.
    now = day2Request;
    const sameGate = deferred();
    const page2Gate = deferred();
    const controlGate = deferred();

    const samePromise = cache.search(
      "primary",
      { ...baseInput, page: 1 },
      policy,
      async () => {
        asks.primary++;
        return sameGate.wait();
      },
    );
    const page2Promise = cache.search(
      "primary",
      { ...baseInput, page: 2 },
      policy,
      async () => {
        asks.primary++;
        return page2Gate.wait();
      },
    );
    const controlPromise = cache.search(
      "control",
      { ...baseInput, page: 1 },
      policy,
      async () => {
        asks.control++;
        return controlGate.wait();
      },
    );
    await Promise.all([sameGate.ready, page2Gate.ready, controlGate.ready]);

    // Settle in the configured order with distinct arrival timestamps.
    const settleAt = {};
    let oldResult;
    let sameResult;

    if (order === "old-first") {
      now = day2Request + 100;
      settleAt.old = now;
      oldGate.resolve(answer("primary-pre-clear-old"));
      oldResult = await oldPromise;

      now = day2Request + 200;
      settleAt.same = now;
      sameGate.resolve(answer("primary-day2-page1"));
      sameResult = await samePromise;
    } else {
      now = day2Request + 100;
      settleAt.same = now;
      sameGate.resolve(answer("primary-day2-page1"));
      sameResult = await samePromise;

      now = day2Request + 200;
      settleAt.old = now;
      oldGate.resolve(answer("primary-pre-clear-old"));
      oldResult = await oldPromise;
    }

    now = day2Request + 300;
    settleAt.page2 = now;
    page2Gate.resolve(answer("primary-day2-page2"));
    const page2Result = await page2Promise;

    now = day2Request + 400;
    settleAt.control = now;
    controlGate.resolve(answer("control-day2-page1"));
    const controlResult = await controlPromise;

    assert.deepEqual(oldResult, {
      ok: true,
      results: ["primary-pre-clear-old"],
      fetchedAt: settleAt.old,
    });
    assert.deepEqual(sameResult, {
      ok: true,
      results: ["primary-day2-page1"],
      fetchedAt: settleAt.same,
    });
    assert.deepEqual(page2Result, {
      ok: true,
      results: ["primary-day2-page2"],
      fetchedAt: settleAt.page2,
    });
    assert.deepEqual(controlResult, {
      ok: true,
      results: ["control-day2-page1"],
      fetchedAt: settleAt.control,
    });

    // Persisted store must not retain the pre-clear response, and must keep both day counts.
    const rawAfterSettle = await file.read();
    assert.equal(rawAfterSettle.includes("primary-pre-clear-old"), false);
    assert.equal(rawAfterSettle.includes("primary-day1-warmup"), false);
    assert.equal(rawAfterSettle.includes("control-day1-warmup"), false);
    const stateAfterSettle = JSON.parse(rawAfterSettle);
    assert.equal(stateAfterSettle.counts[countKey("primary", day1)], 2);
    assert.equal(stateAfterSettle.counts[countKey("primary", day2)], 2);
    assert.equal(stateAfterSettle.counts[countKey("control", day1)], 1);
    assert.equal(stateAfterSettle.counts[countKey("control", day2)], 1);

    // Reopen the store on day 2 and verify cache hits, timestamps, counts, and reset times.
    const reopenTime = day2Request + 500;
    now = reopenTime;
    const reopened = createSearchCache({ file, now: () => now });
    const unexpected = async () => {
      assert.fail("unexpected upstream request");
    };

    const replayedSame = await reopened.search(
      "primary",
      { ...baseInput, page: 1 },
      policy,
      unexpected,
    );
    assert.deepEqual(replayedSame, {
      ok: true,
      results: ["primary-day2-page1"],
      fetchedAt: settleAt.same,
      fromCache: true,
    });

    const replayedPage2 = await reopened.search(
      "primary",
      { ...baseInput, page: 2 },
      policy,
      unexpected,
    );
    assert.deepEqual(replayedPage2, {
      ok: true,
      results: ["primary-day2-page2"],
      fetchedAt: settleAt.page2,
      fromCache: true,
    });

    const blockedDay2Primary = await reopened.search(
      "primary",
      { ...baseInput, page: 3 },
      policy,
      unexpected,
    );
    assert.deepEqual(blockedDay2Primary, {
      ok: false,
      kind: "limit-reached",
      message: "Daily search limit reached for primary",
      retryAt: day2Midnight,
    });

    // Control source retains its own cached page and still has 1 request left on day 2.
    const replayedControl = await reopened.search(
      "control",
      { ...baseInput, page: 1 },
      policy,
      unexpected,
    );
    assert.deepEqual(replayedControl, {
      ok: true,
      results: ["control-day2-page1"],
      fetchedAt: settleAt.control,
      fromCache: true,
    });

    const controlPage2 = await reopened.search(
      "control",
      { ...baseInput, page: 2 },
      policy,
      async () => {
        asks.control++;
        return answer("control-day2-page2");
      },
    );
    assert.deepEqual(controlPage2, {
      ok: true,
      results: ["control-day2-page2"],
      fetchedAt: reopenTime,
    });

    const blockedDay2Control = await reopened.search(
      "control",
      { ...baseInput, page: 3 },
      policy,
      unexpected,
    );
    assert.deepEqual(blockedDay2Control, {
      ok: false,
      kind: "limit-reached",
      message: "Daily search limit reached for control",
      retryAt: day2Midnight,
    });

    assert.deepEqual(asks, { primary: 4, control: 3 });

    const finalState = JSON.parse(await file.read());
    assert.equal(finalState.counts[countKey("primary", day1)], 2);
    assert.equal(finalState.counts[countKey("primary", day2)], 2);
    assert.equal(finalState.counts[countKey("control", day1)], 1);
    assert.equal(finalState.counts[countKey("control", day2)], 2);
  });
}
