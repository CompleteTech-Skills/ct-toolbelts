import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const DAY_TWO_MIDNIGHT = Date.UTC(2026, 11, 31, 0, 0, 0);
const DAY_THREE_MIDNIGHT = Date.UTC(2027, 0, 1, 0, 0, 0);
const KEEP_MS = 120_000;

const T_OWNER_A_PAGE_1 = Date.UTC(2026, 11, 30, 23, 59, 0);
const T_OWNER_B_PAGE_1 = Date.UTC(2026, 11, 30, 23, 59, 30);
const T_SOURCE_B_PAGE_1 = Date.UTC(2026, 11, 30, 23, 59, 40);
const T_CONTINUATION_FAIL = Date.UTC(2026, 11, 30, 23, 59, 50);
const RETRY_AT = Date.UTC(2026, 11, 31, 0, 0, 30);

const BASE_QUERY = { text: "tool-check", limit: 5 };

function createClock(startMs) {
  let current = startMs;
  return {
    now: () => current,
    advanceTo(nextMs) {
      assert.equal(
        nextMs >= current,
        true,
        `expected clock not to move backwards from ${current} to ${nextMs}`,
      );
      current = nextMs;
      return current;
    },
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

function countKey(source, utcDay) {
  return JSON.stringify([source, utcDay]);
}

function listing(source, owner, page, label) {
  return {
    source,
    name: `${source}:${owner}:page-${page}:${label}`,
    listingUrl: `https://example.test/${source}/${owner}/${page}/${label}`,
    scores: [],
  };
}

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "quota-page-retry-policy-cut-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readState(cachePath) {
  return JSON.parse(await readFile(cachePath, "utf8"));
}

function assertBackoffRefusal(answer, source, retryAt) {
  assert.deepEqual(answer, {
    ok: false,
    kind: "limit-reached",
    message: `Search source ${source} asked to wait`,
    retryAt,
  });
}

function assertDailyLimitRefusal(answer, source, retryAt) {
  assert.deepEqual(answer, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${source}`,
    retryAt,
  });
}

test("continuation cross-midnight retry-after interacts with reduced allowance on reopen", async (t) => {
  const cachePath = join(await sandbox(t), "cache.json");
  const clock = createClock(T_OWNER_A_PAGE_1);
  const connectorCalls = [];

  let nextSourceAPage2Reply = () => ({
    ok: false,
    kind: "limit-reached",
    message: "source-a rate limit across midnight",
    retryAt: RETRY_AT,
  });

  const sourceAConnector = {
    source: "source-a",
    async search(input) {
      connectorCalls.push({
        source: "source-a",
        owner: input.owner,
        page: input.page,
        at: clock.now(),
      });
      if (input.owner === "owner-a" && input.page === 2) {
        return nextSourceAPage2Reply();
      }
      return {
        ok: true,
        results: [listing("source-a", input.owner, input.page, "live")],
        more: input.page === 1,
        dropped: 0,
      };
    },
  };

  const sourceBConnector = {
    source: "source-b",
    async search(input) {
      connectorCalls.push({
        source: "source-b",
        owner: input.owner,
        page: input.page,
        at: clock.now(),
      });
      return {
        ok: true,
        results: [listing("source-b", input.owner, input.page, "live")],
        more: input.page === 1,
        dropped: 0,
      };
    },
  };

  const openCache = () =>
    createSearchCache({
      file: nodeCacheFile(cachePath),
      now: clock.now,
    });

  const policyAInitial = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 3 };
  const policyACut = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 1 };
  const policyB = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 2 };

  const ownerAPage1Input = { ...BASE_QUERY, owner: "owner-a", page: 1 };
  const ownerAPage2Input = { ...BASE_QUERY, owner: "owner-a", page: 2 };
  const ownerBPage1Input = { ...BASE_QUERY, owner: "owner-b", page: 1 };
  const ownerBPage2Input = { ...BASE_QUERY, owner: "owner-b", page: 2 };
  const sourceBPage1Input = { ...BASE_QUERY, owner: "owner-a", page: 1 };
  const sourceBPage2Input = { ...BASE_QUERY, owner: "owner-a", page: 2 };
  const sourceBPage3Input = { ...BASE_QUERY, owner: "owner-a", page: 3 };

  // Seed fresh first page for owner-a on source-a.
  const initialCache = openCache();
  const initialSourceA = createCachedSourceSearch(
    sourceAConnector,
    initialCache,
    policyAInitial,
  );
  const initialSourceB = createCachedSourceSearch(
    sourceBConnector,
    initialCache,
    policyB,
  );

  const seedOwnerAPage1 = await initialSourceA.search(ownerAPage1Input);
  assert.equal(seedOwnerAPage1.ok, true);
  assert.equal(seedOwnerAPage1.more, true);

  // Seed another owner's cached page on source-a at a distinct timestamp.
  clock.advanceTo(T_OWNER_B_PAGE_1);
  const seedOwnerBPage1 = await initialSourceA.search(ownerBPage1Input);
  assert.equal(seedOwnerBPage1.ok, true);
  assert.equal(seedOwnerBPage1.more, true);

  // Seed source-b page 1 independently.
  clock.advanceTo(T_SOURCE_B_PAGE_1);
  const seedSourceBPage1 = await initialSourceB.search(sourceBPage1Input);
  assert.equal(seedSourceBPage1.ok, true);
  assert.equal(seedSourceBPage1.more, true);

  // Continue pagination: source-a page 2 fails with retryAt spanning midnight,
  // while source-b page 2 succeeds independently.
  clock.advanceTo(T_CONTINUATION_FAIL);
  const continued = await continueSourcePages(
    [initialSourceA, initialSourceB],
    { ...BASE_QUERY, owner: "owner-a" },
    {
      progress: [
        {
          source: "source-a",
          page: 1,
          results: seedOwnerAPage1.results,
          more: true,
        },
        {
          source: "source-b",
          page: 1,
          results: seedSourceBPage1.results,
          more: true,
        },
      ],
      skipped: [],
    },
    { timeLimitMs: 1_000 },
  );

  assert.deepEqual(continued.skipped, [
    {
      source: "source-a",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: RETRY_AT,
    },
  ]);
  assert.deepEqual(
    continued.found.map(({ source, results }) => [
      source,
      results.map(({ name }) => name),
    ]),
    [
      ["source-a", ["source-a:owner-a:page-1:live"]],
      [
        "source-b",
        ["source-b:owner-a:page-1:live", "source-b:owner-a:page-2:live"],
      ],
    ],
  );

  const afterFail = await readState(cachePath);
  assert.deepEqual(afterFail.blocks, { "source-a": RETRY_AT });
  assert.deepEqual(afterFail.counts, {
    [countKey("source-a", DAY_ONE)]: 3,
    [countKey("source-b", DAY_ONE)]: 2,
  });

  // Reopen just before UTC midnight with source-a's daily allowance cut from 3 to 1.
  clock.advanceTo(DAY_TWO_MIDNIGHT - 1);
  const beforeMidnight = openCache();

  const cachedOwnerAPreMidnight = await beforeMidnight.search(
    "source-a",
    ownerAPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage1Input),
  );
  assert.equal(cachedOwnerAPreMidnight.ok, true);
  assert.equal(cachedOwnerAPreMidnight.fromCache, true);
  assert.equal(cachedOwnerAPreMidnight.fetchedAt, T_OWNER_A_PAGE_1);

  const cachedOwnerBPreMidnight = await beforeMidnight.search(
    "source-a",
    ownerBPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage1Input),
  );
  assert.equal(cachedOwnerBPreMidnight.ok, true);
  assert.equal(cachedOwnerBPreMidnight.fromCache, true);
  assert.equal(cachedOwnerBPreMidnight.fetchedAt, T_OWNER_B_PAGE_1);

  const refusedOwnerAPreMidnight = await beforeMidnight.search(
    "source-a",
    ownerAPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage2Input),
  );
  assertBackoffRefusal(refusedOwnerAPreMidnight, "source-a", RETRY_AT);

  const refusedOwnerBPreMidnight = await beforeMidnight.search(
    "source-a",
    ownerBPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage2Input),
  );
  assertBackoffRefusal(refusedOwnerBPreMidnight, "source-a", RETRY_AT);

  const cachedSourceBPreMidnight = await beforeMidnight.search(
    "source-b",
    sourceBPage1Input,
    policyB,
    () => sourceBConnector.search(sourceBPage1Input),
  );
  assert.equal(cachedSourceBPreMidnight.ok, true);
  assert.equal(cachedSourceBPreMidnight.fromCache, true);
  assert.equal(cachedSourceBPreMidnight.fetchedAt, T_SOURCE_B_PAGE_1);

  // Advance to UTC midnight: day-two allowance resets, but retryAt still blocks source-a.
  clock.advanceTo(DAY_TWO_MIDNIGHT);
  const atMidnight = openCache();

  const refusedAtMidnight = await atMidnight.search(
    "source-a",
    ownerAPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage2Input),
  );
  assertBackoffRefusal(refusedAtMidnight, "source-a", RETRY_AT);

  const cachedAtMidnight = await atMidnight.search(
    "source-a",
    ownerAPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage1Input),
  );
  assert.equal(cachedAtMidnight.ok, true);
  assert.equal(cachedAtMidnight.fromCache, true);
  assert.equal(cachedAtMidnight.fetchedAt, T_OWNER_A_PAGE_1);

  // Source-b is independent and uses its new day-two allowance right at midnight.
  const sourceBDayTwoFirst = await atMidnight.search(
    "source-b",
    sourceBPage3Input,
    policyB,
    () => sourceBConnector.search(sourceBPage3Input),
  );
  assert.equal(sourceBDayTwoFirst.ok, true);
  assert.equal(sourceBDayTwoFirst.fromCache, undefined);
  assert.equal(sourceBDayTwoFirst.fetchedAt, DAY_TWO_MIDNIGHT);

  // One millisecond before retryAt, source-a is still blocked by its backoff deadline.
  clock.advanceTo(RETRY_AT - 1);
  const stillBackingOff = await atMidnight.search(
    "source-a",
    ownerBPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage2Input),
  );
  assertBackoffRefusal(stillBackingOff, "source-a", RETRY_AT);

  // At retryAt, reopen two handles competing for source-a's single reduced day-two slot.
  clock.advanceTo(RETRY_AT);
  const handleA = openCache();
  const handleB = openCache();

  const winnerStarted = deferred();
  const winnerReply = deferred();
  nextSourceAPage2Reply = () => {
    winnerStarted.resolve();
    return winnerReply.promise;
  };

  const winnerPromise = handleA.search(
    "source-a",
    ownerAPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage2Input),
  );
  await winnerStarted.promise;

  // Verify the winning caller already reserved the sole day-two slot on disk.
  const duringContention = await readState(cachePath);
  assert.equal(duringContention.counts[countKey("source-a", DAY_TWO)], 1);

  // The competing caller is refused for daily quota without reaching the connector.
  const loserAnswer = await handleB.search(
    "source-a",
    ownerBPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage2Input),
  );
  assertDailyLimitRefusal(loserAnswer, "source-a", DAY_THREE_MIDNIGHT);

  // Fresh cached pages stay reusable while the sole slot is in flight.
  const cachedDuringContention = await handleB.search(
    "source-a",
    ownerBPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage1Input),
  );
  assert.equal(cachedDuringContention.ok, true);
  assert.equal(cachedDuringContention.fromCache, true);
  assert.equal(cachedDuringContention.fetchedAt, T_OWNER_B_PAGE_1);

  winnerReply.resolve({
    ok: true,
    results: [listing("source-a", "owner-a", 2, "recovered")],
    more: false,
  });
  const winnerAnswer = await winnerPromise;
  assert.equal(winnerAnswer.ok, true);
  assert.equal(winnerAnswer.fromCache, undefined);
  assert.equal(winnerAnswer.fetchedAt, RETRY_AT);

  const afterRecovery = await readState(cachePath);
  assert.deepEqual(afterRecovery.blocks, {});
  assert.equal(afterRecovery.counts[countKey("source-a", DAY_TWO)], 1);

  // At owner-a page 1 expiry, it cannot refetch under the exhausted reduced limit,
  // while owner-b page 1 and owner-a page 2 remain fresh.
  clock.advanceTo(T_OWNER_A_PAGE_1 + KEEP_MS);
  const expiredOwnerA = await handleB.search(
    "source-a",
    ownerAPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage1Input),
  );
  assertDailyLimitRefusal(expiredOwnerA, "source-a", DAY_THREE_MIDNIGHT);

  const stillFreshOwnerB = await handleB.search(
    "source-a",
    ownerBPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage1Input),
  );
  assert.equal(stillFreshOwnerB.ok, true);
  assert.equal(stillFreshOwnerB.fromCache, true);
  assert.equal(stillFreshOwnerB.fetchedAt, T_OWNER_B_PAGE_1);

  const stillFreshRecoveredPage2 = await handleB.search(
    "source-a",
    ownerAPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage2Input),
  );
  assert.equal(stillFreshRecoveredPage2.ok, true);
  assert.equal(stillFreshRecoveredPage2.fromCache, true);
  assert.equal(stillFreshRecoveredPage2.fetchedAt, RETRY_AT);

  // One millisecond before owner-b page 1 expiry, it is still served from cache.
  clock.advanceTo(T_OWNER_B_PAGE_1 + KEEP_MS - 1);
  const barelyFreshOwnerB = await handleB.search(
    "source-a",
    ownerBPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage1Input),
  );
  assert.equal(barelyFreshOwnerB.ok, true);
  assert.equal(barelyFreshOwnerB.fromCache, true);
  assert.equal(barelyFreshOwnerB.fetchedAt, T_OWNER_B_PAGE_1);

  // At owner-b page 1 expiry, it is refused for daily quota while page 2 stays fresh.
  clock.advanceTo(T_OWNER_B_PAGE_1 + KEEP_MS);
  const expiredOwnerB = await handleB.search(
    "source-a",
    ownerBPage1Input,
    policyACut,
    () => sourceAConnector.search(ownerBPage1Input),
  );
  assertDailyLimitRefusal(expiredOwnerB, "source-a", DAY_THREE_MIDNIGHT);

  const page2StillFreshAfterOwnerBExpiry = await handleB.search(
    "source-a",
    ownerAPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage2Input),
  );
  assert.equal(page2StillFreshAfterOwnerBExpiry.ok, true);
  assert.equal(page2StillFreshAfterOwnerBExpiry.fromCache, true);
  assert.equal(page2StillFreshAfterOwnerBExpiry.fetchedAt, RETRY_AT);

  // Source-b's page 2 from day one is still fresh at this point.
  const sourceBPage2Cached = await handleB.search(
    "source-b",
    sourceBPage2Input,
    policyB,
    () => sourceBConnector.search(sourceBPage2Input),
  );
  assert.equal(sourceBPage2Cached.ok, true);
  assert.equal(sourceBPage2Cached.fromCache, true);
  assert.equal(sourceBPage2Cached.fetchedAt, T_CONTINUATION_FAIL);

  // At recovered page 2 expiry, it is refused for daily quota while source-b uses its second day-two slot.
  const page2Expiry = RETRY_AT + KEEP_MS;
  clock.advanceTo(page2Expiry);
  const expiredPage2 = await handleB.search(
    "source-a",
    ownerAPage2Input,
    policyACut,
    () => sourceAConnector.search(ownerAPage2Input),
  );
  assertDailyLimitRefusal(expiredPage2, "source-a", DAY_THREE_MIDNIGHT);

  const sourceBDayTwoSecond = await handleB.search(
    "source-b",
    sourceBPage1Input,
    policyB,
    () => sourceBConnector.search(sourceBPage1Input),
  );
  assert.equal(sourceBDayTwoSecond.ok, true);
  assert.equal(sourceBDayTwoSecond.fromCache, undefined);
  assert.equal(sourceBDayTwoSecond.fetchedAt, page2Expiry);

  // Check the exact sequence of requests that reached each fake connector.
  assert.deepEqual(connectorCalls, [
    {
      source: "source-a",
      owner: "owner-a",
      page: 1,
      at: T_OWNER_A_PAGE_1,
    },
    {
      source: "source-a",
      owner: "owner-b",
      page: 1,
      at: T_OWNER_B_PAGE_1,
    },
    {
      source: "source-b",
      owner: "owner-a",
      page: 1,
      at: T_SOURCE_B_PAGE_1,
    },
    {
      source: "source-a",
      owner: "owner-a",
      page: 2,
      at: T_CONTINUATION_FAIL,
    },
    {
      source: "source-b",
      owner: "owner-a",
      page: 2,
      at: T_CONTINUATION_FAIL,
    },
    {
      source: "source-b",
      owner: "owner-a",
      page: 3,
      at: DAY_TWO_MIDNIGHT,
    },
    {
      source: "source-a",
      owner: "owner-a",
      page: 2,
      at: RETRY_AT,
    },
    {
      source: "source-b",
      owner: "owner-a",
      page: 1,
      at: page2Expiry,
    },
  ]);

  const finalState = await readState(cachePath);
  assert.deepEqual(finalState.blocks, {});
  assert.deepEqual(finalState.counts, {
    [countKey("source-a", DAY_ONE)]: 3,
    [countKey("source-b", DAY_ONE)]: 2,
    [countKey("source-a", DAY_TWO)]: 1,
    [countKey("source-b", DAY_TWO)]: 2,
  });
});
