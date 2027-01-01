import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const midnight = Date.UTC(2027, 0, 2);
const query = { text: "draft" };

function memoryFile(beforeFirstWrite) {
  let text;
  return {
    read: async () => text,
    async replace(next) {
      if (text === undefined) await beforeFirstWrite?.();
      text = next;
    },
    get state() {
      return JSON.parse(text);
    },
  };
}

function answer(source, name) {
  const listingUrl = `https://example.test/${source}/${name}`;
  return {
    ok: true,
    results: [{ source, name, listingUrl, scores: [] }],
    more: false,
  };
}

test("reusing a connector during reservation keeps callers, rows and daily counts with their source", async () => {
  let now = midnight - 1000;
  const reserving = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const file = memoryFile(() => {
    reserving.resolve();
    return resume.promise;
  });
  const cache = createSearchCache({ file, now: () => now });
  const calls = [];
  const finishAlpha = Promise.withResolvers();
  let alphaSignal;
  const connector = {
    source: "alpha",
    async search({ text }, signal) {
      assert.equal(this, connector);
      calls.push("alpha");
      alphaSignal = signal;
      await finishAlpha.promise;
      return { ...answer("alpha", text), dropped: 0 };
    },
  };
  const policy = { dailyLimit: 1, keepMs: 60_000, saveToDisk: true };
  const alpha = createCachedSourceSearch(connector, cache, policy);
  const controller = new AbortController();
  const first = alpha.search(query, controller.signal);
  await reserving.promise;

  Object.assign(connector, {
    source: "beta",
    async search({ text }) {
      assert.equal(this, connector);
      calls.push("beta");
      return { ...answer("beta", text), dropped: 0 };
    },
  });
  const beta = createCachedSourceSearch(connector, cache, {
    ...policy,
    dailyLimit: 2,
  });
  assert.deepEqual([alpha.source, beta.source], ["alpha", "beta"]);

  // The joining caller requires memory-only storage for alpha.
  policy.saveToDisk = false;
  const joined = alpha.search(query);
  const other = beta.search(query);
  resume.resolve();
  assert.deepEqual(await other, answer("beta", "draft"));
  assert.deepEqual(calls, ["alpha", "beta"]);
  controller.abort(new Error("left search"));
  await assert.rejects(first, /left search/);
  assert.equal(alphaSignal.aborted, false);
  finishAlpha.resolve();
  assert.deepEqual(await joined, answer("alpha", "draft"));
  assert.deepEqual(
    Object.values(file.state.results).map(
      ({ answer }) => answer.results[0].source,
    ),
    ["beta"],
  );

  assert.deepEqual(await alpha.search(query), answer("alpha", "draft"));
  assert.deepEqual(await beta.search(query), answer("beta", "draft"));
  assert.deepEqual(calls, ["alpha", "beta"]);
  const alphaDay = JSON.stringify(["alpha", "2027-01-01"]);
  const betaDay = JSON.stringify(["beta", "2027-01-01"]);
  assert.deepEqual(file.state.counts, { [alphaDay]: 1, [betaDay]: 1 });

  const next = { text: "publish" };
  const { found, skipped } = await searchAllSources([alpha, beta], next, {
    timeLimitMs: 1000,
  });
  assert.deepEqual(found, [
    { source: "beta", results: answer("beta", "publish").results, more: false },
  ]);
  assert.deepEqual(
    skipped.map(({ source, reason, retryAt }) => [source, reason, retryAt]),
    [["alpha", "limit-reached", midnight]],
  );
  assert.deepEqual(calls, ["alpha", "beta", "beta"]);
  assert.deepEqual(file.state.counts, { [alphaDay]: 1, [betaDay]: 2 });

  now = midnight;
  assert.deepEqual(await alpha.search(next), answer("alpha", "publish"));
  assert.deepEqual(calls, ["alpha", "beta", "beta", "alpha"]);
  assert.deepEqual(file.state.counts, {
    [alphaDay]: 1,
    [betaDay]: 2,
    [JSON.stringify(["alpha", "2027-01-02"])]: 1,
  });
});

test("clearing a pending search starts a fresh request with the original method and receiver", async () => {
  const file = memoryFile();
  const cache = createSearchCache({ file, now: () => midnight });
  const signals = [];
  const finishOld = Promise.withResolvers();
  const connector = {
    source: "alpha",
    async search(_input, signal) {
      assert.equal(this, connector);
      signals.push(signal);
      const old = signals.length === 1;
      if (old) await finishOld.promise;
      return { ...answer("alpha", old ? "old" : "fresh"), dropped: 0 };
    },
  };
  const alpha = createCachedSourceSearch(connector, cache, {
    dailyLimit: 2,
    keepMs: 60_000,
    saveToDisk: false,
  });
  connector.source = "beta";
  connector.search = async () => ({ ...answer("beta", "other"), dropped: 0 });

  const old = alpha.search(query);
  await setImmediate();
  assert.equal(signals.length, 1);
  await cache.clear();
  assert.deepEqual(await alpha.search(query), answer("alpha", "fresh"));
  assert.notEqual(signals[0], signals[1]);
  assert.equal(signals[0].aborted, false);

  finishOld.resolve();
  assert.deepEqual(await old, answer("alpha", "old"));
  assert.deepEqual(await alpha.search(query), answer("alpha", "fresh"));
  assert.equal(signals.length, 2);
  assert.deepEqual(file.state.counts, {
    [JSON.stringify(["alpha", "2027-01-02"])]: 2,
  });
});
