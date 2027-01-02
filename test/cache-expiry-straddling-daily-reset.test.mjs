import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { explainCacheHitRefreshDue } from "../packages/core/src/cache-hit-refresh-due.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-straddle-source";
const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";

const ORIGINAL_KEEP_MS = 10 * 60_000;
const SHORT_KEEP_MS = 4 * 60_000;
const DAILY_LIMIT = 2;

const PAGE_ONE_FETCHED_AT = Date.UTC(2026, 11, 30, 23, 55, 0, 0);
const PAGE_TWO_FETCHED_AT = Date.UTC(2026, 11, 30, 23, 57, 0, 0);
const PAGE_ONE_EXPIRES_AT = PAGE_ONE_FETCHED_AT + SHORT_KEEP_MS; // 23:59:00Z (before reset)
const RESET_AT = Date.UTC(2026, 11, 31, 0, 0, 0, 0);
const PAGE_TWO_EXPIRES_AT = PAGE_TWO_FETCHED_AT + SHORT_KEEP_MS; // 00:01:00Z (after reset)
const NEXT_RESET_AT = Date.UTC(2027, 0, 1, 0, 0, 0, 0);

const ORIGINAL_POLICY = {
  saveToDisk: true,
  keepMs: ORIGINAL_KEEP_MS,
  dailyLimit: DAILY_LIMIT,
};
const SHORT_POLICY = {
  saveToDisk: true,
  keepMs: SHORT_KEEP_MS,
  dailyLimit: DAILY_LIMIT,
};

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-expiry-straddling-daily-reset-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function input(page) {
  return { text: "fixture query", page };
}

function pageResult(page, version) {
  return [{ id: `${SOURCE}-p${page}-v${version}` }];
}

function limitReached(retryAt) {
  return {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt,
  };
}

test("shortened retention straddling daily reset matches explainCacheHitRefreshDue", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  let now = PAGE_ONE_FETCHED_AT;
  const calls = [];
  const versions = new Map();

  const open = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });

  const ask = (page) => async () => {
    const version = (versions.get(page) ?? 0) + 1;
    versions.set(page, version);
    calls.push({ page, version, at: now });
    return { ok: true, results: pageResult(page, version) };
  };

  // Prime two pages at different timestamps on day one under the longer policy.
  // Both would outlive reset under ORIGINAL_POLICY, but shortening to SHORT_POLICY
  // puts page 1's expiry before RESET_AT and page 2's expiry after RESET_AT.
  now = PAGE_ONE_FETCHED_AT;
  const primedOne = await open().search(
    SOURCE,
    input(1),
    ORIGINAL_POLICY,
    ask(1),
  );
  assert.deepEqual(primedOne, {
    ok: true,
    results: pageResult(1, 1),
    fetchedAt: PAGE_ONE_FETCHED_AT,
  });

  now = PAGE_TWO_FETCHED_AT;
  const primedTwo = await open().search(
    SOURCE,
    input(2),
    ORIGINAL_POLICY,
    ask(2),
  );
  assert.deepEqual(primedTwo, {
    ok: true,
    results: pageResult(2, 1),
    fetchedAt: PAGE_TWO_FETCHED_AT,
  });
  assert.equal(calls.length, 2);

  // One millisecond before page 1's shortened cutoff: both pages remain cached-fresh.
  now = PAGE_ONE_EXPIRES_AT - 1;
  const beforeOneOne = await open().search(
    SOURCE,
    input(1),
    SHORT_POLICY,
    ask(1),
  );
  const beforeOneTwo = await open().search(
    SOURCE,
    input(2),
    SHORT_POLICY,
    ask(2),
  );
  assert.deepEqual(beforeOneOne, {
    ok: true,
    results: pageResult(1, 1),
    fetchedAt: PAGE_ONE_FETCHED_AT,
    fromCache: true,
  });
  assert.deepEqual(beforeOneTwo, {
    ok: true,
    results: pageResult(2, 1),
    fetchedAt: PAGE_TWO_FETCHED_AT,
    fromCache: true,
  });
  assert.equal(calls.length, 2);

  const primedEntries = [
    { source: SOURCE, page: 1, answer: beforeOneOne },
    { source: SOURCE, page: 2, answer: beforeOneTwo },
  ];

  const reportBeforePageOneCutoff = explainCacheHitRefreshDue({
    entries: primedEntries,
    originalPolicy: ORIGINAL_POLICY,
    currentPolicy: SHORT_POLICY,
    now: () => now,
  });
  assert.equal(reportBeforePageOneCutoff.originalKeepMs, ORIGINAL_KEEP_MS);
  assert.equal(reportBeforePageOneCutoff.currentKeepMs, SHORT_KEEP_MS);
  assert.equal(reportBeforePageOneCutoff.effectiveKeepMs, SHORT_KEEP_MS);
  assert.deepEqual(
    reportBeforePageOneCutoff.pages.map((p) => p.status),
    ["cached-fresh", "cached-fresh"],
  );
  assert.deepEqual(
    reportBeforePageOneCutoff.pages.map((p) => p.wouldReuse),
    [true, true],
  );
  assert.deepEqual(
    reportBeforePageOneCutoff.pages.map((p) => p.limitingPolicy),
    ["current", "current"],
  );
  assert.deepEqual(
    reportBeforePageOneCutoff.pages.map((p) => p.expiresAt),
    [PAGE_ONE_EXPIRES_AT, PAGE_TWO_EXPIRES_AT],
  );
  assert.equal(
    reportBeforePageOneCutoff.nextExpiry.expiresAt,
    PAGE_ONE_EXPIRES_AT,
  );
  assert.equal(reportBeforePageOneCutoff.nextExpiry.remainingMs, 1);
  assert.deepEqual(
    reportBeforePageOneCutoff.nextExpiry.pages.map((p) => p.page),
    [1],
  );

  // Exact freshness cutoff for page 1 (before daily reset): page 1 expires and
  // hits the exhausted day-one budget; page 2 remains reusable with no request.
  now = PAGE_ONE_EXPIRES_AT;
  const reportAtPageOneCutoff = explainCacheHitRefreshDue({
    entries: primedEntries,
    originalPolicy: ORIGINAL_POLICY,
    currentPolicy: SHORT_POLICY,
    now: () => now,
  });
  assert.deepEqual(
    reportAtPageOneCutoff.pages.map((p) => p.status),
    ["cached-expired", "cached-fresh"],
  );
  assert.deepEqual(
    reportAtPageOneCutoff.pages.map((p) => p.wouldReuse),
    [false, true],
  );
  assert.deepEqual(
    reportAtPageOneCutoff.pages.map((p) => p.remainingMs),
    [0, PAGE_TWO_EXPIRES_AT - PAGE_ONE_EXPIRES_AT],
  );
  assert.equal(reportAtPageOneCutoff.nextExpiry.expiresAt, PAGE_TWO_EXPIRES_AT);
  assert.deepEqual(
    reportAtPageOneCutoff.nextExpiry.pages.map((p) => p.page),
    [2],
  );

  const atOneOne = await open().search(SOURCE, input(1), SHORT_POLICY, ask(1));
  const atOneTwo = await open().search(SOURCE, input(2), SHORT_POLICY, ask(2));
  assert.deepEqual(atOneOne, limitReached(RESET_AT));
  assert.deepEqual(atOneTwo, {
    ok: true,
    results: pageResult(2, 1),
    fetchedAt: PAGE_TWO_FETCHED_AT,
    fromCache: true,
  });
  assert.equal(calls.length, 2);

  // Last instant before daily reset: same split persists across a fresh reopen.
  now = RESET_AT - 1;
  const reportBeforeReset = explainCacheHitRefreshDue({
    entries: primedEntries,
    originalPolicy: ORIGINAL_POLICY,
    currentPolicy: SHORT_POLICY,
    now: () => now,
  });
  assert.deepEqual(
    reportBeforeReset.pages.map((p) => p.status),
    ["cached-expired", "cached-fresh"],
  );
  assert.deepEqual(
    reportBeforeReset.pages.map((p) => p.wouldReuse),
    [false, true],
  );
  assert.equal(reportBeforeReset.nextExpiry.expiresAt, PAGE_TWO_EXPIRES_AT);
  assert.equal(
    reportBeforeReset.nextExpiry.remainingMs,
    PAGE_TWO_EXPIRES_AT - (RESET_AT - 1),
  );

  const beforeResetOne = await open().search(
    SOURCE,
    input(1),
    SHORT_POLICY,
    ask(1),
  );
  const beforeResetTwo = await open().search(
    SOURCE,
    input(2),
    SHORT_POLICY,
    ask(2),
  );
  assert.deepEqual(beforeResetOne, limitReached(RESET_AT));
  assert.deepEqual(beforeResetTwo, {
    ok: true,
    results: pageResult(2, 1),
    fetchedAt: PAGE_TWO_FETCHED_AT,
    fromCache: true,
  });
  assert.equal(calls.length, 2);

  const outcomeBeforeReset = explainCacheHitRefreshDue({
    entries: [
      { source: SOURCE, page: 1, answer: beforeResetOne },
      { source: SOURCE, page: 2, answer: beforeResetTwo },
    ],
    originalPolicy: ORIGINAL_POLICY,
    currentPolicy: SHORT_POLICY,
    now: () => now,
  });
  assert.deepEqual(
    outcomeBeforeReset.pages.map((p) => p.status),
    ["skipped", "cached-fresh"],
  );
  assert.deepEqual(
    outcomeBeforeReset.pages.map((p) => p.retryAt ?? null),
    [RESET_AT, null],
  );

  const stateBeforeReset = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(stateBeforeReset.counts, {
    [countKey(SOURCE, DAY_ONE)]: DAILY_LIMIT,
  });
  assert.deepEqual(
    Object.values(stateBeforeReset.results)
      .map((entry) => entry.fetchedAt)
      .sort((a, b) => a - b),
    [PAGE_ONE_FETCHED_AT, PAGE_TWO_FETCHED_AT],
  );

  // Exact daily reset: day-two budget opens, so expired page 1 performs one
  // fresh call while still-fresh page 2 is reused without spending budget.
  now = RESET_AT;
  const reportAtReset = explainCacheHitRefreshDue({
    entries: primedEntries,
    originalPolicy: ORIGINAL_POLICY,
    currentPolicy: SHORT_POLICY,
    now: () => now,
  });
  assert.deepEqual(
    reportAtReset.pages.map((p) => p.status),
    ["cached-expired", "cached-fresh"],
  );
  assert.deepEqual(
    reportAtReset.pages.map((p) => p.wouldReuse),
    [false, true],
  );
  assert.equal(reportAtReset.nextExpiry.expiresAt, PAGE_TWO_EXPIRES_AT);
  assert.equal(
    reportAtReset.nextExpiry.remainingMs,
    PAGE_TWO_EXPIRES_AT - RESET_AT,
  );

  const atResetOne = await open().search(
    SOURCE,
    input(1),
    SHORT_POLICY,
    ask(1),
  );
  const atResetTwo = await open().search(
    SOURCE,
    input(2),
    SHORT_POLICY,
    ask(2),
  );
  assert.deepEqual(atResetOne, {
    ok: true,
    results: pageResult(1, 2),
    fetchedAt: RESET_AT,
  });
  assert.deepEqual(atResetTwo, {
    ok: true,
    results: pageResult(2, 1),
    fetchedAt: PAGE_TWO_FETCHED_AT,
    fromCache: true,
  });
  assert.deepEqual(calls, [
    { page: 1, version: 1, at: PAGE_ONE_FETCHED_AT },
    { page: 2, version: 1, at: PAGE_TWO_FETCHED_AT },
    { page: 1, version: 2, at: RESET_AT },
  ]);

  const stateAfterReset = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(stateAfterReset.counts, {
    [countKey(SOURCE, DAY_ONE)]: DAILY_LIMIT,
    [countKey(SOURCE, DAY_TWO)]: 1,
  });
  assert.deepEqual(
    Object.values(stateAfterReset.results)
      .map((entry) => entry.fetchedAt)
      .sort((a, b) => a - b),
    [PAGE_TWO_FETCHED_AT, RESET_AT],
  );

  // One millisecond before page 2's shortened cutoff: both pages are reusable.
  now = PAGE_TWO_EXPIRES_AT - 1;
  const beforeTwoOne = await open().search(
    SOURCE,
    input(1),
    SHORT_POLICY,
    ask(1),
  );
  const beforeTwoTwo = await open().search(
    SOURCE,
    input(2),
    SHORT_POLICY,
    ask(2),
  );
  assert.deepEqual(beforeTwoOne, {
    ok: true,
    results: pageResult(1, 2),
    fetchedAt: RESET_AT,
    fromCache: true,
  });
  assert.deepEqual(beforeTwoTwo, {
    ok: true,
    results: pageResult(2, 1),
    fetchedAt: PAGE_TWO_FETCHED_AT,
    fromCache: true,
  });
  assert.equal(calls.length, 3);

  const dayTwoEntries = [
    { source: SOURCE, page: 1, answer: beforeTwoOne },
    { source: SOURCE, page: 2, answer: beforeTwoTwo },
  ];
  const reportBeforePageTwoCutoff = explainCacheHitRefreshDue({
    entries: dayTwoEntries,
    originalPolicy: ORIGINAL_POLICY,
    currentPolicy: SHORT_POLICY,
    now: () => now,
  });
  assert.deepEqual(
    reportBeforePageTwoCutoff.pages.map((p) => p.status),
    ["cached-fresh", "cached-fresh"],
  );
  assert.deepEqual(
    reportBeforePageTwoCutoff.pages.map((p) => p.expiresAt),
    [RESET_AT + SHORT_KEEP_MS, PAGE_TWO_EXPIRES_AT],
  );
  assert.equal(
    reportBeforePageTwoCutoff.nextExpiry.expiresAt,
    PAGE_TWO_EXPIRES_AT,
  );
  assert.equal(reportBeforePageTwoCutoff.nextExpiry.remainingMs, 1);
  assert.deepEqual(
    reportBeforePageTwoCutoff.nextExpiry.pages.map((p) => p.page),
    [2],
  );

  // Exact freshness cutoff for page 2: page 1 stays reusable while page 2
  // consumes the last remaining day-two request.
  now = PAGE_TWO_EXPIRES_AT;
  const reportAtPageTwoCutoff = explainCacheHitRefreshDue({
    entries: dayTwoEntries,
    originalPolicy: ORIGINAL_POLICY,
    currentPolicy: SHORT_POLICY,
    now: () => now,
  });
  assert.deepEqual(
    reportAtPageTwoCutoff.pages.map((p) => p.status),
    ["cached-fresh", "cached-expired"],
  );
  assert.deepEqual(
    reportAtPageTwoCutoff.pages.map((p) => p.wouldReuse),
    [true, false],
  );
  assert.equal(
    reportAtPageTwoCutoff.nextExpiry.expiresAt,
    RESET_AT + SHORT_KEEP_MS,
  );
  assert.deepEqual(
    reportAtPageTwoCutoff.nextExpiry.pages.map((p) => p.page),
    [1],
  );

  const atTwoOne = await open().search(SOURCE, input(1), SHORT_POLICY, ask(1));
  const atTwoTwo = await open().search(SOURCE, input(2), SHORT_POLICY, ask(2));
  assert.deepEqual(atTwoOne, {
    ok: true,
    results: pageResult(1, 2),
    fetchedAt: RESET_AT,
    fromCache: true,
  });
  assert.deepEqual(atTwoTwo, {
    ok: true,
    results: pageResult(2, 2),
    fetchedAt: PAGE_TWO_EXPIRES_AT,
  });
  assert.deepEqual(calls, [
    { page: 1, version: 1, at: PAGE_ONE_FETCHED_AT },
    { page: 2, version: 1, at: PAGE_TWO_FETCHED_AT },
    { page: 1, version: 2, at: RESET_AT },
    { page: 2, version: 2, at: PAGE_TWO_EXPIRES_AT },
  ]);

  // Reopen again to confirm persisted timestamps and zero remaining day-two budget.
  now = PAGE_TWO_EXPIRES_AT + 1;
  const persistedState = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(persistedState.counts, {
    [countKey(SOURCE, DAY_ONE)]: DAILY_LIMIT,
    [countKey(SOURCE, DAY_TWO)]: DAILY_LIMIT,
  });
  assert.deepEqual(
    Object.values(persistedState.results)
      .map((entry) => entry.fetchedAt)
      .sort((a, b) => a - b),
    [RESET_AT, PAGE_TWO_EXPIRES_AT],
  );

  const reopenedOne = await open().search(
    SOURCE,
    input(1),
    SHORT_POLICY,
    ask(1),
  );
  const reopenedTwo = await open().search(
    SOURCE,
    input(2),
    SHORT_POLICY,
    ask(2),
  );
  const reopenedThree = await open().search(
    SOURCE,
    input(3),
    SHORT_POLICY,
    ask(3),
  );
  assert.deepEqual(reopenedOne, {
    ok: true,
    results: pageResult(1, 2),
    fetchedAt: RESET_AT,
    fromCache: true,
  });
  assert.deepEqual(reopenedTwo, {
    ok: true,
    results: pageResult(2, 2),
    fetchedAt: PAGE_TWO_EXPIRES_AT,
    fromCache: true,
  });
  assert.deepEqual(reopenedThree, limitReached(NEXT_RESET_AT));
  assert.equal(calls.length, 4);
});
