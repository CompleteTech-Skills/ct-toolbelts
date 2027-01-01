import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

async function startSearch({ onTimer, onSource } = {}) {
  const pages = { slow: [], healthy: [], exhausted: [] };
  const slowRequests = [];
  const timers = [];
  const sources = Object.keys(pages).map((source) => ({
    source,
    search({ page }, signal) {
      pages[source].push(page);
      if (source === "slow" && page === 2) {
        const request = Promise.withResolvers();
        slowRequests.push({ ...request, signal });
        return request.promise;
      }
      if (source === "healthy" && page === 2 && pages.healthy.length === 2) {
        onSource?.();
      }
      return Promise.resolve({
        ok: true,
        results: [{ name: `${source}-${page}` }],
        more: source !== "exhausted" && page < 3,
      });
    },
  }));
  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "query" },
    {
      timeLimitMs: 100,
      startTimer(expire, ms) {
        const timer = { expire, ms, cleared: 0 };
        timers.push(timer);
        if (timers.length === 2) onTimer?.();
        return () => {
          timer.cleared++;
        };
      },
    },
  );
  return { lifecycle, pages, slowRequests, timers };
}

for (const trigger of ["timer", "source"]) {
  test(`next during ${trigger} startup shares page two and its deadline`, async () => {
    let peer;
    const join = () => {
      peer = lifecycle.next({ timeLimitMs: 50 });
    };
    const { lifecycle, pages, slowRequests, timers } = await startSearch(
      trigger === "timer" ? { onTimer: join } : { onSource: join },
    );
    const first = lifecycle.snapshot();
    const advance = lifecycle.next({ timeLimitMs: 25 });

    // Both sources and the nested call must start before next returns.
    assert.deepEqual(pages, { slow: [1, 2], healthy: [1, 2], exhausted: [1] });
    assert.strictEqual(peer, advance);
    assert.deepEqual(
      timers.map(({ ms }) => ms),
      [100, 25],
    );
    await setImmediate();
    assert.deepEqual(lifecycle.snapshot(), first);
    timers[1].expire();

    const [result, joined] = await Promise.all([advance, peer]);
    assert.strictEqual(joined, result);
    assert.equal(slowRequests[0].signal.aborted, true);
    assert.equal(timers[1].cleared, 1);
    assert.equal(result.round, 2);
    assert.equal(result.hasMore, true);
    assert.deepEqual(result.progress, [
      { source: "slow", page: 1, results: [{ name: "slow-1" }], more: false },
      {
        source: "healthy",
        page: 2,
        results: [{ name: "healthy-1" }, { name: "healthy-2" }],
        more: true,
      },
      {
        source: "exhausted",
        page: 1,
        results: [{ name: "exhausted-1" }],
        more: false,
      },
    ]);
    assert.deepEqual(
      result.found,
      result.progress.map(({ source, results, more }) => ({
        source,
        results,
        more,
      })),
    );
    assert.deepEqual(result.skipped, [
      {
        source: "slow",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ]);
    assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), { slow: true });
    const second = lifecycle.snapshot();
    assert.deepEqual(result, second);

    assert.equal(Reflect.set(result, "round", 99), false);
    result.found[1].results[1].name = "changed";
    result.progress[1].page = 99;
    result.skipped[0].reason = "changed";
    slowRequests[0].resolve({ ok: true, results: [{ name: "late" }] });
    await setImmediate();
    assert.deepEqual(joined, second);
    assert.deepEqual(lifecycle.snapshot(), second);

    const finalAdvance = lifecycle.next();
    const last = await finalAdvance;
    assert.equal(last.round, 3);
    assert.equal(last.hasMore, false);
    assert.equal(lifecycle.hasMore, false);
    assert.deepEqual(
      last.progress.map(({ page }) => page),
      [1, 3, 1],
    );
    assert.deepEqual(last.found[1].results, [
      { name: "healthy-1" },
      { name: "healthy-2" },
      { name: "healthy-3" },
    ]);
    assert.deepEqual(last.skipped, second.skipped);
    const exhausted = lifecycle.next();
    assert.notStrictEqual(exhausted, finalAdvance);
    assert.deepEqual(await exhausted, last);
    assert.deepEqual(joined, second);
    assert.deepEqual(pages, {
      slow: [1, 2],
      healthy: [1, 2, 3],
      exhausted: [1],
    });
    assert.equal(timers.length, 3);
  });
}

test("cancelling a shared advance keeps page one intact for a page two retry", async () => {
  let peer;
  const { lifecycle, pages, slowRequests, timers } = await startSearch({
    onSource() {
      peer = lifecycle.next();
    },
  });
  const first = lifecycle.snapshot();
  const controller = new AbortController();
  const advance = lifecycle.next({ signal: controller.signal });
  assert.strictEqual(peer, advance);
  await setImmediate();
  const reason = new Error("cancelled");
  controller.abort(reason);
  await assert.rejects(peer, (error) => error === reason);
  assert.strictEqual(slowRequests[0].signal.reason, reason);
  assert.equal(timers[1].cleared, 1);
  assert.deepEqual(lifecycle.snapshot(), first);
  assert.equal(lifecycle.lastSuccessfulMoreBySource(), undefined);

  const retry = lifecycle.next();
  assert.notStrictEqual(retry, advance);
  assert.deepEqual(pages, {
    slow: [1, 2, 2],
    healthy: [1, 2, 2],
    exhausted: [1],
  });
  slowRequests[0].resolve({ ok: true, results: [{ name: "stale" }] });
  await setImmediate();
  assert.deepEqual(lifecycle.snapshot(), first);
  slowRequests[1].resolve({ ok: true, results: [{ name: "retry" }] });
  const result = await retry;
  assert.equal(result.round, 2);
  assert.deepEqual(
    result.progress.map(({ page }) => page),
    [2, 2, 1],
  );
  assert.deepEqual(result.found[0].results, [
    { name: "slow-1" },
    { name: "retry" },
  ]);
  assert.deepEqual(result.found[1].results, [
    { name: "healthy-1" },
    { name: "healthy-2" },
  ]);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(lifecycle.snapshot(), result);
});

test("a timer that throws after joining leaves page two available for retry", async () => {
  const { lifecycle, pages, slowRequests } = await startSearch();
  const first = lifecycle.snapshot();
  const failure = new Error("timer unavailable");
  let peer;
  const advance = lifecycle.next({
    startTimer() {
      peer = lifecycle.next();
      throw failure;
    },
  });
  await assert.rejects(advance, (error) => error === failure);
  assert.strictEqual(peer, advance);
  assert.deepEqual(lifecycle.snapshot(), first);
  assert.deepEqual(pages, { slow: [1], healthy: [1], exhausted: [1] });

  const retry = lifecycle.next();
  assert.notStrictEqual(retry, advance);
  assert.deepEqual(pages, { slow: [1, 2], healthy: [1, 2], exhausted: [1] });
  slowRequests[0].resolve({ ok: true, results: [] });
  assert.equal((await retry).round, 2);
});
