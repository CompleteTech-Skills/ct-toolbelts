import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function searchKey(source, input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit,
        input.page,
      ]),
    )
    .digest("hex");
}

function countKey(source, now) {
  return JSON.stringify([source, new Date(now).toISOString().slice(0, 10)]);
}

function memoryCacheFile(initialText = undefined, { readError } = {}) {
  let text = initialText;
  let replaceCount = 0;

  return {
    get text() {
      return text;
    },
    get replaceCount() {
      return replaceCount;
    },
    async read() {
      if (readError) throw readError;
      return text;
    },
    async replace(next) {
      replaceCount++;
      text = next;
    },
  };
}

test("invalid block deadline preserves counts, generation, valid block, and cached page across write and UTC rollover", async () => {
  const dayOneNow = Date.UTC(2026, 11, 30, 23, 30, 0);
  const midnight = Date.UTC(2026, 11, 31, 0, 0, 0);
  const betaRetryAt = midnight + 15 * 60_000;
  const cachedFetchedAt = dayOneNow - 5 * 60_000;
  const keepMs = 60 * 60_000;

  const cachedInput = { text: "local tool", page: 1 };
  const cachedKey = searchKey("gamma", cachedInput);

  const persisted = {
    version: 1,
    generation: "gen-keep-1",
    counts: {
      [countKey("alpha", dayOneNow)]: 2,
      [countKey("gamma", dayOneNow)]: 1,
    },
    results: {
      [cachedKey]: {
        fetchedAt: cachedFetchedAt,
        keepMs,
        answer: { ok: true, results: [{ id: "cached-gamma" }] },
      },
    },
    blocks: {
      alpha: "not-a-timestamp",
      "": dayOneNow + 60_000,
      badNull: null,
      beta: betaRetryAt,
    },
  };

  let now = dayOneNow;
  const file = memoryCacheFile(JSON.stringify(persisted));
  const cache = createSearchCache({ file, now: () => now });
  const calls = [];
  const ask = (source, result) => async () => {
    calls.push({ source, at: now });
    return { ok: true, results: [result] };
  };

  // Exhausted source with a damaged block entry still sends no request.
  const alphaBlocked = await cache.search(
    "alpha",
    { text: "exhausted query" },
    { saveToDisk: true, keepMs, dailyLimit: 2 },
    ask("alpha", { id: "should-not-run" }),
  );
  assert.deepEqual(alphaBlocked, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: midnight,
  });
  assert.equal(calls.length, 0);

  // Fresh cached page remains usable without calling upstream.
  const gammaHit = await cache.search(
    "gamma",
    cachedInput,
    { saveToDisk: true, keepMs, dailyLimit: 5 },
    ask("gamma", { id: "should-not-run" }),
  );
  assert.deepEqual(gammaHit, {
    ok: true,
    results: [{ id: "cached-gamma" }],
    fetchedAt: cachedFetchedAt,
    fromCache: true,
  });
  assert.equal(calls.length, 0);

  // Second source with a valid block deadline stays blocked.
  const betaBlocked = await cache.search(
    "beta",
    { text: "blocked query" },
    { saveToDisk: true, keepMs, dailyLimit: 5 },
    ask("beta", { id: "should-not-run" }),
  );
  assert.deepEqual(betaBlocked, {
    ok: false,
    kind: "limit-reached",
    message: "Search source beta asked to wait",
    retryAt: betaRetryAt,
  });
  assert.equal(calls.length, 0);

  // Trigger a write through an unrelated source and inspect persisted state.
  const deltaOk = await cache.search(
    "delta",
    { text: "allowed query" },
    { saveToDisk: true, keepMs, dailyLimit: 5 },
    ask("delta", { id: "fresh-delta" }),
  );
  assert.deepEqual(deltaOk, {
    ok: true,
    results: [{ id: "fresh-delta" }],
    fetchedAt: dayOneNow,
  });
  assert.equal(calls.length, 1);
  assert.ok(file.replaceCount >= 1);

  const afterWrite = JSON.parse(file.text);
  assert.equal(afterWrite.generation, "gen-keep-1");
  assert.deepEqual(afterWrite.blocks, { beta: betaRetryAt });
  assert.equal(afterWrite.counts[countKey("alpha", dayOneNow)], 2);
  assert.equal(afterWrite.counts[countKey("gamma", dayOneNow)], 1);
  assert.equal(afterWrite.counts[countKey("delta", dayOneNow)], 1);
  assert.deepEqual(afterWrite.results[cachedKey], {
    fetchedAt: cachedFetchedAt,
    keepMs,
    answer: { ok: true, results: [{ id: "cached-gamma" }] },
  });

  // Next UTC day resets daily counts while keeping beta's future deadline.
  now = midnight;
  const reopened = createSearchCache({ file, now: () => now });

  const alphaNextDay = await reopened.search(
    "alpha",
    { text: "exhausted query" },
    { saveToDisk: true, keepMs, dailyLimit: 2 },
    ask("alpha", { id: "alpha-day-two" }),
  );
  assert.deepEqual(alphaNextDay, {
    ok: true,
    results: [{ id: "alpha-day-two" }],
    fetchedAt: midnight,
  });

  const betaStillBlocked = await reopened.search(
    "beta",
    { text: "blocked query" },
    { saveToDisk: true, keepMs, dailyLimit: 5 },
    ask("beta", { id: "should-not-run" }),
  );
  assert.deepEqual(betaStillBlocked, {
    ok: false,
    kind: "limit-reached",
    message: "Search source beta asked to wait",
    retryAt: betaRetryAt,
  });

  // After beta's deadline passes, beta also works normally.
  now = betaRetryAt;
  const betaRecovered = await reopened.search(
    "beta",
    { text: "blocked query" },
    { saveToDisk: true, keepMs, dailyLimit: 5 },
    ask("beta", { id: "beta-recovered" }),
  );
  assert.deepEqual(betaRecovered, {
    ok: true,
    results: [{ id: "beta-recovered" }],
    fetchedAt: betaRetryAt,
  });
  assert.deepEqual(calls, [
    { source: "delta", at: dayOneNow },
    { source: "alpha", at: midnight },
    { source: "beta", at: betaRetryAt },
  ]);
});

test("unreadable cache files still fail without calling upstream", async () => {
  const file = memoryCacheFile(undefined, {
    readError: new Error("permission denied"),
  });
  const cache = createSearchCache({
    file,
    now: () => Date.UTC(2026, 11, 30, 12, 0, 0),
  });
  let called = 0;

  await assert.rejects(
    () =>
      cache.search(
        "alpha",
        { text: "query" },
        { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 },
        async () => {
          called++;
          return { ok: true, results: [] };
        },
      ),
    /permission denied/,
  );
  assert.equal(called, 0);
});

test("unknown cache formats still fall back to empty state", async () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const cases = [
    "{not valid json",
    JSON.stringify({
      version: 2,
      counts: { [countKey("alpha", now)]: 5 },
      results: {},
      blocks: {},
    }),
    JSON.stringify({
      version: 1,
      counts: { [countKey("alpha", now)]: 5 },
      results: {},
      blocks: "invalid-container",
    }),
  ];

  for (const raw of cases) {
    const file = memoryCacheFile(raw);
    const cache = createSearchCache({ file, now: () => now });
    let called = 0;
    const answer = await cache.search(
      "alpha",
      { text: "query" },
      { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 },
      async () => {
        called++;
        return { ok: true, results: [{ ok: true }] };
      },
    );
    assert.equal(called, 1);
    assert.deepEqual(answer, {
      ok: true,
      results: [{ ok: true }],
      fetchedAt: now,
    });
  }
});
