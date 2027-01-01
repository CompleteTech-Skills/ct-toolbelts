import test from "node:test";
import assert from "node:assert/strict";
import {
  copyConnectorSearchInput,
  searchAllSources,
} from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("isolates connector query copies across synchronous mutation, delayed read, and retry", async () => {
  const original = {
    text: "lint tools",
    owner: "example-org",
    limit: 10,
    page: 1,
  };
  let mutatorInput;
  const mutatorDone = deferred();
  const delayedSeen = [];

  const firstRun = await searchAllSources(
    [
      {
        source: "mutator",
        async search(input) {
          mutatorInput = input;
          const snapshot = { ...input };
          input.text = "hijacked query";
          input.owner = "other-org";
          input.limit = 50;
          input.page = 99;
          await Promise.resolve();
          mutatorDone.resolve();
          return { ok: true, results: [snapshot] };
        },
      },
      {
        source: "reader",
        async search(input) {
          await mutatorDone.promise;
          delayedSeen.push({ ...input });
          assert.notEqual(input, original);
          assert.notEqual(input, mutatorInput);
          return { ok: true, results: [{ ...input }] };
        },
      },
    ],
    original,
    {
      timeLimitMs: 1000,
      copyInput: copyConnectorSearchInput,
    },
  );

  assert.deepEqual(original, {
    text: "lint tools",
    owner: "example-org",
    limit: 10,
    page: 1,
  });
  assert.deepEqual(firstRun.skipped, []);
  assert.deepEqual(firstRun.found, [
    {
      source: "mutator",
      results: [
        { text: "lint tools", owner: "example-org", limit: 10, page: 1 },
      ],
      more: false,
    },
    {
      source: "reader",
      results: [
        { text: "lint tools", owner: "example-org", limit: 10, page: 1 },
      ],
      more: false,
    },
  ]);
  assert.deepEqual(delayedSeen, [
    { text: "lint tools", owner: "example-org", limit: 10, page: 1 },
  ]);

  // Late edits on the first connector's copy cannot change a retry.
  mutatorInput.text = "late mutation";
  mutatorInput.limit = 1;
  mutatorInput.page = 42;

  const retrySeen = [];
  const retryRun = await searchAllSources(
    [
      {
        source: "retry-reader",
        async search(input) {
          retrySeen.push({ ...input });
          assert.notEqual(input, original);
          return { ok: true, results: [{ ...input }] };
        },
      },
    ],
    original,
    {
      timeLimitMs: 1000,
      copyInput: copyConnectorSearchInput,
    },
  );

  assert.deepEqual(retryRun.skipped, []);
  assert.deepEqual(retrySeen, [
    { text: "lint tools", owner: "example-org", limit: 10, page: 1 },
  ]);
});

test("isolates a failed copy for one source and a timeout for another with siblings intact", async () => {
  const original = { text: "format docs", limit: 15, page: 2 };
  const stalled = deferred();
  let timerCallback;
  let timerCleared = false;
  let failedCopySearchCalled = false;
  let stalledSignal;
  let copyAttempts = 0;

  const resultPromise = searchAllSources(
    [
      {
        source: "first-ok",
        async search(input) {
          const snapshot = { ...input };
          input.text = "mutated-first";
          input.page = 7;
          input.limit = 3;
          return { ok: true, results: [snapshot], more: true };
        },
      },
      {
        source: "copy-fails",
        async search() {
          failedCopySearchCalled = true;
          return { ok: true, results: ["should-not-run"] };
        },
      },
      {
        source: "stalled",
        search(input, signal) {
          assert.deepEqual(input, original);
          stalledSignal = signal;
          return stalled.promise;
        },
      },
      {
        source: "last-ok",
        async search(input) {
          await Promise.resolve();
          return { ok: true, results: [{ ...input }] };
        },
      },
    ],
    original,
    {
      timeLimitMs: 25,
      copyInput(input) {
        copyAttempts += 1;
        if (copyAttempts === 2) {
          throw new Error("private copy failure detail");
        }
        return copyConnectorSearchInput(input);
      },
      startTimer(callback, ms) {
        assert.equal(ms, 25);
        timerCallback = callback;
        return () => {
          timerCleared = true;
        };
      },
    },
  );

  await Promise.resolve();
  await Promise.resolve();
  timerCallback();

  const result = await resultPromise;
  assert.equal(copyAttempts, 4);
  assert.equal(failedCopySearchCalled, false);
  assert.equal(stalledSignal.aborted, true);
  assert.equal(timerCleared, true);
  assert.deepEqual(original, { text: "format docs", limit: 15, page: 2 });
  assert.deepEqual(result.found, [
    {
      source: "first-ok",
      results: [{ text: "format docs", limit: 15, page: 2 }],
      more: true,
    },
    {
      source: "last-ok",
      results: [{ text: "format docs", limit: 15, page: 2 }],
      more: false,
    },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "copy-fails",
      reason: "error",
      message: "Source search failed.",
    },
    {
      source: "stalled",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
});

test("preserves generic searchAllSources behavior without copyInput and validates copyInput", async () => {
  const shared = { tag: "generic" };
  const received = [];
  const result = await searchAllSources(
    [
      {
        source: "a",
        async search(input) {
          received.push(input);
          return { ok: true, results: [input.tag] };
        },
      },
      {
        source: "b",
        async search(input) {
          received.push(input);
          return { ok: true, results: [input.tag] };
        },
      },
    ],
    shared,
    { timeLimitMs: 1000 },
  );

  assert.equal(received[0], shared);
  assert.equal(received[1], shared);
  assert.deepEqual(result.skipped, []);

  assert.throws(
    () =>
      searchAllSources(
        [
          {
            source: "a",
            async search() {
              return { ok: true, results: [] };
            },
          },
        ],
        shared,
        { timeLimitMs: 1000, copyInput: "not-a-function" },
      ),
    TypeError,
  );
});

test("copyConnectorSearchInput omits undefined optional fields and rejects invalid inputs", () => {
  const input = {
    text: "search",
    owner: undefined,
    limit: 20,
    page: undefined,
  };
  const copy = copyConnectorSearchInput(input);
  assert.notEqual(copy, input);
  assert.deepEqual(copy, { text: "search", limit: 20 });
  assert.equal("owner" in copy, false);
  assert.equal("page" in copy, false);

  assert.throws(() => copyConnectorSearchInput(null), TypeError);
  assert.throws(() => copyConnectorSearchInput({ text: 123 }), TypeError);
});
