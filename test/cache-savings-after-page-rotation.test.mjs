import test from "node:test";
import assert from "node:assert/strict";
import { createCacheRepeatSavings } from "../packages/core/src/cache-repeat-savings.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START = Date.UTC(2026, 5, 10, 12, 0, 0);
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 5, 11, 0, 0, 0);
const KEEP_MS = 1_000;
const ALPHA_DAILY_LIMIT = 5;
const BETA_DAILY_LIMIT = 3;

function memoryFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  };
}

function createLedger() {
  const entries = [];
  return {
    entries,
    record(source, page, at, phase) {
      const version =
        entries.filter(
          (entry) => entry.source === source && entry.page === page,
        ).length + 1;
      entries.push({ source, page, at, phase, version });
      return version;
    },
    countFor(source, phase) {
      return entries.filter(
        (entry) =>
          entry.source === source &&
          (phase === undefined || entry.phase === phase),
      ).length;
    },
  };
}

function createDeferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function sourceSnapshot(observer, source) {
  return observer.snapshot().bySource[source];
}

function assertSnapshotMatchesLedger(
  observer,
  source,
  ledger,
  expected,
  phase,
) {
  const snapshot = sourceSnapshot(observer, source);
  assert.deepEqual(snapshot, expected);
  assert.equal(snapshot.askInvocations, ledger.countFor(source, phase));
}

test("cache savings observer matches callback ledger across page rotation, reopen, concurrent expiry, exhaustion, and empty last page", async () => {
  let now = START;
  const file = memoryFile();
  const ledger = createLedger();

  const alphaPolicy = {
    saveToDisk: true,
    keepMs: KEEP_MS,
    dailyLimit: ALPHA_DAILY_LIMIT,
  };
  const betaPolicy = {
    saveToDisk: true,
    keepMs: KEEP_MS,
    dailyLimit: BETA_DAILY_LIMIT,
  };

  const openObserved = () =>
    createCacheRepeatSavings(createSearchCache({ file, now: () => now }));

  const askPage = (source, page, phase, { empty = false, gate } = {}) => {
    return async () => {
      const version = ledger.record(source, page, now, phase);
      if (gate) await gate;
      return {
        ok: true,
        results: empty
          ? []
          : [{ id: `fixture-${source}-p${page}-v${version}` }],
      };
    };
  };

  // Phase 1: warm a rolling set of pages at different timestamps.
  const first = openObserved();

  now = START;
  const alphaP1Warm = await first.search(
    "alpha",
    { text: "rolling-query", page: 1 },
    alphaPolicy,
    askPage("alpha", 1, "warm"),
  );
  assert.equal(alphaP1Warm.ok, true);
  assert.equal(alphaP1Warm.fromCache, undefined);
  assert.equal(alphaP1Warm.fetchedAt, START);

  now = START + 100;
  const betaP1Warm = await first.search(
    "beta",
    { text: "beta-query", page: 1 },
    betaPolicy,
    askPage("beta", 1, "warm"),
  );
  assert.equal(betaP1Warm.ok, true);
  assert.equal(betaP1Warm.fromCache, undefined);
  assert.equal(betaP1Warm.fetchedAt, START + 100);

  now = START + 250;
  const alphaP2Warm = await first.search(
    "alpha",
    { text: "rolling-query", page: 2 },
    alphaPolicy,
    askPage("alpha", 2, "warm"),
  );
  assert.equal(alphaP2Warm.ok, true);
  assert.equal(alphaP2Warm.fromCache, undefined);
  assert.equal(alphaP2Warm.fetchedAt, START + 250);

  now = START + 500;
  const alphaP3Warm = await first.search(
    "alpha",
    { text: "rolling-query", page: 3 },
    alphaPolicy,
    askPage("alpha", 3, "warm", { empty: true }),
  );
  assert.equal(alphaP3Warm.ok, true);
  assert.equal(alphaP3Warm.fromCache, undefined);
  assert.equal(alphaP3Warm.fetchedAt, START + 500);
  assert.deepEqual(alphaP3Warm.results, []);

  assertSnapshotMatchesLedger(
    first,
    "alpha",
    ledger,
    {
      askInvocations: 3,
      cacheHits: 0,
      limitResponses: 0,
      sharedAnswers: 0,
      ambiguousOutcomes: 0,
    },
    "warm",
  );
  assertSnapshotMatchesLedger(
    first,
    "beta",
    ledger,
    {
      askInvocations: 1,
      cacheHits: 0,
      limitResponses: 0,
      sharedAnswers: 0,
      ambiguousOutcomes: 0,
    },
    "warm",
  );

  // Phase 2: reopen the cache over the same memory file at exact expiry of
  // alpha page 1 (START + 1000). Pages 2 and 3 (empty last page) remain fresh.
  const reopened = openObserved();
  now = START + KEEP_MS;
  const expiredGate = createDeferred();

  const expiredCall1 = reopened.search(
    "alpha",
    { text: "rolling-query", page: 1 },
    alphaPolicy,
    askPage("alpha", 1, "reopen", { gate: expiredGate.promise }),
  );
  const expiredCall2 = reopened.search(
    "alpha",
    { text: "rolling-query", page: 1 },
    alphaPolicy,
    askPage("alpha", 1, "reopen", { gate: expiredGate.promise }),
  );
  const expiredCall3 = reopened.search(
    "alpha",
    { text: "rolling-query", page: 1 },
    alphaPolicy,
    askPage("alpha", 1, "reopen", { gate: expiredGate.promise }),
  );
  const freshP2Promise = reopened.search(
    "alpha",
    { text: "rolling-query", page: 2 },
    alphaPolicy,
    askPage("alpha", 2, "reopen"),
  );
  const freshP3Promise = reopened.search(
    "alpha",
    { text: "rolling-query", page: 3 },
    alphaPolicy,
    askPage("alpha", 3, "reopen", { empty: true }),
  );

  // Because SearchCache serializes reserve() in FIFO order, once the fresh
  // pages resolve all three expired page-1 callers have already joined.
  const [freshP2, freshP3] = await Promise.all([
    freshP2Promise,
    freshP3Promise,
  ]);
  expiredGate.resolve();
  const [expired1, expired2, expired3] = await Promise.all([
    expiredCall1,
    expiredCall2,
    expiredCall3,
  ]);

  assert.equal(freshP2.ok, true);
  assert.equal(freshP2.fromCache, true);
  assert.equal(freshP2.fetchedAt, START + 250);
  assert.deepEqual(freshP2.results, [{ id: "fixture-alpha-p2-v1" }]);

  assert.equal(freshP3.ok, true);
  assert.equal(freshP3.fromCache, true);
  assert.equal(freshP3.fetchedAt, START + 500);
  assert.deepEqual(freshP3.results, []);

  for (const answer of [expired1, expired2, expired3]) {
    assert.equal(answer.ok, true);
    assert.equal(answer.fromCache, undefined);
    assert.equal(answer.fetchedAt, START + KEEP_MS);
    assert.deepEqual(answer.results, [{ id: "fixture-alpha-p1-v2" }]);
  }

  assertSnapshotMatchesLedger(
    reopened,
    "alpha",
    ledger,
    {
      askInvocations: 1,
      cacheHits: 2,
      limitResponses: 0,
      sharedAnswers: 2,
      ambiguousOutcomes: 0,
    },
    "reopen",
  );
  assert.equal(sourceSnapshot(reopened, "beta"), undefined);

  // Phase 3: exhaust alpha's remaining allowance (4 -> 5) with a new page.
  const alphaP4Exhaust = await reopened.search(
    "alpha",
    { text: "rolling-query", page: 4 },
    alphaPolicy,
    askPage("alpha", 4, "reopen"),
  );
  assert.equal(alphaP4Exhaust.ok, true);
  assert.equal(alphaP4Exhaust.fromCache, undefined);
  assert.equal(alphaP4Exhaust.fetchedAt, START + KEEP_MS);
  assert.deepEqual(alphaP4Exhaust.results, [{ id: "fixture-alpha-p4-v1" }]);

  assertSnapshotMatchesLedger(
    reopened,
    "alpha",
    ledger,
    {
      askInvocations: 2,
      cacheHits: 2,
      limitResponses: 0,
      sharedAnswers: 2,
      ambiguousOutcomes: 0,
    },
    "reopen",
  );

  // Phase 4: advance to exact expiry of alpha page 2 (START + 1250).
  // Revisit expired page 2, still-fresh empty last page 3, and refreshed page 1.
  now = START + 250 + KEEP_MS;

  const alphaP2Limited = await reopened.search(
    "alpha",
    { text: "rolling-query", page: 2 },
    alphaPolicy,
    askPage("alpha", 2, "reopen"),
  );
  assert.deepEqual(alphaP2Limited, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for alpha",
    retryAt: NEXT_UTC_MIDNIGHT,
  });

  const alphaP3Revisit = await reopened.search(
    "alpha",
    { text: "rolling-query", page: 3 },
    alphaPolicy,
    askPage("alpha", 3, "reopen", { empty: true }),
  );
  assert.equal(alphaP3Revisit.ok, true);
  assert.equal(alphaP3Revisit.fromCache, true);
  assert.equal(alphaP3Revisit.fetchedAt, START + 500);
  assert.deepEqual(alphaP3Revisit.results, []);

  const alphaP1Revisit = await reopened.search(
    "alpha",
    { text: "rolling-query", page: 1 },
    alphaPolicy,
    askPage("alpha", 1, "reopen"),
  );
  assert.equal(alphaP1Revisit.ok, true);
  assert.equal(alphaP1Revisit.fromCache, true);
  assert.equal(alphaP1Revisit.fetchedAt, START + KEEP_MS);
  assert.deepEqual(alphaP1Revisit.results, [{ id: "fixture-alpha-p1-v2" }]);

  assertSnapshotMatchesLedger(
    reopened,
    "alpha",
    ledger,
    {
      askInvocations: 2,
      cacheHits: 4,
      limitResponses: 1,
      sharedAnswers: 2,
      ambiguousOutcomes: 0,
    },
    "reopen",
  );

  // Phase 5: confirm the second source (beta) can still answer both an
  // expired refresh and a new page while alpha is exhausted.
  const betaP1Refreshed = await reopened.search(
    "beta",
    { text: "beta-query", page: 1 },
    betaPolicy,
    askPage("beta", 1, "reopen"),
  );
  assert.equal(betaP1Refreshed.ok, true);
  assert.equal(betaP1Refreshed.fromCache, undefined);
  assert.equal(betaP1Refreshed.fetchedAt, START + 250 + KEEP_MS);
  assert.deepEqual(betaP1Refreshed.results, [{ id: "fixture-beta-p1-v2" }]);

  const betaP2Fresh = await reopened.search(
    "beta",
    { text: "beta-query", page: 2 },
    betaPolicy,
    askPage("beta", 2, "reopen"),
  );
  assert.equal(betaP2Fresh.ok, true);
  assert.equal(betaP2Fresh.fromCache, undefined);
  assert.equal(betaP2Fresh.fetchedAt, START + 250 + KEEP_MS);
  assert.deepEqual(betaP2Fresh.results, [{ id: "fixture-beta-p2-v1" }]);

  assertSnapshotMatchesLedger(
    reopened,
    "beta",
    ledger,
    {
      askInvocations: 2,
      cacheHits: 0,
      limitResponses: 0,
      sharedAnswers: 0,
      ambiguousOutcomes: 0,
    },
    "reopen",
  );

  // Alpha snapshot is untouched by beta's requests, and cumulative observer
  // counts match the full callback ledger across both cache handles.
  assert.equal(
    sourceSnapshot(first, "alpha").askInvocations +
      sourceSnapshot(reopened, "alpha").askInvocations,
    ledger.countFor("alpha"),
  );
  assert.equal(
    sourceSnapshot(first, "beta").askInvocations +
      sourceSnapshot(reopened, "beta").askInvocations,
    ledger.countFor("beta"),
  );
  assert.equal(ledger.countFor("alpha"), 5);
  assert.equal(ledger.countFor("beta"), 3);

  // Observer snapshots never expose query text or result payloads.
  const serializedSnapshots = JSON.stringify([
    first.snapshot(),
    reopened.snapshot(),
  ]);
  assert.doesNotMatch(
    serializedSnapshots,
    /rolling-query|beta-query|fixture-alpha|fixture-beta/,
  );
});
