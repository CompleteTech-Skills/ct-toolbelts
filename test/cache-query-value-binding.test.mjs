import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryFile({ delayRead = false } = {}) {
  let text;
  const readGate = deferred();
  return {
    readStarted: deferred(),
    releaseRead: () => readGate.resolve(),
    async read() {
      this.readStarted.resolve();
      if (delayRead) await readGate.promise;
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function resultFor(input) {
  return {
    ok: true,
    results: [
      {
        source: "alpha",
        name: `${input.text}:${input.owner}:${input.page}:${input.limit}`,
      },
    ],
    more: false,
    dropped: 0,
  };
}

test("binds delayed, joined and persisted searches to their captured query values", async () => {
  const file = memoryFile({ delayRead: true });
  const cache = createSearchCache({ file, now: () => 1000 });
  const requests = [];
  const connector = {
    source: "alpha",
    async search(input) {
      requests.push({ ...input });
      return resultFor(input);
    },
  };
  const policy = { saveToDisk: true, keepMs: 60_000 };
  const source = createCachedSourceSearch(connector, cache, policy);
  const reused = { text: " first ", owner: "alice", page: 2, limit: 5 };
  const first = source.search(reused);
  await file.readStarted.promise;
  const joined = source.search({
    text: " first ",
    owner: "alice",
    page: 2,
    limit: 5,
  });
  reused.text = "second";
  reused.owner = "bob";
  reused.page = 3;
  reused.limit = 9;
  const second = source.search(reused);
  file.releaseRead();

  assert.deepEqual(await first, {
    ok: true,
    results: [{ source: "alpha", name: " first :alice:2:5" }],
    more: false,
  });
  assert.deepEqual(await joined, {
    ok: true,
    results: [{ source: "alpha", name: " first :alice:2:5" }],
    more: false,
  });
  assert.deepEqual(await second, {
    ok: true,
    results: [{ source: "alpha", name: "second:bob:3:9" }],
    more: false,
  });
  assert.deepEqual(requests, [
    { text: " first ", owner: "alice", page: 2, limit: 5 },
    { text: "second", owner: "bob", page: 3, limit: 9 },
  ]);

  const reopened = createCachedSourceSearch(
    {
      source: "alpha",
      async search(input) {
        requests.push({ ...input });
        return resultFor(input);
      },
    },
    createSearchCache({ file, now: () => 1000 }),
    policy,
  );
  assert.match(
    (
      await reopened.search({
        text: " first ",
        owner: "alice",
        page: 2,
        limit: 5,
      })
    ).results[0].name,
    /alice:2:5$/,
  );
  assert.match(
    (await reopened.search({ text: "second", owner: "bob", page: 3, limit: 9 }))
      .results[0].name,
    /bob:3:9$/,
  );
  assert.equal(requests.length, 2);
});

test("captures query values before waiting for an aborted request", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => 1000 });
  const started = deferred();
  const finishAborted = deferred();
  const requests = [];
  const connector = {
    source: "alpha",
    async search(input, signal) {
      requests.push({ ...input });
      if (requests.length === 1) {
        started.resolve();
        await finishAborted.promise;
        if (signal.aborted) throw signal.reason;
      }
      return resultFor(input);
    },
  };
  const source = createCachedSourceSearch(connector, cache, {
    saveToDisk: false,
    keepMs: 60_000,
  });
  const reused = { text: "pending", owner: "alice", page: 1, limit: 4 };
  const abort = new AbortController();
  const first = source.search(reused, abort.signal);
  await started.promise;
  abort.abort(new Error("cancel first"));
  await assert.rejects(first, /cancel first/);

  const waiting = source.search(reused);
  reused.text = "other";
  reused.owner = "bob";
  reused.page = 8;
  reused.limit = 20;
  finishAborted.resolve();
  assert.deepEqual(await waiting, {
    ok: true,
    results: [{ source: "alpha", name: "pending:alice:1:4" }],
    more: false,
  });
  assert.deepEqual(requests, [
    { text: "pending", owner: "alice", page: 1, limit: 4 },
    { text: "pending", owner: "alice", page: 1, limit: 4 },
  ]);
});
