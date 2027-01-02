import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function instrumentedFile(initialText = undefined) {
  let text = initialText;
  let chain = Promise.resolve();
  const counts = { locks: 0, reads: 0, replaces: 0 };
  return {
    counts,
    raw() {
      return text;
    },
    snapshot() {
      return { raw: text, ...counts };
    },
    state() {
      return text === undefined ? undefined : JSON.parse(text);
    },
    withLock(operation) {
      counts.locks++;
      const next = chain.then(operation);
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    async read() {
      counts.reads++;
      return text;
    },
    async replace(next) {
      counts.replaces++;
      text = next;
    },
  };
}

function instrumentedClock(initialNow) {
  let now = initialNow;
  const clock = {
    calls: 0,
    now() {
      clock.calls++;
      return now;
    },
    set(next) {
      now = next;
    },
    advance(ms) {
      now += ms;
    },
    snapshot() {
      return clock.calls;
    },
  };
  return clock;
}

const invalidPolicies = [
  { label: "null policy", value: null, error: TypeError },
  { label: "undefined policy", value: undefined, error: TypeError },
  { label: "string policy", value: "invalid", error: TypeError },
  {
    label: "missing saveToDisk",
    value: { keepMs: 60_000, dailyLimit: 2 },
    error: TypeError,
  },
  {
    label: "null saveToDisk",
    value: { saveToDisk: null, keepMs: 60_000, dailyLimit: 2 },
    error: TypeError,
  },
  {
    label: "numeric saveToDisk",
    value: { saveToDisk: 1, keepMs: 60_000, dailyLimit: 2 },
    error: TypeError,
  },
  {
    label: "string saveToDisk",
    value: { saveToDisk: "true", keepMs: 60_000, dailyLimit: 2 },
    error: TypeError,
  },
  {
    label: "NaN keepMs",
    value: { saveToDisk: true, keepMs: Number.NaN, dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "Infinity keepMs",
    value: {
      saveToDisk: true,
      keepMs: Number.POSITIVE_INFINITY,
      dailyLimit: 2,
    },
    error: RangeError,
  },
  {
    label: "-Infinity keepMs",
    value: {
      saveToDisk: true,
      keepMs: Number.NEGATIVE_INFINITY,
      dailyLimit: 2,
    },
    error: RangeError,
  },
  {
    label: "negative keepMs",
    value: { saveToDisk: true, keepMs: -1, dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "fractional negative keepMs",
    value: { saveToDisk: true, keepMs: -0.01, dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "string keepMs",
    value: { saveToDisk: true, keepMs: "60000", dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "null keepMs",
    value: { saveToDisk: true, keepMs: null, dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "undefined keepMs",
    value: { saveToDisk: true, keepMs: undefined, dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "boolean keepMs",
    value: { saveToDisk: true, keepMs: true, dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "bigint keepMs",
    value: { saveToDisk: true, keepMs: 1000n, dailyLimit: 2 },
    error: RangeError,
  },
  {
    label: "NaN dailyLimit",
    value: { saveToDisk: true, keepMs: 60_000, dailyLimit: Number.NaN },
    error: RangeError,
  },
  {
    label: "Infinity dailyLimit",
    value: {
      saveToDisk: true,
      keepMs: 60_000,
      dailyLimit: Number.POSITIVE_INFINITY,
    },
    error: RangeError,
  },
  {
    label: "-Infinity dailyLimit",
    value: {
      saveToDisk: true,
      keepMs: 60_000,
      dailyLimit: Number.NEGATIVE_INFINITY,
    },
    error: RangeError,
  },
  {
    label: "negative dailyLimit",
    value: { saveToDisk: true, keepMs: 60_000, dailyLimit: -1 },
    error: RangeError,
  },
  {
    label: "fractional dailyLimit",
    value: { saveToDisk: true, keepMs: 60_000, dailyLimit: 1.5 },
    error: RangeError,
  },
  {
    label: "unsafe integer dailyLimit",
    value: {
      saveToDisk: true,
      keepMs: 60_000,
      dailyLimit: Number.MAX_SAFE_INTEGER + 1,
    },
    error: RangeError,
  },
  {
    label: "string dailyLimit",
    value: { saveToDisk: true, keepMs: 60_000, dailyLimit: "5" },
    error: RangeError,
  },
  {
    label: "null dailyLimit",
    value: { saveToDisk: true, keepMs: 60_000, dailyLimit: null },
    error: RangeError,
  },
  {
    label: "boolean dailyLimit",
    value: { saveToDisk: true, keepMs: 60_000, dailyLimit: true },
    error: RangeError,
  },
  {
    label: "bigint dailyLimit",
    value: { saveToDisk: true, keepMs: 60_000, dailyLimit: 1n },
    error: RangeError,
  },
];

async function assertAllInvalidRejected({
  cache,
  file,
  clock,
  source,
  input,
  getAsks,
}) {
  const beforeFile = file.snapshot();
  const beforeClock = clock.snapshot();
  const beforeAsks = getAsks();

  for (const entry of invalidPolicies) {
    await assert.rejects(
      () =>
        cache.search(source, input, entry.value, async () => {
          throw new Error(`ask should not run for ${entry.label}`);
        }),
      entry.error,
      `expected ${entry.label} to reject`,
    );
  }

  assert.deepEqual(file.snapshot(), beforeFile);
  assert.equal(clock.snapshot(), beforeClock);
  assert.equal(getAsks(), beforeAsks);
}

test("rejects invalid policy values before touching storage, clock, or supplier", async () => {
  const file = instrumentedFile();
  const clock = instrumentedClock(Date.UTC(2026, 11, 30, 12, 0, 0));
  const cache = createSearchCache({ file, now: clock.now });
  let asks = 0;

  await assertAllInvalidRejected({
    cache,
    file,
    clock,
    source: "alpha",
    input: { text: "query", page: 1 },
    getAsks: () => asks,
  });

  assert.equal(file.raw(), undefined);
  assert.deepEqual(file.counts, { locks: 0, reads: 0, replaces: 0 });
  assert.equal(clock.calls, 0);
  assert.equal(asks, 0);
});

test("rejects invalid policies across hit, final pending reservation, other page, and other source", async () => {
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  const nextDay = Date.UTC(2026, 11, 31, 0, 0, 0);
  const keepMs = 60_000;
  const file = instrumentedFile();
  const clock = instrumentedClock(start);
  const cache = createSearchCache({ file, now: clock.now });
  let asks = 0;

  const validPolicy = { saveToDisk: true, keepMs, dailyLimit: 2 };
  const page1 = { text: "widgets", page: 1 };
  const page2 = { text: "widgets", page: 2 };
  const page3 = { text: "widgets", page: 3 };

  // Seed an existing cached hit on alpha page 1 (uses reservation 1 of 2).
  const seeded = await cache.search("alpha", page1, validPolicy, async () => {
    asks++;
    return { ok: true, results: ["alpha-p1"] };
  });
  assert.equal(seeded.ok, true);
  assert.deepEqual(seeded.results, ["alpha-p1"]);
  assert.equal(seeded.fetchedAt, start);
  assert.equal(asks, 1);

  // 1) Invalid policies on an existing hit.
  await assertAllInvalidRejected({
    cache,
    file,
    clock,
    source: "alpha",
    input: page1,
    getAsks: () => asks,
  });

  // Start the final valid reservation (2 of 2) for alpha page 2 and keep it pending.
  const askStarted = deferred();
  const askGate = deferred();
  const finalPending = cache.search("alpha", page2, validPolicy, async () => {
    asks++;
    askStarted.resolve();
    await askGate.promise;
    return { ok: true, results: ["alpha-p2"] };
  });
  await askStarted.promise;
  assert.equal(asks, 2);

  // 2) Invalid policies for the identical request during the final valid reservation.
  await assertAllInvalidRejected({
    cache,
    file,
    clock,
    source: "alpha",
    input: page2,
    getAsks: () => asks,
  });

  // 3) Invalid policies for another page on the same source.
  await assertAllInvalidRejected({
    cache,
    file,
    clock,
    source: "alpha",
    input: page3,
    getAsks: () => asks,
  });

  // 4) Invalid policies for another source.
  await assertAllInvalidRejected({
    cache,
    file,
    clock,
    source: "beta",
    input: page1,
    getAsks: () => asks,
  });

  // A valid caller still joins the pending final reservation without another supplier call.
  const joiner = cache.search("alpha", page2, validPolicy, async () => {
    asks++;
    return { ok: true, results: ["unexpected"] };
  });

  clock.advance(5_000);
  const fetchedAt = start + 5_000;
  askGate.resolve();

  const [firstResult, joinedResult] = await Promise.all([finalPending, joiner]);
  assert.equal(asks, 2);
  assert.equal(firstResult.ok, true);
  assert.equal(joinedResult.ok, true);
  assert.deepEqual(firstResult.results, ["alpha-p2"]);
  assert.deepEqual(joinedResult.results, ["alpha-p2"]);
  assert.equal(firstResult.fetchedAt, fetchedAt);
  assert.equal(joinedResult.fetchedAt, fetchedAt);

  // Saved format remains intact with finite keepMs and exact daily count.
  const saved = file.state();
  assert.equal(saved.version, 1);
  assert.equal(saved.counts[JSON.stringify(["alpha", "2026-12-30"])], 2);
  assert.equal(saved.counts[JSON.stringify(["beta", "2026-12-30"])], undefined);
  assert.equal(Object.keys(saved.results).length, 2);
  for (const entry of Object.values(saved.results)) {
    assert.equal(entry.keepMs, keepMs);
    assert.equal(Number.isFinite(entry.fetchedAt), true);
    assert.equal(entry.answer.ok, true);
  }

  // Reopen cache against the same file and verify hit, expiry, limit message, and daily reset.
  const reopened = createSearchCache({ file, now: clock.now });

  // Just before page 2 expires: hit from disk with original fetchedAt.
  clock.set(fetchedAt + keepMs - 1);
  const hit = await reopened.search("alpha", page2, validPolicy, async () => {
    asks++;
    return { ok: true, results: ["miss"] };
  });
  assert.equal(hit.ok, true);
  assert.equal(hit.fromCache, true);
  assert.equal(hit.fetchedAt, fetchedAt);
  assert.deepEqual(hit.results, ["alpha-p2"]);
  assert.equal(asks, 2);

  // Limit message on exhausted source for another page.
  const limited = await reopened.search(
    "alpha",
    page3,
    validPolicy,
    async () => {
      asks++;
      return { ok: true, results: ["blocked"] };
    },
  );
  assert.equal(limited.ok, false);
  assert.equal(limited.kind, "limit-reached");
  assert.equal(limited.message, "Daily search limit reached for alpha");
  assert.equal(limited.retryAt, nextDay);
  assert.equal(asks, 2);

  // At expiry, page 2 is evicted and falls back to the daily limit message.
  clock.set(fetchedAt + keepMs);
  const expired = await reopened.search(
    "alpha",
    page2,
    validPolicy,
    async () => {
      asks++;
      return { ok: true, results: ["refetch-blocked"] };
    },
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.kind, "limit-reached");
  assert.equal(expired.message, "Daily search limit reached for alpha");
  assert.equal(expired.retryAt, nextDay);
  assert.equal(asks, 2);

  // At next UTC midnight, the daily budget resets.
  clock.set(nextDay);
  const afterReset = await reopened.search(
    "alpha",
    page2,
    validPolicy,
    async () => {
      asks++;
      return { ok: true, results: ["alpha-p2-next-day"] };
    },
  );
  assert.equal(afterReset.ok, true);
  assert.equal(afterReset.fromCache, undefined);
  assert.equal(afterReset.fetchedAt, nextDay);
  assert.deepEqual(afterReset.results, ["alpha-p2-next-day"]);
  assert.equal(asks, 3);
  assert.equal(file.state().counts[JSON.stringify(["alpha", "2026-12-31"])], 1);
});

test("preserves zero retention, zero daily limit, and absent daily limit cap", async () => {
  const start = Date.UTC(2026, 11, 30, 8, 0, 0);
  const nextDay = Date.UTC(2026, 11, 31, 0, 0, 0);
  const file = instrumentedFile();
  const clock = instrumentedClock(start);
  const cache = createSearchCache({ file, now: clock.now });
  let asks = 0;

  // keepMs: 0 is valid, saved as 0, and immediately expired on repeat.
  const firstZeroKeep = await cache.search(
    "zero-keep",
    { text: "item" },
    { saveToDisk: true, keepMs: -0, dailyLimit: 5 },
    async () => {
      asks++;
      return { ok: true, results: ["first"] };
    },
  );
  assert.equal(firstZeroKeep.ok, true);
  assert.equal(asks, 1);
  const storedZeroKeep = Object.values(file.state().results)[0];
  assert.equal(Object.is(storedZeroKeep.keepMs, 0), true);

  const secondZeroKeep = await cache.search(
    "zero-keep",
    { text: "item" },
    { saveToDisk: true, keepMs: 0, dailyLimit: 5 },
    async () => {
      asks++;
      return { ok: true, results: ["second"] };
    },
  );
  assert.equal(secondZeroKeep.ok, true);
  assert.equal(secondZeroKeep.fromCache, undefined);
  assert.deepEqual(secondZeroKeep.results, ["second"]);
  assert.equal(asks, 2);

  // dailyLimit: 0 is valid and immediately returns limit-reached with no supplier call.
  const blocked = await cache.search(
    "zero-limit",
    { text: "item" },
    { saveToDisk: true, keepMs: 60_000, dailyLimit: -0 },
    async () => {
      asks++;
      return { ok: true, results: ["never"] };
    },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.message, "Daily search limit reached for zero-limit");
  assert.equal(blocked.retryAt, nextDay);
  assert.equal(asks, 2);
  assert.equal(
    file.state().counts[JSON.stringify(["zero-limit", "2026-12-30"])],
    undefined,
  );

  // Absent dailyLimit (omitted or undefined) imposes no cap.
  const uncappedOmitted = { saveToDisk: false, keepMs: 0 };
  const uncappedUndefined = {
    saveToDisk: false,
    keepMs: 0,
    dailyLimit: undefined,
  };
  for (let i = 0; i < 3; i++) {
    const res = await cache.search(
      "uncapped",
      { text: "item", page: i },
      i % 2 === 0 ? uncappedOmitted : uncappedUndefined,
      async () => {
        asks++;
        return { ok: true, results: [`page-${i}`] };
      },
    );
    assert.equal(res.ok, true);
    assert.deepEqual(res.results, [`page-${i}`]);
  }
  assert.equal(asks, 5);
  assert.equal(
    file.state().counts[JSON.stringify(["uncapped", "2026-12-30"])],
    3,
  );
});

test("nodeCacheFile bytes stay unchanged when invalid policy is rejected", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "reject-invalid-cache-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cachePath = join(root, "cache.json");
  const start = Date.UTC(2026, 11, 30, 12, 0, 0);
  const nextDay = Date.UTC(2026, 11, 31, 0, 0, 0);
  const clock = instrumentedClock(start);
  const cache = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: clock.now,
  });
  let asks = 0;

  await cache.search(
    "disk-source",
    { text: "alpha", page: 1 },
    { saveToDisk: true, keepMs: 10_000, dailyLimit: 1 },
    async () => {
      asks++;
      return { ok: true, results: ["stored"] };
    },
  );
  const beforeBytes = await readFile(cachePath, "utf8");
  const beforeClock = clock.calls;

  await assert.rejects(
    () =>
      cache.search(
        "disk-source",
        { text: "alpha", page: 1 },
        { saveToDisk: true, keepMs: Number.NaN, dailyLimit: 1 },
        async () => {
          asks++;
          return { ok: true, results: ["bad"] };
        },
      ),
    RangeError,
  );
  await assert.rejects(
    () =>
      cache.search(
        "disk-source",
        { text: "alpha", page: 2 },
        { saveToDisk: true, keepMs: 10_000, dailyLimit: "1" },
        async () => {
          asks++;
          return { ok: true, results: ["bad"] };
        },
      ),
    RangeError,
  );

  assert.equal(await readFile(cachePath, "utf8"), beforeBytes);
  assert.equal(clock.calls, beforeClock);
  assert.equal(asks, 1);

  const reopened = createSearchCache({
    file: nodeCacheFile(cachePath),
    now: clock.now,
  });
  const hit = await reopened.search(
    "disk-source",
    { text: "alpha", page: 1 },
    { saveToDisk: true, keepMs: 10_000, dailyLimit: 1 },
    async () => {
      asks++;
      return { ok: true, results: ["miss"] };
    },
  );
  assert.equal(hit.fromCache, true);
  assert.equal(asks, 1);

  clock.set(start + 10_000);
  const limit = await reopened.search(
    "disk-source",
    { text: "alpha", page: 1 },
    { saveToDisk: true, keepMs: 10_000, dailyLimit: 1 },
    async () => {
      asks++;
      return { ok: true, results: ["blocked"] };
    },
  );
  assert.equal(limit.ok, false);
  assert.equal(limit.kind, "limit-reached");
  assert.equal(limit.retryAt, nextDay);
  assert.equal(asks, 1);
});
