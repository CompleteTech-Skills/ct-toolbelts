import assert from "node:assert/strict";
import test from "node:test";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

test("joined callers can retry an uncloneable page without revisiting a skipped source", async () => {
  const pages = [];
  const neighborPages = [];
  const deadlines = [];
  let failCopy = true;
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "paged",
        async search({ page }) {
          pages.push(page);
          const value = page === 3 && failCopy ? Symbol("uncopyable") : page;
          return { ok: true, results: [{ value }], more: page < 3 };
        },
      },
      {
        source: "limited",
        async search({ page }) {
          neighborPages.push(page);
          return page === 1
            ? { ok: true, results: [{ value: 10 }], more: true }
            : {
                ok: false,
                kind: "limit-reached",
                message: "wait",
                retryAt: 4200,
              };
        },
      },
    ],
    { text: "query" },
    {
      timeLimitMs: 100,
      startTimer(_callback, ms) {
        deadlines.push(ms);
        return () => {};
      },
    },
  );
  const prior = await lifecycle.next();
  const saved = lifecycle.snapshot();
  const skipped = [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 4200,
    },
  ];
  prior.found[0].results[0].value = 99;
  prior.progress[0].page = 99;
  prior.skipped[0].reason = "offline";

  const first = lifecycle.next({ timeLimitMs: 25 });
  const peer = lifecycle.next({ timeLimitMs: 50 });
  assert.strictEqual(peer, first);
  const [a, b] = await Promise.allSettled([first, peer]);
  assert.equal(a.status, "rejected");
  assert.equal(a.reason.name, "DataCloneError");
  assert.equal(b.status, "rejected");
  assert.strictEqual(b.reason, a.reason);

  assert.deepEqual(pages, [1, 2, 3]);
  assert.deepEqual(lifecycle.snapshot(), saved);
  assert.equal(saved.round, 2);
  assert.deepEqual(
    saved.progress.map(({ page }) => page),
    [2, 1],
  );
  assert.deepEqual(saved.found[0].results, [{ value: 1 }, { value: 2 }]);
  assert.deepEqual(saved.skipped, skipped);
  assert.equal(lifecycle.hasMore, true);
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), { limited: true });

  failCopy = false;
  const retry = lifecycle.next();
  assert.notStrictEqual(retry, first);
  assert.strictEqual(lifecycle.next(), retry);
  const recovered = await retry;
  assert.equal(recovered.round, 3);
  assert.equal(recovered.hasMore, false);
  assert.deepEqual(
    recovered.progress.map(({ page }) => page),
    [3, 1],
  );
  assert.deepEqual(recovered.found[0].results, [
    { value: 1 },
    { value: 2 },
    { value: 3 },
  ]);
  assert.deepEqual(recovered.skipped, skipped);
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), { limited: true });
  assert.deepEqual(lifecycle.snapshot(), recovered);
  assert.deepEqual(
    saved.progress.map(({ page }) => page),
    [2, 1],
  );
  assert.deepEqual(pages, [1, 2, 3, 3]);
  assert.deepEqual(neighborPages, [1, 2]);
  assert.deepEqual(deadlines, [100, 100, 25, 100]);
});

test("a failure copying progress for the caller leaves the whole round unpublished", async (t) => {
  const pages = [];
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "paged",
        async search({ page }) {
          pages.push(page);
          return { ok: true, results: [page], more: page === 1 };
        },
      },
    ],
    { text: "query" },
    { timeLimitMs: 100 },
  );
  const before = lifecycle.snapshot();
  const failure = new Error("could not copy progress");
  const clone = globalThis.structuredClone;
  // Only the presentation snapshot copies the entire progress array.
  const copy = t.mock.method(globalThis, "structuredClone", (value) => {
    if (Array.isArray(value) && value[0]?.page === 2) throw failure;
    return clone(value);
  });
  await assert.rejects(lifecycle.next(), (error) => error === failure);
  copy.mock.restore();

  assert.deepEqual(lifecycle.snapshot(), before);
  assert.equal(lifecycle.hasMore, true);
  const retry = await lifecycle.next();
  assert.equal(retry.round, 2);
  assert.deepEqual(retry.found[0].results, [1, 2]);
  assert.deepEqual(pages, [1, 2, 2]);
});
