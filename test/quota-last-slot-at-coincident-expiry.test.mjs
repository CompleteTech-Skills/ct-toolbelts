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

const SOURCE = "fixture-quota-source";
const DAY_ONE = "2026-12-30";
const DAY_TWO = "2026-12-31";
const KEEP_MS = 4 * 60_000;
const FETCHED_AT = Date.UTC(2026, 11, 30, 23, 55, 0);
const FRESH_FETCHED_AT = Date.UTC(2026, 11, 30, 23, 57, 0);
const EXPIRES_AT = FETCHED_AT + KEEP_MS;
const RESET_AT = Date.UTC(2026, 11, 31, 0, 0, 0);
const POLICY = { saveToDisk: true, keepMs: KEEP_MS, dailyLimit: 4 };

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "quota-last-slot-at-coincident-expiry-")),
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

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function pageResult(page, version) {
  return [{ id: `${SOURCE}-p${page}-v${version}` }];
}

const SCENARIOS = [
  {
    name: "first expiring page wins with a non-empty result",
    winner: 1,
    loser: 2,
    winnerResults: pageResult(1, 2),
  },
  {
    name: "second expiring page wins with a non-empty result",
    winner: 2,
    loser: 1,
    winnerResults: pageResult(2, 2),
  },
  {
    name: "first expiring page wins with an empty result",
    winner: 1,
    loser: 2,
    winnerResults: [],
  },
  {
    name: "second expiring page wins with an empty result",
    winner: 2,
    loser: 1,
    winnerResults: [],
  },
];

test("last daily cache slot at coincident expiry across reopened handles", async (t) => {
  for (const scenario of SCENARIOS) {
    await t.test(scenario.name, async (sub) => {
      const cachePath = join(await sandbox(sub), "cache.json");
      let now = FETCHED_AT;
      const calls = [];
      const open = () =>
        createSearchCache({
          file: nodeCacheFile(cachePath),
          now: () => now,
        });
      const ask = (page, results) => async () => {
        calls.push({ page, at: now });
        return { ok: true, results };
      };

      // Seed pages 1 and 2 at the same timestamp so they expire together, and
      // page 3 later so it remains fresh past the next UTC day rollover.
      now = FETCHED_AT;
      await open().search(SOURCE, input(1), POLICY, ask(1, pageResult(1, 1)));
      await open().search(SOURCE, input(2), POLICY, ask(2, pageResult(2, 1)));
      now = FRESH_FETCHED_AT;
      await open().search(SOURCE, input(3), POLICY, ask(3, pageResult(3, 1)));
      assert.equal(calls.length, 3);

      // Before expiry, all three pages are cache hits and explainCacheHitRefreshDue
      // identifies pages 1 and 2 as the shared earliest expiry group.
      now = EXPIRES_AT - 1;
      const warmedEntries = [];
      for (const page of [1, 2, 3]) {
        const answer = await open().search(
          SOURCE,
          input(page),
          POLICY,
          ask(page, pageResult(page, 99)),
        );
        assert.equal(answer.fromCache, true);
        warmedEntries.push({ source: SOURCE, page, answer });
      }
      assert.equal(calls.length, 3);

      const beforeExpiry = explainCacheHitRefreshDue({
        entries: warmedEntries,
        originalPolicy: POLICY,
        currentPolicy: POLICY,
        now: () => now,
      });
      assert.equal(beforeExpiry.nextExpiry.expiresAt, EXPIRES_AT);
      assert.equal(beforeExpiry.nextExpiry.remainingMs, 1);
      const expiringPages = beforeExpiry.nextExpiry.pages.map(
        (entry) => entry.page,
      );
      assert.deepEqual(expiringPages, [1, 2]);
      assert.ok(expiringPages.includes(scenario.winner));
      assert.ok(expiringPages.includes(scenario.loser));
      assert.equal(beforeExpiry.pages[2].status, "cached-fresh");
      assert.equal(beforeExpiry.pages[2].expiresAt, FRESH_FETCHED_AT + KEEP_MS);

      // Advance to the exact derived expiry boundary: only pages 1 and 2 expire.
      now = beforeExpiry.nextExpiry.expiresAt;
      calls.length = 0;

      const atExpiry = explainCacheHitRefreshDue({
        entries: warmedEntries,
        originalPolicy: POLICY,
        currentPolicy: POLICY,
        now: () => now,
      });
      assert.deepEqual(
        atExpiry.pages.map((entry) => entry.status),
        ["cached-expired", "cached-expired", "cached-fresh"],
      );
      assert.deepEqual(
        atExpiry.pages.map((entry) => entry.wouldReuse),
        [false, false, true],
      );
      assert.deepEqual(
        atExpiry.nextExpiry.pages.map((entry) => entry.page),
        [3],
      );

      // Force the chosen winner to claim the last daily slot first while its
      // callback is paused, then invoke the loser through a separate reopened handle.
      const winnerStarted = deferred();
      const winnerRelease = deferred();
      const winnerPromise = open().search(
        SOURCE,
        input(scenario.winner),
        POLICY,
        async () => {
          calls.push({ page: scenario.winner, at: now });
          winnerStarted.resolve();
          await winnerRelease.promise;
          return { ok: true, results: scenario.winnerResults };
        },
      );
      await winnerStarted.promise;

      const loserAnswer = await open().search(
        SOURCE,
        input(scenario.loser),
        POLICY,
        ask(scenario.loser, pageResult(scenario.loser, 2)),
      );
      assert.deepEqual(loserAnswer, {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${SOURCE}`,
        retryAt: RESET_AT,
      });

      winnerRelease.resolve();
      const winnerAnswer = await winnerPromise;
      assert.deepEqual(winnerAnswer, {
        ok: true,
        results: scenario.winnerResults,
        fetchedAt: now,
      });
      assert.deepEqual(calls, [{ page: scenario.winner, at: EXPIRES_AT }]);

      // Reopen independent handles later on the same UTC day: winner persists
      // (even when empty), loser remains blocked by the daily limit, and page 3
      // is still reused without making any outbound request.
      now = EXPIRES_AT + 1;
      const persistedWinner = await open().search(
        SOURCE,
        input(scenario.winner),
        POLICY,
        ask(scenario.winner, pageResult(scenario.winner, 99)),
      );
      assert.deepEqual(persistedWinner, {
        ok: true,
        results: scenario.winnerResults,
        fetchedAt: EXPIRES_AT,
        fromCache: true,
      });

      const stillBlockedLoser = await open().search(
        SOURCE,
        input(scenario.loser),
        POLICY,
        ask(scenario.loser, pageResult(scenario.loser, 99)),
      );
      assert.deepEqual(stillBlockedLoser, {
        ok: false,
        kind: "limit-reached",
        message: `Daily search limit reached for ${SOURCE}`,
        retryAt: RESET_AT,
      });

      const freshPageThree = await open().search(
        SOURCE,
        input(3),
        POLICY,
        ask(3, pageResult(3, 99)),
      );
      assert.deepEqual(freshPageThree, {
        ok: true,
        results: pageResult(3, 1),
        fetchedAt: FRESH_FETCHED_AT,
        fromCache: true,
      });
      assert.deepEqual(calls, [{ page: scenario.winner, at: EXPIRES_AT }]);

      const beforeResetState = JSON.parse(await readFile(cachePath, "utf8"));
      assert.deepEqual(beforeResetState.counts, {
        [countKey(SOURCE, DAY_ONE)]: POLICY.dailyLimit,
      });
      assert.equal(Object.values(beforeResetState.results).length, 2);
      assert.deepEqual(
        Object.values(beforeResetState.results)
          .map((entry) => entry.answer.results)
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
        [scenario.winnerResults, pageResult(3, 1)].sort((a, b) =>
          JSON.stringify(a).localeCompare(JSON.stringify(b)),
        ),
      );

      // Advance to the next UTC day: only the still-expired loser needs a request.
      now = RESET_AT;
      calls.length = 0;

      const winnerNextDay = await open().search(
        SOURCE,
        input(scenario.winner),
        POLICY,
        ask(scenario.winner, pageResult(scenario.winner, 3)),
      );
      assert.deepEqual(winnerNextDay, {
        ok: true,
        results: scenario.winnerResults,
        fetchedAt: EXPIRES_AT,
        fromCache: true,
      });

      const pageThreeNextDay = await open().search(
        SOURCE,
        input(3),
        POLICY,
        ask(3, pageResult(3, 3)),
      );
      assert.deepEqual(pageThreeNextDay, {
        ok: true,
        results: pageResult(3, 1),
        fetchedAt: FRESH_FETCHED_AT,
        fromCache: true,
      });

      const loserNextDay = await open().search(
        SOURCE,
        input(scenario.loser),
        POLICY,
        ask(scenario.loser, pageResult(scenario.loser, 2)),
      );
      assert.deepEqual(loserNextDay, {
        ok: true,
        results: pageResult(scenario.loser, 2),
        fetchedAt: RESET_AT,
      });

      assert.deepEqual(calls, [{ page: scenario.loser, at: RESET_AT }]);

      const afterResetState = JSON.parse(await readFile(cachePath, "utf8"));
      assert.deepEqual(afterResetState.counts, {
        [countKey(SOURCE, DAY_ONE)]: POLICY.dailyLimit,
        [countKey(SOURCE, DAY_TWO)]: 1,
      });
      assert.equal(Object.values(afterResetState.results).length, 3);
    });
  }
});
