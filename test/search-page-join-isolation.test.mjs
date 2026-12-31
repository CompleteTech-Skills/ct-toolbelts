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

test("joined next callers receive isolated snapshots while sources advance once", async () => {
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
  assert.notStrictEqual(joined[0], joined[1]);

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
  assert.equal(peers[0].skipped[0].source, "broken");
  assert.equal(peers[0].skipped[0].reason, "error");
  for (const peer of peers.slice(1)) assert.deepEqual(peer, peers[0]);
  for (const peer of peers.slice(1)) assert.notStrictEqual(peer, peers[0]);

  peers[0].found.find(
    ({ source }) => source === "continuing",
  ).results[1].listing.name = "changed";
  peers[0].progress.find(({ source }) => source === "continuing").page = 77;
  peers[0].skipped[0].reason = "offline";

  for (const peer of peers.slice(1)) {
    assert.equal(
      peer.found.find(({ source }) => source === "continuing").results[1]
        .listing.name,
      "second",
    );
    assert.equal(
      peer.progress.find(({ source }) => source === "continuing").page,
      2,
    );
    assert.equal(peer.skipped[0].reason, "error");
  }
  assert.equal(lifecycle.snapshot().round, 2);
  assert.equal(
    lifecycle.snapshot().found.find(({ source }) => source === "continuing")
      .results[1].listing.name,
    "second",
  );
  assert.equal(
    lifecycle.snapshot().progress.find(({ source }) => source === "continuing")
      .page,
    2,
  );
  assert.equal(lifecycle.snapshot().skipped[0].reason, "error");

  const third = await lifecycle.next();
  assert.equal(third.round, 3);
  assert.equal(third.hasMore, false);
  assert.deepEqual(
    third.found
      .find(({ source }) => source === "continuing")
      .results.map(({ listing }) => listing.name),
    ["first", "second", "third"],
  );
  assert.deepEqual(calls, [
    ["finished", 1],
    ["broken", 1],
    ["continuing", 1],
    ["broken", 2],
    ["continuing", 2],
    ["continuing", 3],
  ]);
});
