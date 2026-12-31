import test from "node:test";
import assert from "node:assert/strict";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("joined next callers share one advance and read isolated snapshot data", async () => {
  const pageTwo = deferred();
  const calls = [];
  const sources = [
    {
      source: "finished",
      async search(input) {
        calls.push(["finished", input.page]);
        return {
          ok: true,
          results: [{ listing: { name: "done" } }],
          more: false,
        };
      },
    },
    {
      source: "broken",
      search(input) {
        calls.push(["broken", input.page]);
        if (input.page === 1) {
          return Promise.resolve({ ok: true, results: [], more: true });
        }
        return Promise.reject(new Error("offline"));
      },
    },
    {
      source: "continuing",
      search(input) {
        calls.push(["continuing", input.page]);
        if (input.page === 1) {
          return Promise.resolve({
            ok: true,
            results: [{ listing: { name: "first" } }],
            more: true,
          });
        }
        if (input.page === 2) return pageTwo.promise;
        return Promise.resolve({
          ok: true,
          results: [{ listing: { name: "third" } }],
          more: false,
        });
      },
    },
  ];

  const lifecycle = await startSearchPageLifecycle(
    sources,
    { text: "query" },
    { timeLimitMs: 1000 },
  );
  const before = lifecycle.snapshot();
  const joined = Array.from({ length: 4 }, () => lifecycle.next());
  for (const request of joined.slice(1)) assert.strictEqual(request, joined[0]);

  assert.deepEqual(calls, [
    ["finished", 1],
    ["broken", 1],
    ["continuing", 1],
    ["broken", 2],
    ["continuing", 2],
  ]);
  assert.deepEqual(lifecycle.snapshot(), before);

  pageTwo.resolve({
    ok: true,
    results: [{ listing: { name: "second" } }],
    more: true,
  });
  const peers = await Promise.all(joined);

  assert.equal(peers[0].round, 2);
  assert.equal(peers[0].hasMore, true);
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), { broken: true });
  assert.equal(peers[0].skipped[0].source, "broken");
  assert.equal(peers[0].skipped[0].reason, "error");
  for (const peer of peers.slice(1)) assert.strictEqual(peer, peers[0]);
  const second = lifecycle.snapshot();
  assert.deepEqual(peers[0], second);
  assert.equal(Reflect.set(peers[0], "round", 77), false);
  assert.equal(Reflect.set(peers[0], "found", []), false);

  peers[0].found.find(
    ({ source }) => source === "continuing",
  ).results[1].listing.name = "changed";
  const progress = peers[0].progress.find(
    ({ source }) => source === "continuing",
  );
  progress.page = 77;
  progress.results[1].listing.name = "changed";
  peers[0].skipped[0].reason = "offline";

  for (const peer of peers.slice(1)) assert.deepEqual(peer, second);
  assert.deepEqual(lifecycle.snapshot(), second);
  assert.deepEqual(lifecycle.lastSuccessfulMoreBySource(), { broken: true });

  const third = await lifecycle.next();
  assert.deepEqual(peers[0], second);
  assert.equal(third.round, 3);
  assert.equal(third.hasMore, false);
  assert.deepEqual(
    third.found
      .find(({ source }) => source === "continuing")
      .results.map(({ listing }) => listing.name),
    ["first", "second", "third"],
  );
  // A lone caller still owns a mutable copy.
  third.found[0].results[0].listing.name = "local";
  assert.equal(third.found[0].results[0].listing.name, "local");
  assert.equal(lifecycle.snapshot().found[0].results[0].listing.name, "done");
  assert.deepEqual(calls, [
    ["finished", 1],
    ["broken", 1],
    ["continuing", 1],
    ["broken", 2],
    ["continuing", 2],
    ["continuing", 3],
  ]);
});

test("joined cancellation shares the rejection and a retry shares the deadline result", async () => {
  const pending = deferred();
  let expire;
  const lifecycle = await startSearchPageLifecycle(
    [
      {
        source: "slow",
        async search({ page }) {
          if (page === 1) return { ok: true, results: ["first"], more: true };
          return pending.promise;
        },
      },
    ],
    { text: "query" },
    {
      timeLimitMs: 100,
      startTimer(callback) {
        expire = callback;
        return () => {};
      },
    },
  );
  const before = lifecycle.snapshot();
  const controller = new AbortController();
  const first = lifecycle.next({ signal: controller.signal });
  const joined = lifecycle.next({ timeLimitMs: 200 });
  assert.strictEqual(joined, first);
  controller.abort(new Error("cancelled"));
  await assert.rejects(joined, (error) => error === controller.signal.reason);
  assert.deepEqual(lifecycle.snapshot(), before);

  const retry = lifecycle.next();
  const retryPeer = lifecycle.next();
  assert.notStrictEqual(retry, first);
  assert.strictEqual(retryPeer, retry);
  expire();
  const [a, b] = await Promise.all([retry, retryPeer]);
  assert.strictEqual(a, b);
  assert.equal(a.round, 2);
  assert.equal(a.skipped[0].reason, "timeout");
  a.skipped[0].reason = "changed";
  assert.equal(b.skipped[0].reason, "timeout");
  assert.deepEqual(b, lifecycle.snapshot());
});
