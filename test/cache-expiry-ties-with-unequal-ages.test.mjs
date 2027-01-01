import test from "node:test";
import assert from "node:assert/strict";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(value) {
      contents = value;
    },
    snapshot() {
      return contents;
    },
    restore(value) {
      contents = value;
    },
  };
}

test("projects and observes tied expiries for pages with unequal ages", async () => {
  const fetchedAt = { alpha: 0, beta: 3_000, control: 1_000 };
  const original = {
    alpha: { saveToDisk: true, keepMs: 5_000, dailyLimit: 2 },
    beta: { saveToDisk: true, keepMs: 9_000, dailyLimit: 2 },
    control: { saveToDisk: true, keepMs: 10_000, dailyLimit: 2 },
  };
  const current = {
    alpha: { saveToDisk: true, keepMs: 7_000, dailyLimit: 2 },
    beta: { saveToDisk: true, keepMs: 2_000, dailyLimit: 2 },
    control: { saveToDisk: true, keepMs: 10_000, dailyLimit: 2 },
  };
  const file = memoryFile();
  let now = 0;
  const calls = [];
  const open = () => createSearchCache({ file, now: () => now });
  const inputs = Object.fromEntries(
    Object.keys(fetchedAt).map((source) => [
      source,
      { text: `${source} query`, page: 1 },
    ]),
  );
  const ask = (source) => async () => {
    calls.push({ source, at: now });
    return { ok: true, results: [{ version: calls.length }] };
  };

  const seed = open();
  for (const source of ["alpha", "control", "beta"]) {
    now = fetchedAt[source];
    await seed.search(source, inputs[source], original[source], ask(source));
  }
  await seed.search(
    "beta",
    { text: "beta quota consumer", page: 1 },
    original.beta,
    ask("beta"),
  );
  const savedState = file.snapshot();

  // The original policy limits alpha; the shorter current policy limits beta.
  // Their fetch times differ, but both effective expiry instants are 5,000.
  const projectionTime = 4_999;
  now = projectionTime;
  const fixtureHits = [];
  const warmed = open();
  for (const source of ["alpha", "beta", "control"]) {
    const answer = await warmed.search(
      source,
      inputs[source],
      current[source],
      ask(source),
    );
    fixtureHits.push({ source, page: 1, answer });
  }
  assert.ok(
    fixtureHits.every(({ answer }) => answer.fromCache === true),
    JSON.stringify(fixtureHits),
  );

  const perPage = fixtureHits.map(({ source, ...entry }) =>
    explainCacheHitRefreshDue({
      entries: [{ source, ...entry }],
      originalPolicy: original[source],
      currentPolicy: current[source],
      now: () => projectionTime,
    }),
  );
  assert.equal(perPage[0].pages[0].limitingPolicy, "original");
  assert.equal(perPage[1].pages[0].limitingPolicy, "current");
  assert.equal(perPage[0].pages[0].ageMs, 4_999);
  assert.equal(perPage[1].pages[0].ageMs, 1_999);
  assert.equal(perPage[0].pages[0].expiresAt, 5_000);
  assert.equal(perPage[1].pages[0].expiresAt, 5_000);
  assert.equal(perPage[0].pages[0].remainingMs, 1);
  assert.equal(perPage[1].pages[0].remainingMs, 1);
  assert.equal(perPage[2].pages[0].expiresAt, 11_000);
  assert.equal(perPage[2].pages[0].status, "cached-fresh");
  assert.equal(perPage[2].pages[0].limitingPolicy, "same");
  assert.equal(perPage[2].pages[0].remainingMs, 6_001);

  // A shared-policy projection exercises nextExpiry across several entries.
  // The individual projections above cover the unequal-age, mixed-policy case.
  const sharedPolicyReport = explainCacheHitRefreshDue({
    entries: fixtureHits.map(({ source, page, answer }) => ({
      source,
      page,
      answer: {
        ...answer,
        fetchedAt: source === "control" ? 1_000 : 0,
      },
    })),
    originalPolicy: { keepMs: 5_000 },
    currentPolicy: { keepMs: 5_000 },
    now: () => projectionTime,
  });
  assert.equal(sharedPolicyReport.nextExpiry.expiresAt, 5_000);
  assert.equal(sharedPolicyReport.nextExpiry.remainingMs, 1);
  assert.deepEqual(
    sharedPolicyReport.nextExpiry.pages.map(({ source, page }) => [
      source,
      page,
    ]),
    [
      ["alpha", 1],
      ["beta", 1],
    ],
  );

  // Replay each boundary from identical saved contents, with fresh cache handles.
  for (const point of [4_999, 5_000, 5_001]) {
    file.restore(savedState);
    now = point;
    calls.length = 0;
    const replay = open();
    const results = {};
    for (const source of ["alpha", "beta", "control"]) {
      results[source] = await replay.search(
        source,
        inputs[source],
        current[source],
        ask(source),
      );
    }

    if (point < 5_000) {
      assert.ok(Object.values(results).every((answer) => answer.fromCache));
      assert.equal(calls.length, 0);
    } else {
      assert.equal(results.alpha.ok, true);
      assert.equal(results.alpha.fromCache, undefined);
      assert.equal(results.beta.kind, "limit-reached");
      assert.equal(results.beta.retryAt, Date.UTC(1970, 0, 2));
      assert.equal(results.control.fromCache, true);
      assert.deepEqual(
        calls.map(({ source }) => source),
        ["alpha"],
      );
    }
  }
});
