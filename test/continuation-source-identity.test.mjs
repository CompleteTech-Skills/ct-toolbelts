import test from "node:test";
import assert from "node:assert/strict";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const emptyState = (progress) => ({ progress, skipped: [] });

test("rejects duplicate source names before searching, whether active or inactive", async () => {
  for (const more of [true, false]) {
    let calls = 0;
    const sources = ["duplicate", "duplicate"].map((source) => ({
      source,
      async search() {
        calls += 1;
        return { ok: true, results: [], more: false };
      },
    }));

    await assert.rejects(
      continueSourcePages(
        sources,
        { text: "query" },
        emptyState([
          { source: "duplicate", page: 1, results: ["prior"], more },
        ]),
        { timeLimitMs: 10 },
      ),
      { name: "RangeError", message: "source names must be unique" },
    );
    assert.equal(calls, 0);
  }
});

test("rejects unrepresentable next page and invalid progress before any source call", async () => {
  let calls = 0;
  const sources = [
    {
      source: "active",
      async search() {
        calls += 1;
        return { ok: true, results: [], more: false };
      },
    },
    {
      source: "other",
      async search() {
        calls += 1;
        return { ok: true, results: [], more: false };
      },
    },
  ];

  for (const progress of [
    [
      {
        source: "active",
        page: Number.MAX_SAFE_INTEGER,
        results: [],
        more: true,
      },
    ],
    [{ source: "active", page: 0, results: [], more: true }],
    [
      { source: "active", page: 1, results: [], more: true },
      { source: "active", page: 2, results: [], more: false },
    ],
  ]) {
    await assert.rejects(
      continueSourcePages(sources, { text: "query" }, emptyState(progress), {
        timeLimitMs: 10,
      }),
      { name: "RangeError" },
    );
    assert.equal(calls, 0);
  }
});

test("accepts the largest safe page when there are no more results", async () => {
  let calls = 0;
  const result = await continueSourcePages(
    [
      {
        source: "finished",
        async search() {
          calls += 1;
          return { ok: true, results: [], more: false };
        },
      },
    ],
    { text: "query" },
    emptyState([
      {
        source: "finished",
        page: Number.MAX_SAFE_INTEGER,
        results: ["kept"],
        more: false,
      },
    ]),
    { timeLimitMs: 10 },
  );

  assert.equal(calls, 0);
  assert.deepEqual(result.progress, [
    {
      source: "finished",
      page: Number.MAX_SAFE_INTEGER,
      results: ["kept"],
      more: false,
    },
  ]);
});

test("a timed out later page leaves earlier results unchanged", async () => {
  let timeout;
  let calls = 0;
  const pending = continueSourcePages(
    [
      {
        source: "continuing",
        search(input) {
          calls += 1;
          assert.equal(input.page, 5);
          return new Promise(() => {});
        },
      },
    ],
    { text: "query" },
    emptyState([
      {
        source: "continuing",
        page: 4,
        results: ["first", "second"],
        more: true,
      },
    ]),
    {
      timeLimitMs: 10,
      startTimer(callback) {
        timeout = callback;
        return () => {};
      },
    },
  );

  timeout();
  const result = await pending;
  assert.equal(calls, 1);
  assert.deepEqual(result.found, [
    { source: "continuing", results: ["first", "second"], more: false },
  ]);
  assert.deepEqual(result.progress, [
    {
      source: "continuing",
      page: 4,
      results: ["first", "second"],
      more: false,
    },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "continuing",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
});
