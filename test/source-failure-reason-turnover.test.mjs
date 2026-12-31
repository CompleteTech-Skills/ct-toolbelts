import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  compareSearchRetries,
  searchRetryTurnoverSection,
} from "../packages/picker/src/source-failure-reason-turnover.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function timerHarness() {
  let fire;
  let cleared = false;
  return {
    startTimer(callback) {
      fire = callback;
      return () => {
        cleared = true;
      };
    },
    expire() {
      assert.equal(typeof fire, "function");
      fire();
    },
    get cleared() {
      return cleared;
    },
  };
}

function failed(source, reason, message) {
  return { source, reason, message };
}

async function timedOut(sourceNames) {
  const timer = timerHarness();
  let calls = 0;
  const pending = searchAllSources(
    sourceNames.map((source) => ({
      source,
      search() {
        calls += 1;
        return new Promise(() => {});
      },
    })),
    { text: "same query" },
    { timeLimitMs: 10, startTimer: timer.startTimer },
  );
  assert.equal(calls, sourceNames.length);
  timer.expire();
  const result = await pending;
  assert.equal(timer.cleared, true);
  return result;
}

test("shows a timeout changing to quota exhaustion with both explanations", async () => {
  const previous = await timedOut(["alpha"]);
  const latest = await searchAllSources(
    [
      {
        source: "alpha",
        async search() {
          return { ok: false, kind: "limit-reached", message: "ignored" };
        },
      },
    ],
    { text: "same query" },
    { timeLimitMs: 10 },
  );
  const comparison = compareSearchRetries(
    { query: "same query", result: previous },
    { query: "same query", result: latest },
  );

  assert.deepEqual(comparison.changedReasons, [
    {
      source: "alpha",
      previous: failed("alpha", "timeout", "Source search timed out."),
      latest: failed("alpha", "limit-reached", "Source rate limit reached."),
    },
  ]);
  assert.match(
    renderNodes([searchRetryTurnoverSection(comparison)]),
    /Timed out.*Rate limit reached/,
  );
});

test("matches independent recoveries by source even when completion order changes", async () => {
  const previous = {
    found: [],
    skipped: [
      failed("alpha", "offline", "alpha offline"),
      failed("beta", "timeout", "beta slow"),
    ],
  };
  let releaseAlpha;
  let releaseBeta;
  const alphaGate = new Promise((resolve) => {
    releaseAlpha = resolve;
  });
  const betaGate = new Promise((resolve) => {
    releaseBeta = resolve;
  });
  const pending = searchAllSources(
    [
      {
        source: "alpha",
        async search() {
          await alphaGate;
          return { ok: true, results: [{ id: 1 }] };
        },
      },
      {
        source: "beta",
        async search() {
          await betaGate;
          return { ok: true, results: [] };
        },
      },
    ],
    { text: "same query" },
    { timeLimitMs: 1_000 },
  );
  releaseBeta();
  await new Promise((resolve) => setImmediate(resolve));
  releaseAlpha();
  const latest = await pending;
  const comparison = compareSearchRetries(
    { query: "same query", result: previous },
    { query: "same query", result: latest },
  );

  assert.deepEqual(comparison.recovered, [
    {
      source: "alpha",
      previous: failed("alpha", "offline", "alpha offline"),
      results: 1,
    },
    {
      source: "beta",
      previous: failed("beta", "timeout", "beta slow"),
      results: 0,
    },
  ]);
});

test("retains unchanged failures and distinguishes an absent source from an empty success", () => {
  const comparison = compareSearchRetries(
    {
      query: "same query",
      result: {
        found: [],
        skipped: [
          failed("alpha", "offline", "first detail"),
          failed("beta", "timeout", "old timeout"),
        ],
      },
    },
    {
      query: "same query",
      result: {
        found: [{ source: "beta", results: [], more: false }],
        skipped: [failed("alpha", "offline", "latest detail")],
      },
    },
  );

  assert.deepEqual(comparison.unchangedFailures, [
    {
      source: "alpha",
      previous: failed("alpha", "offline", "first detail"),
      latest: failed("alpha", "offline", "latest detail"),
    },
  ]);
  assert.deepEqual(comparison.recovered, [
    {
      source: "beta",
      previous: failed("beta", "timeout", "old timeout"),
      results: 0,
    },
  ]);
  assert.equal(comparison.notReturned.length, 0);
});

test("does not call different queries comparable and records a missing retry source", () => {
  const comparison = compareSearchRetries(
    {
      query: "first",
      result: { found: [], skipped: [failed("alpha", "offline", "offline")] },
    },
    { query: "second", result: { found: [], skipped: [] } },
  );
  assert.equal(comparison.comparable, false);
  assert.equal(searchRetryTurnoverSection(comparison), null);

  const sameQuery = compareSearchRetries(
    {
      query: "first",
      result: { found: [], skipped: [failed("alpha", "offline", "offline")] },
    },
    { query: "first", result: { found: [], skipped: [] } },
  );
  assert.deepEqual(sameQuery.notReturned, [
    { source: "alpha", previous: failed("alpha", "offline", "offline") },
  ]);

  const newlySkipped = compareSearchRetries(
    { query: "first", result: { found: [], skipped: [] } },
    {
      query: "first",
      result: {
        found: [],
        skipped: [failed("gamma", "offline", "connection lost")],
      },
    },
  );
  assert.deepEqual(newlySkipped.newlySkipped, [
    failed("gamma", "offline", "connection lost"),
  ]);
  assert.match(
    renderNodes([searchRetryTurnoverSection(newlySkipped)]),
    /Newly skipped sources/,
  );
});
