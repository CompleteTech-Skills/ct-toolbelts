import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { retrySkippedSources } from "../packages/core/src/parallel-search-progressive-retry.ts";
import { compareSearchRetries } from "../packages/core/src/search-retry-comparison.ts";

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    scores: [],
  };
}

const fast = { source: "fast", results: [listing("fast", "kept")], more: true };
const offline = {
  source: "unavailable",
  reason: "offline",
  message: "Source is offline.",
};
const timeout = {
  source: "late",
  reason: "timeout",
  message: "Source search timed out.",
};

async function exerciseRetry(order, stale, empty) {
  const old = Promise.withResolvers();
  const fresh = Promise.withResolvers();
  const calls = [];
  const signals = [];
  const sources = [
    {
      source: "fast",
      async search() {
        calls.push("fast");
        return { ok: true, results: [listing("fast", "kept")], more: true };
      },
    },
    {
      source: "unavailable",
      async search() {
        calls.push("unavailable");
        return { ok: false, kind: "offline", message: "unreachable" };
      },
    },
    {
      source: "late",
      search(_input, signal) {
        calls.push("late");
        signals.push(signal);
        // The first request ignores cancellation and can still deliver a response.
        return signals.length === 1 ? old.promise : fresh.promise;
      },
    },
  ];

  let deadline;
  const options = {
    timeLimitMs: 25,
    startTimer(callback, ms) {
      assert.equal(ms, 25);
      deadline = callback;
      return () => {
        deadline = undefined;
      };
    },
  };
  const input = { text: "check site" };
  const progress = [];
  const first = searchAllSources(sources, input, {
    ...options,
    onSource: (outcome) => progress.push(outcome),
  });
  await setImmediate();
  assert.deepEqual(calls, ["fast", "unavailable", "late"]);
  const early = [
    { status: "found", ...fast },
    { status: "skipped", ...offline },
  ];
  assert.deepEqual(progress, early);
  deadline();
  const initial = await first;
  assert.equal(deadline, undefined);
  assert.equal(signals[0].aborted, true);

  function checkInitial() {
    assert.deepEqual(initial, {
      found: [fast],
      skipped: [offline, timeout],
    });
    assert.deepEqual(progress, [...early, { status: "skipped", ...timeout }]);
  }
  checkInitial();

  const retry = retrySkippedSources(sources, input, initial, ["late"], options);
  function checkPending() {
    checkInitial();
    assert.deepEqual(calls, ["fast", "unavailable", "late", "late"]);
    assert.equal(typeof deadline, "function");
    assert.equal(signals[1].aborted, false);
  }
  checkPending();

  async function settleOld() {
    if (stale === "rejection") {
      old.reject(new Error("late failure"));
    } else {
      old.resolve({
        ok: true,
        results: [listing("late", "stale")],
        more: true,
      });
    }
    await setImmediate();
  }

  if (order === "before") {
    await settleOld();
    checkPending();
  }

  const results = empty
    ? []
    : [listing("late", "fresh"), listing("late", "second")];
  fresh.resolve({
    ok: true,
    results: structuredClone(results),
    more: false,
  });
  const recovered = await retry;
  assert.equal(deadline, undefined);
  const changes = compareSearchRetries(initial, recovered);

  function checkRecovery() {
    checkInitial();
    assert.deepEqual(recovered, {
      found: [fast, { source: "late", results, more: false }],
      skipped: [offline],
    });
    assert.deepEqual(changes, {
      newlyResponding: ["late"],
      continuedFailures: [
        { source: "unavailable", previous: offline, current: offline },
      ],
      newlySkipped: [],
      absent: [],
    });
    assert.deepEqual(calls, ["fast", "unavailable", "late", "late"]);
  }
  checkRecovery();
  if (order === "after") {
    await settleOld();
    checkRecovery();
  }
}

for (const order of ["before", "after"]) {
  for (const { stale, empty } of [
    { stale: "success", empty: false },
    { stale: "success", empty: true },
    { stale: "rejection", empty: false },
  ]) {
    test(`late ${stale} from the timed-out search arrives ${order} the retry returns ${empty ? "no listings" : "fresh listings"}`, () =>
      exerciseRetry(order, stale, empty));
  }
}
