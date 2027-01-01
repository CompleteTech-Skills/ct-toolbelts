import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function fakeClock() {
  let now = 0;
  const timers = new Map();
  return {
    startTimer(callback, ms) {
      timers.set(callback, now + ms);
      return () => timers.delete(callback);
    },
    advanceTo(time) {
      now = time;
      for (const [callback, deadline] of timers) {
        if (deadline <= now) {
          timers.delete(callback);
          callback();
        }
      }
    },
    deadlines: () => [...timers.values()],
  };
}

async function assertPending(result) {
  const pending = Symbol("pending");
  assert.equal(await Promise.race([result, pending]), pending);
}

function page(source, row, more = false) {
  return { source, results: [row], more };
}

const oldCatalog = page("catalog", "old catalog");
const oldArchive = page("archive", "old archive");
const newCatalog = page("catalog", "new catalog", true);
const newMirror = page("mirror", "new mirror");
const newSlow = page("slow", "new slow");
const offline = {
  source: "mirror",
  reason: "offline",
  message: "Source is offline.",
};
const limited = {
  source: "archive",
  reason: "limit-reached",
  message: "Source rate limit reached.",
};
const timeout = {
  source: "slow",
  reason: "timeout",
  message: "Source search timed out.",
};

const oldProgress = [
  { status: "found", ...oldCatalog },
  { status: "skipped", ...offline },
  { status: "found", ...oldArchive },
];
const newProgress = [
  { status: "found", ...newCatalog },
  { status: "skipped", ...limited },
  { status: "found", ...newMirror },
];

async function startOverlappingQueries() {
  const clock = fakeClock();
  const calls = new Map();
  const sources = ["catalog", "mirror", "archive", "slow"].map((source) => ({
    source,
    search(query, signal) {
      const reply = Promise.withResolvers();
      calls.get(query)[source] = { signal, resolve: reply.resolve };
      return reply.promise;
    },
  }));

  function start(query) {
    const caller = new AbortController();
    const events = [];
    const requests = {};
    calls.set(query, requests);
    const result = searchAllSources(sources, query, {
      timeLimitMs: 40,
      startTimer: clock.startTimer,
      signal: caller.signal,
      onSource: (outcome) => events.push(outcome),
    });
    return { caller, events, requests, result };
  }

  const older = start("older");
  clock.advanceTo(10);
  const newer = start("newer");
  assert.deepEqual(clock.deadlines(), [40, 50]);

  const first = older.requests;
  const second = newer.requests;
  const signals = [...Object.values(first), ...Object.values(second)].map(
    (request) => request.signal,
  );
  assert.equal(new Set(signals).size, 8);

  clock.advanceTo(20);
  first.catalog.resolve({ ok: true, results: ["old catalog"] });
  second.catalog.resolve({ ok: true, results: ["new catalog"], more: true });
  first.mirror.resolve({ ok: false, kind: "offline", message: "unreachable" });
  second.archive.resolve({ ok: false, kind: "limit-reached", message: "busy" });
  first.archive.resolve({ ok: true, results: ["old archive"] });
  second.mirror.resolve({ ok: true, results: ["new mirror"] });
  await Promise.resolve();

  clock.advanceTo(39);
  await assertPending(older.result);
  await assertPending(newer.result);
  assert.deepEqual(older.events, oldProgress);
  assert.deepEqual(newer.events, newProgress);
  for (const signal of signals) assert.equal(signal.aborted, false);
  return { clock, older, newer };
}

async function deliverOldPage({ clock, older, newer }, expectedOldEvents) {
  assert.deepEqual(clock.deadlines(), [50]);
  assert.deepEqual(older.events, expectedOldEvents);
  assert.deepEqual(newer.events, newProgress);
  assert.equal(older.requests.slow.signal.aborted, true);
  assert.equal(newer.caller.signal.aborted, false);
  for (const source of ["catalog", "mirror", "archive"]) {
    assert.equal(older.requests[source].signal.aborted, false);
    assert.equal(newer.requests[source].signal.aborted, false);
  }
  assert.equal(newer.requests.slow.signal.aborted, false);
  await assertPending(newer.result);

  // Ignore the abort while the same source still owes the newer query a page.
  clock.advanceTo(45);
  older.requests.slow.resolve({
    ok: true,
    results: ["old slow 1", "old slow 2"],
    more: true,
  });
  await Promise.resolve();
  assert.deepEqual(older.events, expectedOldEvents);
  assert.deepEqual(newer.events, newProgress);
  clock.advanceTo(49);
  await assertPending(newer.result);
  assert.equal(newer.requests.slow.signal.aborted, false);
}

test("an older deadline and late rows leave the newer query free to finish", async () => {
  const pair = await startOverlappingQueries();
  const { clock, older, newer } = pair;
  clock.advanceTo(40);
  const result = await older.result;
  const expected = {
    found: [oldCatalog, oldArchive],
    skipped: [offline, timeout],
  };
  const events = [...oldProgress, { status: "skipped", ...timeout }];
  assert.deepEqual(result, expected);

  await deliverOldPage(pair, events);
  newer.requests.slow.resolve({ ok: true, results: ["new slow"] });
  assert.deepEqual(await newer.result, {
    found: [newCatalog, newMirror, newSlow],
    skipped: [limited],
  });
  assert.deepEqual(newer.events, [
    ...newProgress,
    { status: "found", ...newSlow },
  ]);
  assert.equal(newer.requests.slow.signal.aborted, false);
  assert.deepEqual(clock.deadlines(), []);
  assert.deepEqual(result, expected);
  assert.deepEqual(older.events, events);
});

test("cancelling the older query leaves the newer query its full deadline", async () => {
  const pair = await startOverlappingQueries();
  const { clock, older, newer } = pair;
  const reason = new Error("older query cancelled");
  older.caller.abort(reason);
  await assert.rejects(older.result, (error) => error === reason);
  assert.equal(older.requests.slow.signal.reason, reason);

  await deliverOldPage(pair, oldProgress);
  clock.advanceTo(50);
  const result = await newer.result;
  const expected = {
    found: [newCatalog, newMirror],
    skipped: [limited, timeout],
  };
  const events = [...newProgress, { status: "skipped", ...timeout }];
  assert.deepEqual(result, expected);
  assert.deepEqual(newer.events, events);
  assert.equal(newer.requests.slow.signal.aborted, true);
  assert.notEqual(newer.requests.slow.signal.reason, reason);
  assert.deepEqual(clock.deadlines(), []);

  newer.requests.slow.resolve({ ok: true, results: ["too late"] });
  await Promise.resolve();
  assert.deepEqual(result, expected);
  assert.deepEqual(newer.events, events);
  assert.deepEqual(older.events, oldProgress);
});
