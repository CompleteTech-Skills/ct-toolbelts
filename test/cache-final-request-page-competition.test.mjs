import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-source";
const INDEPENDENT_SOURCE = "independent-fixture-source";
const START = Date.UTC(2026, 11, 31, 23, 59);
const RESET = Date.UTC(2027, 0, 1);
const POLICY = { saveToDisk: true, keepMs: 120_000, dailyLimit: 4 };

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function page(page, label) {
  return {
    ok: true,
    results: [label],
    more: page < 2,
    nextPage: page < 2 ? page + 1 : undefined,
    page,
    total: 2,
  };
}

async function exerciseCompetition(t, firstMiss) {
  const temporary = await mkdtemp(
    join(tmpdir(), "cache-final-request-page-competition-"),
  );
  const directory = await realpath(temporary);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cachePath = join(directory, "search-cache.json");
  const clock = { value: START };
  const open = () =>
    createSearchCache({
      file: nodeCacheFile(cachePath),
      now: () => clock.value,
    });
  const firstHandle = open();
  const secondHandle = open();
  const counts = new Map();
  const ask = (source, input, answer) => async () => {
    counts.set(source, (counts.get(source) ?? 0) + 1);
    return typeof answer === "function" ? answer(input) : answer;
  };
  const search = (handle, source, input, answer) =>
    handle.search(source, input, POLICY, ask(source, input, answer));

  const firstPageInput = { text: "shared query", limit: 5, page: 1 };
  const continuationInput = { ...firstPageInput, page: 2 };
  const newQueryInput = { text: "new query", limit: 5, page: 1 };
  const firstPage = await search(
    firstHandle,
    SOURCE,
    firstPageInput,
    page(1, "shared page one"),
  );
  assert.equal(firstPage.fetchedAt, START);
  assert.equal(firstPage.more, true);
  assert.equal(firstPage.nextPage, 2);
  assert.equal(firstPage.page, 1);
  assert.equal(firstPage.total, 2);

  // Use all but one request from the policy's daily allowance.
  for (let used = 1; used < POLICY.dailyLimit - 1; used++) {
    await search(
      firstHandle,
      SOURCE,
      { text: `setup query ${used}`, limit: 5, page: 1 },
      page(1, `setup ${used}`),
    );
  }
  assert.equal(counts.get(SOURCE), POLICY.dailyLimit - 1);

  clock.value += 1_000;
  const held = deferred();
  const started = deferred();
  const continuation = () => {
    counts.set(SOURCE, (counts.get(SOURCE) ?? 0) + 1);
    started.resolve();
    return held.promise;
  };
  const newQuery = () => {
    counts.set(SOURCE, (counts.get(SOURCE) ?? 0) + 1);
    started.resolve();
    return held.promise;
  };
  const winners = {
    continuation: () =>
      firstHandle.search(SOURCE, continuationInput, POLICY, continuation),
    query: () => firstHandle.search(SOURCE, newQueryInput, POLICY, newQuery),
  };
  const loserInputs = {
    continuation: continuationInput,
    query: newQueryInput,
  };
  const winnerPromise = winners[firstMiss]();
  await started.promise;
  const loserName = firstMiss === "continuation" ? "query" : "continuation";
  const loser = await search(secondHandle, SOURCE, loserInputs[loserName], () =>
    assert.fail("the final request was already reserved"),
  );
  assert.deepEqual(loser, {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: RESET,
  });

  const repeatedFirstPage = await search(
    secondHandle,
    SOURCE,
    firstPageInput,
    () => assert.fail("a fresh first page must be reused during the miss"),
  );
  assert.equal(repeatedFirstPage.fromCache, true);
  assert.equal(repeatedFirstPage.fetchedAt, START);
  assert.equal(repeatedFirstPage.more, true);
  assert.equal(repeatedFirstPage.nextPage, 2);
  assert.equal(repeatedFirstPage.page, 1);
  assert.equal(repeatedFirstPage.total, 2);

  const independent = await search(
    secondHandle,
    INDEPENDENT_SOURCE,
    { text: "independent query", limit: 5, page: 1 },
    page(1, "independent result"),
  );
  assert.equal(independent.ok, true);
  assert.equal(counts.get(INDEPENDENT_SOURCE), 1);
  assert.equal(counts.get(SOURCE), POLICY.dailyLimit);

  clock.value += 1_000;
  const winningPage = firstMiss === "continuation" ? 2 : 1;
  const winningInput = loserInputs[firstMiss];
  held.resolve(page(winningPage, `winner ${firstMiss}`));
  const winner = await winnerPromise;
  assert.equal(winner.ok, true);
  assert.equal(winner.fetchedAt, clock.value);
  assert.equal(winner.more, winningPage < 2);
  assert.equal(winner.nextPage, winningPage < 2 ? winningPage + 1 : undefined);
  assert.equal(winner.page, winningPage);
  assert.equal(winner.total, 2);
  assert.equal(counts.get(SOURCE), POLICY.dailyLimit);

  const reopened = open();
  const replayedFirstPage = await search(reopened, SOURCE, firstPageInput, () =>
    assert.fail("the first page must survive reopen"),
  );
  assert.equal(replayedFirstPage.fromCache, true);
  assert.equal(replayedFirstPage.fetchedAt, START);
  assert.equal(replayedFirstPage.more, true);
  assert.equal(replayedFirstPage.nextPage, 2);
  assert.equal(replayedFirstPage.page, 1);
  assert.equal(replayedFirstPage.total, 2);

  const replayedWinner = await search(reopened, SOURCE, winningInput, () =>
    assert.fail("the winning page must survive reopen"),
  );
  assert.equal(replayedWinner.fromCache, true);
  assert.equal(replayedWinner.fetchedAt, winner.fetchedAt);
  assert.equal(replayedWinner.more, winner.more);
  assert.equal(replayedWinner.nextPage, winner.nextPage);
  assert.equal(replayedWinner.page, winner.page);
  assert.equal(replayedWinner.total, winner.total);

  clock.value = RESET + 1_000;
  const nextDay = await search(
    reopened,
    SOURCE,
    { text: "next day query", limit: 5, page: 1 },
    page(1, "next day result"),
  );
  assert.equal(nextDay.ok, true);
  assert.equal(nextDay.fetchedAt, clock.value);
  assert.equal(counts.get(SOURCE), POLICY.dailyLimit + 1);
  const stillFresh = await search(reopened, SOURCE, firstPageInput, () =>
    assert.fail("daily reset must not expire the still-fresh page"),
  );
  assert.equal(stillFresh.fromCache, true);
  assert.equal(stillFresh.fetchedAt, START);
  assert.equal(stillFresh.more, true);
  assert.equal(stillFresh.nextPage, 2);
  assert.equal(counts.get(SOURCE), POLICY.dailyLimit + 1);
}

test("the continuation page can reserve the final daily request", async (t) => {
  await exerciseCompetition(t, "continuation");
});

test("a new query can reserve the final daily request", async (t) => {
  await exerciseCompetition(t, "query");
});
