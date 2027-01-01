import assert from "node:assert/strict";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function controlledTimer() {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      timers.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fire(index) {
      const timer = timers[index];
      assert.ok(timer, `expected timer ${index}`);
      timer.callback();
    },
  };
}

function memoryFile() {
  let contents;
  return {
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    scores: [],
  };
}

async function flushMicrotasks(turns = 12) {
  for (let index = 0; index < turns; index += 1) await Promise.resolve();
}

for (const settlement of ["rejection", "late success"]) {
  test(`stalled cached request rejoin respects both deadlines before ${settlement}`, async () => {
    const cache = createSearchCache({
      file: memoryFile(),
      now: () => Date.UTC(2026, 11, 31, 12),
    });
    const input = { text: "same in-memory query" };
    const upstream = deferred();
    let connectorCalls = 0;
    const cached = createCachedSourceSearch(
      {
        source: "stalled-cache",
        search() {
          connectorCalls += 1;
          if (connectorCalls === 1) return upstream.promise;
          return Promise.resolve({
            ok: true,
            results: [listing("stalled-cache", "retry-result")],
            more: false,
            dropped: 0,
          });
        },
      },
      cache,
      { saveToDisk: false, keepMs: 60_000 },
    );

    function fastSource(name) {
      return {
        source: name,
        async search() {
          return {
            ok: true,
            results: [listing(name, `${name}-result`)],
            more: false,
          };
        },
      };
    }

    const timer = controlledTimer();
    const options = {
      timeLimitMs: 40,
      startTimer: timer.startTimer,
    };
    const firstPending = searchAllSources(
      [cached, fastSource("fast-first")],
      input,
      options,
    );
    await flushMicrotasks();
    assert.equal(connectorCalls, 1);
    assert.equal(timer.timers[0].ms, 40);
    timer.fire(0);
    const first = await firstPending;
    assert.deepEqual(first, {
      found: [
        {
          source: "fast-first",
          results: [listing("fast-first", "fast-first-result")],
          more: false,
        },
      ],
      skipped: [
        {
          source: "stalled-cache",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    });
    assert.equal(timer.timers[0].cleared, true);

    const secondPending = searchAllSources(
      [cached, fastSource("fast-second")],
      input,
      options,
    );
    await flushMicrotasks();
    assert.equal(
      connectorCalls,
      1,
      "the rejoin must still be waiting upstream",
    );
    timer.fire(1);
    const second = await secondPending;
    assert.deepEqual(second, {
      found: [
        {
          source: "fast-second",
          results: [listing("fast-second", "fast-second-result")],
          more: false,
        },
      ],
      skipped: [
        {
          source: "stalled-cache",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ],
    });
    assert.equal(timer.timers[1].cleared, true);

    if (settlement === "rejection") {
      upstream.reject(new Error("synthetic connector rejection"));
    } else {
      upstream.resolve({
        ok: true,
        results: [listing("stalled-cache", "late-result")],
        more: false,
        dropped: 0,
      });
    }
    await flushMicrotasks();

    const thirdPending = searchAllSources(
      [cached, fastSource("fast-third")],
      input,
      options,
    );
    await flushMicrotasks();
    if (settlement === "rejection") {
      assert.equal(
        connectorCalls,
        2,
        "rejection must permit a fresh connector call",
      );
    } else {
      assert.equal(
        connectorCalls,
        1,
        "late success should be available from cache",
      );
    }
    const third = await thirdPending;
    assert.deepEqual(third, {
      found: [
        {
          source: "stalled-cache",
          results: [
            listing(
              "stalled-cache",
              settlement === "late success" ? "late-result" : "retry-result",
            ),
          ],
          more: false,
        },
        {
          source: "fast-third",
          results: [listing("fast-third", "fast-third-result")],
          more: false,
        },
      ],
      skipped: [],
    });
    assert.equal(timer.timers[2].cleared, true);
  });
}
