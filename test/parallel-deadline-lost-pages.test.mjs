import test from "node:test";
import assert from "node:assert/strict";
import { compareLostSourcePages } from "../packages/core/src/parallel-deadline-lost-pages.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fakeDeadline() {
  let fire;
  return {
    startTimer(callback) {
      fire = callback;
      return () => {};
    },
    expire() {
      fire();
    },
  };
}

test("compares simultaneous timeouts at different depths and keeps peers separate", async () => {
  const shallow = deferred();
  const deep = deferred();
  const deadline = fakeDeadline();
  const previous = {
    progress: [
      { source: "shallow", page: 1, results: ["s1", "s2"], more: true },
      { source: "deep", page: 4, results: ["d1"], more: true },
      { source: "peer", page: 2, results: ["p1"], more: true },
      { source: "done", page: 5, results: ["x1"], more: false },
    ],
    skipped: [],
  };
  const pending = continueSourcePages(
    [
      { source: "shallow", search: () => shallow.promise },
      { source: "deep", search: () => deep.promise },
      {
        source: "peer",
        async search() {
          return { ok: true, results: ["p2"], more: true };
        },
      },
      {
        source: "done",
        async search() {
          throw new Error("completed sources must not be requested");
        },
      },
    ],
    { text: "q" },
    previous,
    { timeLimitMs: 20, startTimer: deadline.startTimer },
  );
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  deadline.expire();
  const next = await pending;
  const report = compareLostSourcePages(previous, next);

  assert.deepEqual(report.skipped, [
    {
      source: "deep",
      reason: "timeout",
      lastSuccessfulPage: 4,
      availableRows: 1,
      moreAdvertised: true,
      answered: true,
    },
    {
      source: "shallow",
      reason: "timeout",
      lastSuccessfulPage: 1,
      availableRows: 2,
      moreAdvertised: true,
      answered: true,
    },
  ]);
  assert.deepEqual(report.successfulPeers, [
    { source: "peer", page: 3, availableRows: 2, more: true },
  ]);
  assert.deepEqual(report.completedSources, [
    { source: "done", page: 5, availableRows: 1 },
  ]);

  const repeated = await continueSourcePages(
    [
      { source: "shallow", search: () => assert.fail("already skipped") },
      { source: "deep", search: () => assert.fail("already skipped") },
      {
        source: "peer",
        async search() {
          return { ok: true, results: ["p3"], more: true };
        },
      },
      { source: "done", search: () => assert.fail("completed") },
    ],
    { text: "q" },
    next,
    { timeLimitMs: 20 },
  );
  assert.deepEqual(
    compareLostSourcePages(next, repeated).skipped.map(
      ({ source, moreAdvertised }) => [source, moreAdvertised],
    ),
    [
      ["deep", true],
      ["shallow", true],
    ],
  );
  shallow.resolve({ ok: true, results: ["late"], more: false });
  deep.resolve({ ok: true, results: ["late"], more: false });
  await Promise.resolve();
  assert.deepEqual(compareLostSourcePages(previous, next), report);
});

test("distinguishes a source that never answered from an empty successful page with more", async () => {
  const emptyThenLate = deferred();
  const deadline = fakeDeadline();
  const previous = {
    progress: [{ source: "empty", page: 1, results: [], more: true }],
    skipped: [{ source: "never", reason: "timeout", message: "timed out" }],
  };
  const pending = continueSourcePages(
    [{ source: "empty", search: () => emptyThenLate.promise }],
    { text: "q" },
    previous,
    { timeLimitMs: 20, startTimer: deadline.startTimer },
  );
  deadline.expire();
  const next = await pending;
  const report = compareLostSourcePages(previous, next);

  assert.deepEqual(report.skipped, [
    {
      source: "empty",
      reason: "timeout",
      lastSuccessfulPage: 1,
      availableRows: 0,
      moreAdvertised: true,
      answered: true,
    },
    {
      source: "never",
      reason: "timeout",
      lastSuccessfulPage: null,
      availableRows: 0,
      moreAdvertised: false,
      answered: false,
    },
  ]);
  emptyThenLate.resolve({ ok: true, results: ["too late"], more: false });
  await Promise.resolve();
  assert.deepEqual(compareLostSourcePages(previous, next), report);
});

test("counts an empty page as successful progress and excludes it from skipped", async () => {
  const previous = {
    progress: [{ source: "empty", page: 1, results: ["old"], more: true }],
    skipped: [],
  };
  const next = await continueSourcePages(
    [
      {
        source: "empty",
        async search() {
          return { ok: true, results: [], more: true };
        },
      },
    ],
    { text: "q" },
    previous,
    { timeLimitMs: 20 },
  );
  const report = compareLostSourcePages(previous, next);
  assert.deepEqual(report.skipped, []);
  assert.deepEqual(report.successfulPeers, [
    { source: "empty", page: 2, availableRows: 1, more: true },
  ]);
  assert.deepEqual(report.completedSources, []);
});

test("reports a successful retry as completion after a skipped attempt", () => {
  const previous = {
    progress: [{ source: "retry", page: 2, results: ["r1"], more: true }],
    skipped: [{ source: "retry", reason: "timeout", message: "timed out" }],
  };
  const next = {
    found: [{ source: "retry", results: ["r1", "r2"], more: false }],
    skipped: [],
    progress: [
      { source: "retry", page: 3, results: ["r1", "r2"], more: false },
    ],
  };
  const report = compareLostSourcePages(previous, next);
  assert.deepEqual(report.skipped, []);
  assert.deepEqual(report.successfulPeers, []);
  assert.deepEqual(report.completedSources, [
    { source: "retry", page: 3, availableRows: 2 },
  ]);
});
