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

async function runOrdering(retryBeforeReset) {
  const file = {
    text: undefined,
    async read() {
      return this.text;
    },
    async replace(text) {
      this.text = text;
    },
  };
  const resetAt = Date.UTC(2026, 11, 31);
  let now = resetAt - 10 * 60_000;
  const retryAt = retryBeforeReset ? now + 5 * 60_000 : resetAt + 5 * 60_000;
  const calls = { limited: 0, ordinary: 0 };
  const answers = { limited: deferred(), ordinary: deferred() };
  const started = { limited: deferred(), ordinary: deferred() };
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const cache = createSearchCache({ file, now: () => now });
  const makeSource = (name) =>
    createCachedSourceSearch(
      {
        source: name,
        async search() {
          calls[name]++;
          started[name].resolve();
          return answers[name].promise;
        },
      },
      cache,
      policy,
    );
  const limited = makeSource("limited");
  const ordinary = makeSource("ordinary");
  const input = { text: "in-flight" };

  const limitedFirst = limited.search(input);
  const limitedCoalesced = limited.search(input);
  const ordinaryFirst = ordinary.search(input);
  await Promise.all([started.limited.promise, started.ordinary.promise]);
  assert.deepEqual(calls, { limited: 1, ordinary: 1 });

  await cache.clear();
  answers.limited.resolve({
    ok: false,
    kind: "slow-down",
    message: "source requested a pause",
    retryAt,
  });
  answers.ordinary.resolve({
    ok: true,
    results: [
      {
        source: "ordinary",
        name: "completed after clear",
        listingUrl: "https://example.test/ordinary",
        scores: [],
      },
    ],
    more: false,
    dropped: 0,
  });
  assert.deepEqual(await limitedFirst, {
    ok: false,
    kind: "slow-down",
    message: "source requested a pause",
    retryAt,
  });
  assert.deepEqual(await limitedCoalesced, {
    ok: false,
    kind: "slow-down",
    message: "source requested a pause",
    retryAt,
  });
  assert.deepEqual(await ordinaryFirst, {
    ok: true,
    results: [
      {
        source: "ordinary",
        name: "completed after clear",
        listingUrl: "https://example.test/ordinary",
        scores: [],
      },
    ],
    more: false,
  });

  const reopened = (name) => {
    const connector = {
      source: name,
      async search() {
        calls[name]++;
        return {
          ok: true,
          results: [],
          more: false,
          dropped: 0,
        };
      },
    };
    return createCachedSourceSearch(
      connector,
      createSearchCache({ file, now: () => now }),
      policy,
    );
  };
  const reopenedLimited = reopened("limited");
  const reopenedOrdinary = reopened("ordinary");

  const ordinaryBeforeReset = await reopenedOrdinary.search({
    text: "after-clear",
  });
  assert.equal(ordinaryBeforeReset.kind, "limit-reached");
  assert.equal(calls.limited, 1);
  assert.equal(calls.ordinary, 1);

  now = retryBeforeReset ? retryAt : resetAt;
  const firstGate = await reopenedLimited.search({ text: "after-clear" });
  assert.equal(firstGate.ok, false);
  assert.equal(firstGate.kind, "limit-reached");
  assert.equal(
    firstGate.retryAt,
    retryBeforeReset ? resetAt : retryAt,
    "the active retry deadline and daily reset are independent gates",
  );
  assert.equal(calls.limited, 1);
  assert.equal(calls.ordinary, 1);

  now = Math.max(resetAt, retryAt);
  const afterBothGates = await reopenedLimited.search({ text: "after-clear" });
  assert.equal(afterBothGates.ok, true);
  assert.deepEqual(afterBothGates.results, []);
  const ordinaryAfterReset = await reopenedOrdinary.search({
    text: "after-clear",
  });
  assert.equal(ordinaryAfterReset.ok, true);
  assert.deepEqual(ordinaryAfterReset.results, []);
  assert.equal(calls.limited, 2);
  assert.equal(calls.ordinary, 2);
}

test("cache clear during in-flight searches preserves dispatch quota and retry deadlines across reopen", async (t) => {
  await t.test("retry expires before the daily reset", async () => {
    await runOrdering(true);
  });
  await t.test("daily reset happens before retry expires", async () => {
    await runOrdering(false);
  });
});
