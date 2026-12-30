import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const START_TIME = Date.UTC(2026, 11, 30, 12, 0, 0);
const UTC_DAY = "2026-12-30";
const NEXT_DAY = "2026-12-31";
const NEXT_UTC_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advance(ms) {
      current += ms;
      return current;
    },
    set(ms) {
      current = ms;
      return current;
    },
  };
}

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

function countKey(source, utcDay) {
  return JSON.stringify([source, utcDay]);
}

function createMemoryStore(initialText) {
  let text = initialText;
  let lock = Promise.resolve();
  let writes = 0;
  return {
    getText: () => text,
    setText(next) {
      text = next;
    },
    getWrites: () => writes,
    createFile() {
      return {
        withLock(operation) {
          const ready = lock;
          const result = ready.then(operation);
          lock = result.then(
            () => undefined,
            () => undefined,
          );
          return result;
        },
        async read() {
          return text;
        },
        async replace(next) {
          writes++;
          text = next;
        },
      };
    },
  };
}

test("isolates a damaged saved answer while preserving counts, retry deadline, and good hit across reopen", async () => {
  const clock = createClock(START_TIME);
  const store = createMemoryStore(undefined);
  const cache = createSearchCache({
    file: store.createFile(),
    now: () => clock.now(),
  });

  const sourceA = "source-a";
  const sourceB = "source-b";
  const policyA = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const policyB = { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 };
  const queryA = { text: "damaged answer query" };
  const queryB = { text: "healthy answer query" };
  const retryQueryB = { text: "rate limited query" };
  const recoveryQueryB = { text: "after deadline query" };
  const retryDeadline = START_TIME + 30_000;

  let callsA = 0;
  let callsB = 0;

  // Source A spends its daily allowance (1/1) and persists an answer.
  const seededA = await cache.search(sourceA, queryA, policyA, async () => {
    callsA++;
    return { ok: true, results: ["synthetic-a-initial"] };
  });
  assert.equal(seededA.ok, true);
  assert.equal(callsA, 1);

  // Source B saves one good hit (1/5).
  const seededBTime = clock.advance(1_000);
  const seededB = await cache.search(sourceB, queryB, policyB, async () => {
    callsB++;
    return { ok: true, results: ["synthetic-b-good"] };
  });
  assert.equal(seededB.ok, true);
  assert.equal(callsB, 1);

  // Source B triggers an active retry deadline (2/5).
  clock.advance(1_000);
  const rateLimited = await cache.search(
    sourceB,
    retryQueryB,
    policyB,
    async () => {
      callsB++;
      return {
        ok: false,
        kind: "slow-down",
        message: "wait",
        retryAt: retryDeadline,
      };
    },
  );
  assert.equal(rateLimited.ok, false);
  assert.equal(rateLimited.retryAt, retryDeadline);
  assert.equal(callsB, 2);

  // Corrupt only source A's saved answer row, leaving accounting and generation valid.
  const keyA = searchKey(sourceA, queryA);
  const keyB = searchKey(sourceB, queryB);
  const savedBeforeDamage = JSON.parse(store.getText());
  savedBeforeDamage.generation = "gen-keep-me";
  savedBeforeDamage.results[keyA] = {
    fetchedAt: START_TIME,
    keepMs: 60_000,
    answer: { ok: true, results: "not-an-array" },
  };
  store.setText(JSON.stringify(savedBeforeDamage));

  // Reopen a new cache handle against the partially damaged file.
  const reopened = createSearchCache({
    file: store.createFile(),
    now: () => clock.now(),
  });
  const writesBeforeReopenQueries = store.getWrites();

  // Good hit on source B is served from cache with no upstream call or count change.
  clock.advance(1_000);
  const hitB = await reopened.search(sourceB, queryB, policyB, async () => {
    callsB++;
    return { ok: true, results: ["wrong-b"] };
  });
  assert.equal(hitB.ok, true);
  assert.equal(hitB.fromCache, true);
  assert.equal(hitB.fetchedAt, seededBTime);
  assert.deepEqual(hitB.results, ["synthetic-b-good"]);
  assert.equal(callsB, 2);

  // Repeating the damaged query on source A does not bypass the spent daily allowance.
  const blockedA = await reopened.search(sourceA, queryA, policyA, async () => {
    callsA++;
    return { ok: true, results: ["should-not-run-a"] };
  });
  assert.deepEqual(blockedA, {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for source-a",
    retryAt: NEXT_UTC_MIDNIGHT,
  });
  assert.equal(callsA, 1);

  // Source B still enforces its active retry deadline for uncached queries.
  const blockedB = await reopened.search(
    sourceB,
    recoveryQueryB,
    policyB,
    async () => {
      callsB++;
      return { ok: true, results: ["should-not-run-b"] };
    },
  );
  assert.deepEqual(blockedB, {
    ok: false,
    kind: "limit-reached",
    message: "Search source source-b asked to wait",
    retryAt: retryDeadline,
  });
  assert.equal(callsB, 2);
  assert.equal(store.getWrites(), writesBeforeReopenQueries);

  // Advance past source B's retry deadline (still within good hit TTL).
  clock.set(retryDeadline);
  const recoveredB = await reopened.search(
    sourceB,
    recoveryQueryB,
    policyB,
    async () => {
      callsB++;
      return { ok: true, results: ["synthetic-b-recovered"] };
    },
  );
  assert.equal(recoveredB.ok, true);
  assert.equal(recoveredB.fromCache, undefined);
  assert.deepEqual(recoveredB.results, ["synthetic-b-recovered"]);
  assert.equal(callsB, 3);

  // On persistence, the damaged row is removed while valid accounting, generation, and good hit remain.
  const persistedAfterCleanup = JSON.parse(store.getText());
  assert.equal(persistedAfterCleanup.generation, "gen-keep-me");
  assert.equal(keyA in persistedAfterCleanup.results, false);
  assert.ok(persistedAfterCleanup.results[keyB]);
  assert.equal(persistedAfterCleanup.blocks[sourceB], undefined);
  assert.deepEqual(persistedAfterCleanup.counts, {
    [countKey(sourceA, UTC_DAY)]: 1,
    [countKey(sourceB, UTC_DAY)]: 3,
  });

  // Advance past UTC midnight: source A recovers with a fresh day count.
  clock.set(NEXT_UTC_MIDNIGHT);
  const recoveredA = await reopened.search(
    sourceA,
    queryA,
    policyA,
    async () => {
      callsA++;
      return { ok: true, results: ["synthetic-a-recovered"] };
    },
  );
  assert.equal(recoveredA.ok, true);
  assert.equal(recoveredA.fromCache, undefined);
  assert.deepEqual(recoveredA.results, ["synthetic-a-recovered"]);
  assert.equal(callsA, 2);

  const persistedNextDay = JSON.parse(store.getText());
  assert.equal(persistedNextDay.counts[countKey(sourceA, UTC_DAY)], 1);
  assert.equal(persistedNextDay.counts[countKey(sourceA, NEXT_DAY)], 1);
  assert.equal(persistedNextDay.counts[countKey(sourceB, UTC_DAY)], 3);
});

test("omits various malformed result rows while retaining valid siblings, counts, blocks, and generation", async () => {
  const clock = createClock(START_TIME);
  const goodSource = "good-source";
  const goodQuery = { text: "keep-valid" };
  const goodKey = searchKey(goodSource, goodQuery);
  const validPolicy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

  const initialState = {
    version: 1,
    generation: "stable-gen",
    counts: {
      [countKey(goodSource, UTC_DAY)]: 2,
    },
    blocks: {
      "blocked-source": START_TIME + 10_000,
    },
    results: {
      "not-a-sha256-key": {
        fetchedAt: START_TIME,
        keepMs: 60_000,
        answer: { ok: true, results: ["bad-key"] },
      },
      ["a".repeat(64)]: null,
      ["b".repeat(64)]: "primitive",
      ["c".repeat(64)]: [],
      ["d".repeat(64)]: {
        fetchedAt: "bad-time",
        keepMs: 60_000,
        answer: { ok: true, results: ["bad-fetched"] },
      },
      ["e".repeat(64)]: {
        fetchedAt: START_TIME,
        keepMs: null,
        answer: { ok: true, results: ["bad-keep"] },
      },
      ["f".repeat(64)]: {
        fetchedAt: START_TIME,
        keepMs: 60_000,
        answer: null,
      },
      ["0".repeat(64)]: {
        fetchedAt: START_TIME,
        keepMs: 60_000,
        answer: { ok: false, results: ["not-ok"] },
      },
      ["1".repeat(64)]: {
        fetchedAt: START_TIME,
        keepMs: 60_000,
        answer: { ok: true, results: { length: 1 } },
      },
      [goodKey]: {
        fetchedAt: START_TIME,
        keepMs: 60_000,
        answer: { ok: true, results: ["valid-sibling"] },
      },
    },
  };

  const store = createMemoryStore(JSON.stringify(initialState));
  const cache = createSearchCache({
    file: store.createFile(),
    now: () => clock.now(),
  });

  // Valid sibling is retained.
  let goodCalls = 0;
  const hit = await cache.search(
    goodSource,
    goodQuery,
    validPolicy,
    async () => {
      goodCalls++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(hit.ok, true);
  assert.equal(hit.fromCache, true);
  assert.deepEqual(hit.results, ["valid-sibling"]);
  assert.equal(goodCalls, 0);

  // Count accounting is preserved.
  const denied = await cache.search(
    goodSource,
    { text: "over-limit" },
    validPolicy,
    async () => {
      goodCalls++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(denied.ok, false);
  assert.equal(denied.kind, "limit-reached");
  assert.equal(denied.retryAt, NEXT_UTC_MIDNIGHT);
  assert.equal(goodCalls, 0);

  // Retry deadline is preserved.
  let blockedCalls = 0;
  const blocked = await cache.search(
    "blocked-source",
    { text: "still-blocked" },
    { saveToDisk: true, keepMs: 60_000, dailyLimit: 5 },
    async () => {
      blockedCalls++;
      return { ok: true, results: ["unexpected"] };
    },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.retryAt, START_TIME + 10_000);
  assert.equal(blockedCalls, 0);

  // Trigger persistence on an unrelated source and confirm all invalid rows are gone.
  await cache.search(
    "fresh-source",
    { text: "trigger-write" },
    validPolicy,
    async () => ({ ok: true, results: ["fresh"] }),
  );
  const cleaned = JSON.parse(store.getText());
  assert.equal(cleaned.generation, "stable-gen");
  assert.deepEqual(
    Object.keys(cleaned.results).sort(),
    [searchKey("fresh-source", { text: "trigger-write" }), goodKey].sort(),
  );
});

test("unknown formats and invalid accounting still discard the entire state", async () => {
  const source = "acct-source";
  const query = { text: "acct-query" };
  const policy = { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 };
  const goodKey = searchKey(source, query);
  const validResult = {
    [goodKey]: {
      fetchedAt: START_TIME,
      keepMs: 60_000,
      answer: { ok: true, results: ["should-be-discarded"] },
    },
  };

  const invalidDocuments = [
    "{not valid json",
    JSON.stringify({
      version: 2,
      counts: {},
      results: validResult,
      blocks: {},
    }),
    JSON.stringify({
      version: 1,
      counts: [],
      results: validResult,
      blocks: {},
    }),
    JSON.stringify({ version: 1, counts: {}, results: [], blocks: {} }),
    JSON.stringify({
      version: 1,
      counts: {},
      results: validResult,
      blocks: null,
    }),
    JSON.stringify({
      version: 1,
      generation: 123,
      counts: {},
      results: validResult,
      blocks: {},
    }),
    JSON.stringify({
      version: 1,
      counts: { [countKey(source, UTC_DAY)]: -1 },
      results: validResult,
      blocks: {},
    }),
    JSON.stringify({
      version: 1,
      counts: { "": 1 },
      results: validResult,
      blocks: {},
    }),
    JSON.stringify({
      version: 1,
      counts: {},
      results: validResult,
      blocks: { [source]: "not-a-number" },
    }),
    JSON.stringify({
      version: 1,
      counts: {},
      results: validResult,
      blocks: { "": START_TIME + 5_000 },
    }),
  ];

  for (const [index, raw] of invalidDocuments.entries()) {
    const store = createMemoryStore(raw);
    const cache = createSearchCache({
      file: store.createFile(),
      now: () => START_TIME,
    });
    let calls = 0;
    const response = await cache.search(source, query, policy, async () => {
      calls++;
      return { ok: true, results: [`fresh-${index}`] };
    });
    assert.equal(calls, 1, `expected case ${index} to discard state and ask`);
    assert.equal(response.ok, true);
    assert.equal(response.fromCache, undefined);
    assert.deepEqual(response.results, [`fresh-${index}`]);
  }
});
