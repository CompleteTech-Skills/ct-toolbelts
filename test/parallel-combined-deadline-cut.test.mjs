import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function manualTimer() {
  let callback;
  let elapsed = 0;
  let cleared = false;
  return {
    startTimer(next, ms) {
      assert.equal(ms, 100);
      callback = next;
      return () => {
        cleared = true;
      };
    },
    advance(ms) {
      elapsed += ms;
      if (elapsed >= 100 && !cleared) callback();
    },
    get cleared() {
      return cleared;
    },
  };
}

async function flushReplies() {
  await new Promise((resolve) => setImmediate(resolve));
}

function listing(source, extra = {}) {
  return {
    source,
    name: "release-helper",
    listingUrl: `https://${source}.example/release-helper`,
    repo: "github.com/team/release-tools",
    path: "skills/release-helper",
    scores: [],
    ...extra,
  };
}

async function runAtDeadline({ late }) {
  const slow = deferred();
  const timer = manualTimer();
  const sources = [
    {
      source: "catalog",
      search: async () => ({
        ok: true,
        results: [listing("catalog", { description: "Release tasks." })],
        more: true,
      }),
    },
    {
      source: "empty",
      search: async () => ({ ok: true, results: [], more: false }),
    },
    {
      source: "offline",
      search: async () => ({
        ok: false,
        kind: "offline",
        message: "ignored source message",
      }),
    },
    { source: "slow", search: () => slow.promise },
  ];

  const pending = searchAllSources(
    sources,
    { text: "release" },
    {
      timeLimitMs: 100,
      startTimer: timer.startTimer,
    },
  );
  await flushReplies();

  if (late) {
    timer.advance(100);
  } else {
    timer.advance(99);
    slow.resolve({
      ok: true,
      results: [
        listing("slow", {
          description: "Additional source details.",
          tasks: ["release", "publish"],
        }),
      ],
      more: true,
    });
    await flushReplies();
    timer.advance(1);
  }

  const result = combineSearchResults(await pending);
  assert.equal(timer.cleared, true);
  return { result, slow, timer };
}

test("combined search cuts off a late duplicate without changing attribution or pagination", async () => {
  const { result, slow } = await runAtDeadline({ late: true });
  const retained = structuredClone(result);

  assert.deepEqual(result.skipped, [
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
    },
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(result.moreSources, ["catalog"]);
  assert.equal(result.results.length, 1);
  assert.deepEqual(result.results[0].foundOn, ["catalog"]);
  assert.deepEqual(
    result.results[0].listings.map(({ source }) => source),
    ["catalog"],
  );

  slow.resolve({
    ok: true,
    results: [
      listing("slow", {
        description: "Additional source details.",
        tasks: ["release", "publish"],
      }),
    ],
    more: true,
  });
  await flushReplies();
  assert.deepEqual(result, retained);

  const inside = await runAtDeadline({ late: false });
  assert.deepEqual(inside.result.skipped, [
    {
      source: "offline",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.deepEqual(inside.result.moreSources, ["catalog", "slow"]);
  assert.equal(inside.result.results.length, 1);
  assert.deepEqual(inside.result.results[0].foundOn, ["catalog", "slow"]);
  assert.deepEqual(
    inside.result.results[0].listings.map(({ source }) => source),
    ["catalog", "slow"],
  );
  assert.deepEqual(
    inside.result.results[0].listings[1],
    listing("slow", {
      description: "Additional source details.",
      tasks: ["release", "publish"],
    }),
  );
});
