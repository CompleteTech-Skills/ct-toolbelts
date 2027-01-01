import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";

function manualTimer(timeLimitMs) {
  const timer = {
    timeLimitMs,
    starts: 0,
    releases: 0,
    startTimer(callback, ms) {
      assert.equal(ms, timeLimitMs);
      timer.starts++;
      timer.fire = callback;
      return () => {
        timer.releases++;
        timer.fire = undefined;
      };
    },
  };
  return timer;
}

function largeSearch() {
  const names = Array.from({ length: 2048 }, (_, i) => `source-${i}`);
  const skipped = names.map((source) => ({
    source,
    reason: "offline",
    message: "Source is offline.",
  }));
  let reads = 0;
  const previous = {
    found: [{ source: "kept", results: ["earlier"], more: true }],
    skipped: new Proxy(skipped, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    }),
  };
  const calls = [];
  const sources = names
    .toSpliced(names.length / 2, 0, "kept")
    .map((source) => ({
      source,
      async search() {
        calls.push(source);
        return { ok: true, results: [source] };
      },
    }));
  return { sources, previous, names, calls, reads: () => reads };
}

test("retrying every skip in reverse reads the prior skips once and restores source order", async () => {
  const { sources, previous, names, calls, reads } = largeSearch();
  const timer = manualTimer(25);
  const result = await retrySkippedSources(
    sources,
    "query",
    previous,
    names.toReversed(),
    timer,
  );

  assert.deepEqual(calls, names);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(
    result.found,
    sources.map(({ source }) =>
      source === "kept"
        ? previous.found[0]
        : { source, results: [source], more: false },
    ),
  );
  assert.equal(timer.releases, 1);
  assert.equal(reads(), names.length);
});

for (const [problem, tail, message] of [
  ["duplicate", ["source-0", "unknown"], "selected sources must be unique"],
  [
    "unknown",
    ["unknown", "kept"],
    "selected source must match an original source",
  ],
  [
    "successful",
    ["kept", "source-0"],
    "selected source must be skipped in previous result",
  ],
]) {
  test(`a late ${problem} selection rejects before dispatch or timer setup`, async () => {
    const { sources, previous, names, calls, reads } = largeSearch();
    const timer = manualTimer(25);
    await assert.rejects(
      retrySkippedSources(
        sources,
        "query",
        previous,
        [...names, ...tail],
        timer,
      ),
      { name: "RangeError", message },
    );
    assert.deepEqual(calls, []);
    assert.equal(timer.starts, 0);
    assert.equal(reads(), names.length);
  });
}

test("overlapping retries keep the shared source's timeout and recovery independent", async () => {
  const kept = { source: "kept", results: ["earlier"], more: true };
  const empty = { source: "empty", results: [], more: false };
  const skipped = ["left", "shared", "waiting", "right"].map((source, i) => ({
    source,
    reason: "limit-reached",
    message: "Source rate limit reached.",
    retryAt: (i + 1) * 1000,
  }));
  const original = { found: [kept, empty], skipped };
  const previous = structuredClone(original);
  const calls = [];
  const sources = ["left", "kept", "shared", "waiting", "right", "empty"].map(
    (source) => ({
      source,
      search(_query, signal) {
        const { promise, resolve } = Promise.withResolvers();
        calls.push({ source, signal, resolve });
        return promise;
      },
    }),
  );

  const short = manualTimer(10);
  const long = manualTimer(50);
  const first = retrySkippedSources(
    sources,
    "query",
    previous,
    ["shared", "left"],
    short,
  );
  const second = retrySkippedSources(
    sources,
    "query",
    previous,
    ["right", "shared"],
    long,
  );
  assert.deepEqual(
    calls.map(({ source }) => source),
    ["left", "shared", "shared", "right"],
  );
  const [left, late, recovery, right] = calls;
  assert.notEqual(late.signal, recovery.signal);
  assert.equal(short.starts, 1);
  assert.equal(long.starts, 1);

  left.resolve({ ok: true, results: ["left"] });
  await setImmediate();
  short.fire();
  const timedOut = await first;
  assert.equal(short.releases, 1);
  assert.equal(long.releases, 0);
  assert.deepEqual(
    calls.map(({ signal }) => signal.aborted),
    [false, true, false, false],
  );
  const expectedTimeout = {
    found: [{ source: "left", results: ["left"], more: false }, kept, empty],
    skipped: [
      {
        source: "shared",
        reason: "timeout",
        message: "Source search timed out.",
      },
      skipped[2],
      skipped[3],
    ],
  };
  assert.deepEqual(timedOut, expectedTimeout);

  right.resolve({ ok: true, results: ["right"] });
  recovery.resolve({ ok: true, results: ["fresh"], more: true });
  const recovered = await second;
  const expectedRecovery = {
    found: [
      kept,
      { source: "shared", results: ["fresh"], more: true },
      { source: "right", results: ["right"], more: false },
      empty,
    ],
    skipped: [skipped[0], skipped[2]],
  };
  assert.deepEqual(recovered, expectedRecovery);
  assert.equal(long.releases, 1);

  late.resolve({ ok: true, results: ["stale"] });
  await setImmediate();
  assert.deepEqual(timedOut, expectedTimeout);
  assert.deepEqual(recovered, expectedRecovery);
  assert.deepEqual(previous, original);
  assert.equal(short.releases, 1);
  assert.equal(long.releases, 1);
});
