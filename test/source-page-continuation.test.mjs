import test from "node:test";
import assert from "node:assert/strict";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("fetches only continuing sources, advances uneven pages, and keeps order", async () => {
  const calls = [];
  const pages = {
    alpha: [
      { ok: true, results: ["a1"], more: true },
      { ok: true, results: ["a2"], more: true },
      { ok: true, results: ["a3"], more: false },
    ],
    beta: [
      { ok: true, results: [], more: true },
      { ok: true, results: ["b2"], more: false },
    ],
    done: [{ ok: true, results: ["d1"], more: false }],
    gamma: [
      { ok: true, results: ["g1"], more: true },
      { ok: true, results: ["g2"], more: true },
      { ok: true, results: ["g3"], more: true },
      { ok: true, results: ["g4"], more: false },
    ],
  };
  const sources = Object.entries(pages).map(([source, answers]) => ({
    source,
    async search(input) {
      calls.push([source, input.text, input.owner, input.limit, input.page]);
      return (
        answers[input.page - 2] ?? {
          ok: false,
          kind: "bad-response",
          message: "bad",
        }
      );
    },
  }));
  const originalInput = { text: "query", owner: "alice", limit: 7, page: 99 };
  let state = {
    progress: [
      { source: "alpha", page: 1, results: ["a0"], more: true },
      { source: "beta", page: 1, results: ["b0"], more: true },
      { source: "done", page: 1, results: ["d0"], more: false },
      { source: "gamma", page: 1, results: ["g0"], more: true },
    ],
    skipped: [],
  };
  const snapshots = [];
  for (let round = 0; round < 4; round += 1) {
    state = await continueSourcePages(sources, originalInput, state, {
      timeLimitMs: 100,
    });
    snapshots.push(
      state.progress.map(({ source, page, more }) => [source, page, more]),
    );
  }
  assert.deepEqual(calls, [
    ["alpha", "query", "alice", 7, 2],
    ["beta", "query", "alice", 7, 2],
    ["gamma", "query", "alice", 7, 2],
    ["alpha", "query", "alice", 7, 3],
    ["beta", "query", "alice", 7, 3],
    ["gamma", "query", "alice", 7, 3],
    ["alpha", "query", "alice", 7, 4],
    ["gamma", "query", "alice", 7, 4],
    ["gamma", "query", "alice", 7, 5],
  ]);
  assert.deepEqual(snapshots.at(-1), [
    ["alpha", 4, false],
    ["beta", 3, false],
    ["done", 1, false],
    ["gamma", 5, false],
  ]);
  assert.deepEqual(state.found, [
    { source: "alpha", results: ["a0", "a1", "a2", "a3"], more: false },
    { source: "beta", results: ["b0", "b2"], more: false },
    { source: "done", results: ["d0"], more: false },
    { source: "gamma", results: ["g0", "g1", "g2", "g3", "g4"], more: false },
  ]);
  assert.deepEqual(state.skipped, []);
});

test("keeps earlier successes and reports timeout/failure; ignores late replies", async () => {
  const late = deferred();
  const fail = deferred();
  const controllers = new Map();
  let timer;
  const sources = [
    {
      source: "slow",
      search(_input, signal) {
        controllers.set("slow", signal);
        return late.promise;
      },
    },
    {
      source: "broken",
      search(_input, signal) {
        controllers.set("broken", signal);
        return fail.promise;
      },
    },
  ];
  const prior = {
    progress: [
      { source: "slow", page: 2, results: ["s1", "s2"], more: true },
      { source: "broken", page: 4, results: ["b1"], more: true },
    ],
    skipped: [
      { source: "old", reason: "offline", message: "Source is offline." },
    ],
  };
  const pending = continueSourcePages(sources, { text: "q" }, prior, {
    timeLimitMs: 10,
    startTimer(callback) {
      timer = callback;
      return () => {};
    },
  });
  timer();
  const result = await pending;
  assert.equal(controllers.get("slow").aborted, true);
  assert.equal(controllers.get("broken").aborted, true);
  assert.deepEqual(result.found, [
    { source: "slow", results: ["s1", "s2"], more: false },
    { source: "broken", results: ["b1"], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    { source: "old", reason: "offline", message: "Source is offline." },
    { source: "slow", reason: "timeout", message: "Source search timed out." },
    {
      source: "broken",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.deepEqual(
    result.progress.map(({ source, page, more }) => [source, page, more]),
    [
      ["slow", 2, false],
      ["broken", 4, false],
    ],
  );
  late.resolve({ ok: true, results: ["too late"], more: true });
  fail.resolve({ ok: false, kind: "offline", message: "private source text" });
  await Promise.resolve();
  assert.deepEqual(result.found[0].results, ["s1", "s2"]);
});

test("caller cancellation aborts active page requests and rejects", async () => {
  const controller = new AbortController();
  const pendingSearch = deferred();
  let sourceSignal;
  const reason = new Error("cancelled");
  const result = continueSourcePages(
    [
      {
        source: "active",
        search(_input, signal) {
          sourceSignal = signal;
          return pendingSearch.promise;
        },
      },
    ],
    { text: "q" },
    {
      progress: [{ source: "active", page: 1, results: [], more: true }],
      skipped: [],
    },
    { timeLimitMs: 50, signal: controller.signal },
  );
  controller.abort(reason);
  await assert.rejects(result, (error) => error === reason);
  assert.equal(sourceSignal.aborted, true);
  pendingSearch.resolve({ ok: true, results: [], more: false });
});

test("a later page failure preserves successes and the source failure reason", async () => {
  const result = await continueSourcePages(
    [
      {
        source: "keeps-going",
        async search() {
          return { ok: true, results: ["second"], more: false };
        },
      },
      {
        source: "goes-offline",
        async search() {
          return {
            ok: false,
            kind: "offline",
            message: "connector-specific detail is normalized",
          };
        },
      },
    ],
    { text: "query", limit: 4 },
    {
      progress: [
        { source: "keeps-going", page: 1, results: ["first"], more: true },
        { source: "goes-offline", page: 3, results: ["prior"], more: true },
      ],
      skipped: [
        {
          source: "already-skipped",
          reason: "sign-in-needed",
          message: "Source requires sign-in.",
        },
      ],
    },
    { timeLimitMs: 100 },
  );
  assert.deepEqual(result.found, [
    { source: "keeps-going", results: ["first", "second"], more: false },
    { source: "goes-offline", results: ["prior"], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "already-skipped",
      reason: "sign-in-needed",
      message: "Source requires sign-in.",
    },
    {
      source: "goes-offline",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
});
