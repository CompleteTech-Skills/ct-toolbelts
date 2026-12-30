import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

function manualTimer() {
  let callback;
  let cleared = 0;
  return {
    startTimer(next) {
      callback = next;
      return () => {
        cleared += 1;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      callback();
    },
    get cleared() {
      return cleared;
    },
  };
}

async function flushReactions() {
  await Promise.resolve();
}

for (const settlementOrder of ["source-first", "deadline-first"]) {
  test(`keeps the deadline boundary snapshot when ${settlementOrder}`, async () => {
    const boundary = deferred();
    const pending = deferred();
    const timer = manualTimer();
    const sources = [
      {
        source: "earlier-success",
        search: () => Promise.resolve({ ok: true, results: ["kept"] }),
      },
      {
        source: "completed-empty",
        search: () => Promise.resolve({ ok: true, results: [] }),
      },
      { source: "boundary", search: () => boundary.promise },
      { source: "pending", search: () => pending.promise },
    ];

    const resultPromise = searchAllSources(sources, "query", {
      timeLimitMs: 50,
      startTimer: timer.startTimer,
    });
    await flushReactions();

    if (settlementOrder === "source-first") {
      boundary.resolve({ ok: true, results: ["at-deadline"] });
      await flushReactions();
      timer.fire();
    } else {
      timer.fire();
      boundary.resolve({ ok: true, results: ["too-late"] });
    }

    const result = await resultPromise;
    assert.equal(timer.cleared, 1);

    const snapshot = structuredClone(result);
    boundary.resolve({ ok: true, results: ["late-boundary"] });
    pending.resolve({ ok: true, results: ["late-pending"] });
    await flushReactions();
    assert.deepEqual(result, snapshot);

    assert.deepEqual(result.found, [
      { source: "earlier-success", results: ["kept"], more: false },
      { source: "completed-empty", results: [], more: false },
      ...(settlementOrder === "source-first"
        ? [{ source: "boundary", results: ["at-deadline"], more: false }]
        : []),
    ]);
    assert.deepEqual(result.skipped, [
      ...(settlementOrder === "deadline-first"
        ? [
            {
              source: "boundary",
              reason: "timeout",
              message: "Source search timed out.",
            },
          ]
        : []),
      {
        source: "pending",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ]);

    const names = [
      ...result.found.map(({ source }) => source),
      ...result.skipped.map(({ source }) => source),
    ];
    assert.deepEqual(names.sort(), [
      "boundary",
      "completed-empty",
      "earlier-success",
      "pending",
    ]);
    assert.equal(new Set(names).size, sources.length);
  });
}
