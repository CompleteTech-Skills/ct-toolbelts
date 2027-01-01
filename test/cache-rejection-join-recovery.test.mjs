import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function recordingFile() {
  let contents;
  const writes = [];
  return {
    writes,
    read: async () => contents,
    replace: async (next) => {
      contents = next;
      writes.push(JSON.parse(next));
    },
  };
}

function listing(source, name) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${name}`,
    scores: [],
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks() {
  for (let index = 0; index < 8; index++) await Promise.resolve();
}

for (const failureMode of ["synchronous throw", "asynchronous rejection"]) {
  test(`joined ${failureMode} settles every waiter and allows a fresh retry`, async () => {
    let now = Date.UTC(2026, 11, 30, 12);
    const file = recordingFile();
    const cache = createSearchCache({ file, now: () => now });
    const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 };
    const failure = new Error(`synthetic ${failureMode}`);
    const entered = deferred();
    const releaseFailure = deferred();
    let alphaCalls = 0;
    let betaCalls = 0;
    const alpha = createCachedSourceSearch(
      {
        source: "alpha",
        search() {
          alphaCalls++;
          if (alphaCalls === 1) {
            entered.resolve();
            if (failureMode === "synchronous throw") throw failure;
            return releaseFailure.promise;
          }
          return Promise.resolve({
            ok: true,
            results: [listing("alpha", "retried")],
            more: false,
            dropped: 0,
          });
        },
      },
      cache,
      policy,
    );
    const beta = createCachedSourceSearch(
      {
        source: "beta",
        async search() {
          betaCalls++;
          return {
            ok: true,
            results: [listing("beta", "independent")],
            more: false,
            dropped: 0,
          };
        },
      },
      cache,
      policy,
    );

    const input = { text: "identical search" };
    const waiters = [
      alpha.search(input),
      alpha.search(input),
      alpha.search(input),
    ];
    await entered.promise;
    const otherSource = beta.search(input);
    await flushMicrotasks();
    if (failureMode === "asynchronous rejection")
      releaseFailure.reject(failure);

    const settled = await Promise.allSettled([...waiters, otherSource]);
    assert.deepEqual(
      settled.slice(0, 3).map(({ status, reason }) => [status, reason]),
      waiters.map(() => ["rejected", failure]),
    );
    assert.deepEqual(settled[3], {
      status: "fulfilled",
      value: {
        ok: true,
        results: [listing("beta", "independent")],
        more: false,
      },
    });
    assert.equal(alphaCalls, 1, "identical callers share one upstream request");
    assert.equal(
      betaCalls,
      1,
      "the same text on another source stays independent",
    );

    now++;
    const retry = await alpha.search(input);
    assert.deepEqual(retry, {
      ok: true,
      results: [listing("alpha", "retried")],
      more: false,
    });
    assert.equal(
      alphaCalls,
      2,
      "the rejected answer did not become a cache hit",
    );
    assert.equal(betaCalls, 1);

    const reopened = createCachedSourceSearch(
      {
        source: "alpha",
        async search() {
          alphaCalls++;
          return {
            ok: true,
            results: [listing("alpha", "unexpected cache miss")],
            more: false,
            dropped: 0,
          };
        },
      },
      createSearchCache({ file, now: () => now }),
      policy,
    );
    assert.equal((await reopened.search(input)).results[0].name, "retried");
    assert.equal(
      alphaCalls,
      2,
      "the successful retry is the only cached answer",
    );
    assert.equal(
      file.writes.at(-1).counts[JSON.stringify(["alpha", "2026-12-30"])],
      2,
      "the failed request and retry both consume quota",
    );
  });
}

test("a final-slot joined failure remains quota-consuming after reopening", async () => {
  let now = Date.UTC(2026, 11, 30, 23, 59);
  const file = recordingFile();
  const cache = createSearchCache({ file, now: () => now });
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const failure = new Error("synthetic last-slot failure");
  const entered = deferred();
  const releaseFailure = deferred();
  let alphaCalls = 0;
  let betaCalls = 0;
  const alpha = createCachedSourceSearch(
    {
      source: "alpha",
      search() {
        alphaCalls++;
        entered.resolve();
        return releaseFailure.promise;
      },
    },
    cache,
    policy,
  );
  const beta = createCachedSourceSearch(
    {
      source: "beta",
      async search() {
        betaCalls++;
        return {
          ok: true,
          results: [listing("beta", "same-text-other-source")],
          more: false,
          dropped: 0,
        };
      },
    },
    cache,
    policy,
  );
  const input = { text: "last slot" };
  const waiters = [alpha.search(input), alpha.search(input)];
  await entered.promise;
  const otherSource = beta.search(input);
  await flushMicrotasks();
  releaseFailure.reject(failure);

  const settled = await Promise.allSettled([...waiters, otherSource]);
  assert.deepEqual(
    settled.slice(0, 2).map(({ status }) => status),
    ["rejected", "rejected"],
  );
  assert.equal(settled[0].reason, failure);
  assert.equal(settled[1].reason, failure);
  assert.equal(settled[2].status, "fulfilled");
  assert.equal(alphaCalls, 1);
  assert.equal(betaCalls, 1);

  const reopened = createCachedSourceSearch(
    {
      source: "alpha",
      async search() {
        alphaCalls++;
        return {
          ok: true,
          results: [listing("alpha", "must stay blocked")],
          more: false,
          dropped: 0,
        };
      },
    },
    createSearchCache({ file, now: () => now }),
    policy,
  );
  const limited = await reopened.search(input);
  assert.deepEqual(limited, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: Date.UTC(2026, 11, 31),
  });
  assert.equal(alphaCalls, 1, "the failed query was not cached as a hit");
  assert.equal(
    file.writes.at(-1).counts[JSON.stringify(["alpha", "2026-12-30"])],
    1,
  );
});
