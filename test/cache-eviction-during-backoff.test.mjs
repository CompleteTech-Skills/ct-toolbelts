import test from "node:test";
import assert from "node:assert/strict";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

function memoryCacheFile() {
  let text = undefined;
  let failNextReplace = undefined;
  let replaceCount = 0;

  return {
    get text() {
      return text;
    },
    get replaceCount() {
      return replaceCount;
    },
    failNextReplaceWith(error) {
      failNextReplace = error;
    },
    async read() {
      return text;
    },
    async replace(next) {
      replaceCount++;
      if (failNextReplace !== undefined) {
        const error = failNextReplace;
        failNextReplace = undefined;
        throw error;
      }
      text = next;
    },
  };
}

function makeFakeRequester(overrides = {}) {
  const calls = [];
  const counts = new Map();

  function count(source) {
    return counts.get(source) ?? 0;
  }

  function ask(source, input, getNow) {
    return async () => {
      const requestNumber = count(source) + 1;
      counts.set(source, requestNumber);
      const entry = {
        source,
        text: input.text,
        page: input.page ?? 1,
        requestNumber,
        at: getNow(),
      };
      calls.push(entry);

      const override = overrides[`${source}:${input.text}:${input.page ?? 1}`];
      if (typeof override === "function") return override(entry);

      return {
        ok: true,
        results: [
          {
            source,
            query: input.text,
            page: input.page ?? 1,
            requestNumber,
          },
        ],
      };
    };
  }

  return { calls, count, ask };
}

test("clearing saved answers preserves daily usage and active retry deadline across reopen and day rollover", async () => {
  const file = memoryCacheFile();
  let now = Date.UTC(2026, 11, 30, 23, 50, 0);
  const dayBoundary = Date.UTC(2026, 11, 31, 0, 0, 0);
  const retryAt = Date.UTC(2026, 11, 31, 0, 15, 0);
  const nextDayBoundary = Date.UTC(2027, 0, 1, 0, 0, 0);

  const alphaPolicy = { saveToDisk: true, keepMs: 60 * 60_000, dailyLimit: 3 };
  const betaPolicy = { saveToDisk: true, keepMs: 60 * 60_000, dailyLimit: 2 };

  const requester = makeFakeRequester({
    "alpha:guide:2": () => ({
      ok: false,
      kind: "rate-limited",
      message: "alpha asked to pause",
      retryAt,
    }),
  });

  const first = createSearchCache({ file, now: () => now });
  const run = (cache, source, input, policy) =>
    cache.search(
      source,
      input,
      policy,
      requester.ask(source, input, () => now),
    );

  const alphaQ1 = { text: "guide", page: 1 };
  const alphaQ2 = { text: "checklist", page: 1 };
  const alphaPage2 = { text: "guide", page: 2 };
  const alphaUncached = { text: "audit", page: 1 };
  const betaQ1 = { text: "guide", page: 1 };
  const betaQ2 = { text: "checklist", page: 1 };

  // Prime multiple queries on alpha and an unrelated query on beta.
  const primedAlphaQ1 = await run(first, "alpha", alphaQ1, alphaPolicy);
  const primedAlphaQ2 = await run(first, "alpha", alphaQ2, alphaPolicy);
  const primedBetaQ1 = await run(first, "beta", betaQ1, betaPolicy);

  assert.equal(primedAlphaQ1.ok, true);
  assert.equal(primedAlphaQ1.fetchedAt, now);
  assert.equal(primedAlphaQ1.fromCache, undefined);
  assert.equal(primedAlphaQ2.ok, true);
  assert.equal(primedBetaQ1.ok, true);
  assert.equal(requester.count("alpha"), 2);
  assert.equal(requester.count("beta"), 1);

  // Confirm primed queries are served from cache without new requests.
  const hitAlphaQ1 = await run(first, "alpha", alphaQ1, alphaPolicy);
  const hitBetaQ1 = await run(first, "beta", betaQ1, betaPolicy);
  assert.equal(hitAlphaQ1.fromCache, true);
  assert.equal(hitBetaQ1.fromCache, true);
  assert.deepEqual(hitAlphaQ1.results, primedAlphaQ1.results);
  assert.deepEqual(hitBetaQ1.results, primedBetaQ1.results);
  assert.equal(requester.count("alpha"), 2);
  assert.equal(requester.count("beta"), 1);

  // Receive a retry deadline on a different page of the primed query.
  now += 60_000;
  const backoff = await run(first, "alpha", alphaPage2, alphaPolicy);
  assert.deepEqual(backoff, {
    ok: false,
    kind: "rate-limited",
    message: "alpha asked to pause",
    retryAt,
  });
  assert.equal(requester.count("alpha"), 3);

  // Failed clear must leave persisted answers, daily counts, and retry block intact.
  const snapshotBeforeFailedClear = file.text;
  file.failNextReplaceWith(new Error("simulated clear failure"));
  await assert.rejects(() => first.clear(), /simulated clear failure/);
  assert.equal(file.text, snapshotBeforeFailedClear);

  const stillCachedAlpha = await run(first, "alpha", alphaQ1, alphaPolicy);
  const stillCachedBeta = await run(first, "beta", betaQ1, betaPolicy);
  assert.equal(stillCachedAlpha.fromCache, true);
  assert.equal(stillCachedBeta.fromCache, true);
  assert.deepEqual(stillCachedAlpha.results, primedAlphaQ1.results);
  assert.deepEqual(stillCachedBeta.results, primedBetaQ1.results);

  const blockedAfterFailedClear = await run(
    first,
    "alpha",
    alphaUncached,
    alphaPolicy,
  );
  assert.equal(blockedAfterFailedClear.ok, false);
  assert.equal(blockedAfterFailedClear.kind, "limit-reached");
  assert.equal(blockedAfterFailedClear.retryAt, retryAt);
  assert.equal(requester.count("alpha"), 3);
  assert.equal(requester.count("beta"), 1);

  // Clear saved answers successfully and reopen from another handle.
  await first.clear();
  const reopened = createSearchCache({ file, now: () => now });

  // Alpha's cleared queries miss cache and cannot bypass the active retry block.
  for (const input of [alphaQ1, alphaQ2, alphaPage2]) {
    const blocked = await run(reopened, "alpha", input, alphaPolicy);
    assert.equal(blocked.ok, false);
    assert.equal(blocked.kind, "limit-reached");
    assert.equal(blocked.retryAt, retryAt);
  }
  assert.equal(requester.count("alpha"), 3);

  // Unrelated source beta is unaffected by alpha's block, but keeps its daily usage.
  const refreshedBetaQ1 = await run(reopened, "beta", betaQ1, betaPolicy);
  assert.equal(refreshedBetaQ1.ok, true);
  assert.equal(refreshedBetaQ1.fromCache, undefined);
  assert.equal(refreshedBetaQ1.results[0].requestNumber, 2);
  assert.equal(requester.count("beta"), 2);

  const betaDailyLimitHit = await run(reopened, "beta", betaQ2, betaPolicy);
  assert.equal(betaDailyLimitHit.ok, false);
  assert.equal(betaDailyLimitHit.kind, "limit-reached");
  assert.equal(betaDailyLimitHit.retryAt, dayBoundary);
  assert.equal(requester.count("beta"), 2);

  // Cross the UTC day boundary while alpha's retry deadline still lies ahead.
  now = dayBoundary;
  const alphaAtMidnight = await run(reopened, "alpha", alphaQ1, alphaPolicy);
  assert.equal(alphaAtMidnight.ok, false);
  assert.equal(alphaAtMidnight.kind, "limit-reached");
  assert.equal(alphaAtMidnight.retryAt, retryAt);
  assert.equal(requester.count("alpha"), 3);

  // Beta resets cleanly at midnight because it has no retry block.
  const betaNextDay = await run(reopened, "beta", betaQ2, betaPolicy);
  assert.equal(betaNextDay.ok, true);
  assert.equal(betaNextDay.fromCache, undefined);
  assert.equal(betaNextDay.results[0].requestNumber, 3);
  assert.equal(requester.count("beta"), 3);

  // One millisecond before retryAt, alpha is still blocked.
  now = retryAt - 1;
  const alphaJustBefore = await run(reopened, "alpha", alphaQ1, alphaPolicy);
  assert.equal(alphaJustBefore.ok, false);
  assert.equal(alphaJustBefore.kind, "limit-reached");
  assert.equal(alphaJustBefore.retryAt, retryAt);
  assert.equal(requester.count("alpha"), 3);

  // At retryAt, the first eligible fresh request succeeds and caches its answer.
  now = retryAt;
  const firstFreshAlpha = await run(reopened, "alpha", alphaQ1, alphaPolicy);
  assert.equal(firstFreshAlpha.ok, true);
  assert.equal(firstFreshAlpha.fromCache, undefined);
  assert.equal(firstFreshAlpha.fetchedAt, retryAt);
  assert.equal(firstFreshAlpha.results[0].requestNumber, 4);
  assert.equal(requester.count("alpha"), 4);

  // Repeating the query serves the cached answer without sending another request.
  now = retryAt + 5_000;
  const repeatAlpha = await run(reopened, "alpha", alphaQ1, alphaPolicy);
  assert.equal(repeatAlpha.ok, true);
  assert.equal(repeatAlpha.fromCache, true);
  assert.equal(repeatAlpha.fetchedAt, retryAt);
  assert.deepEqual(repeatAlpha.results, firstFreshAlpha.results);
  assert.equal(requester.count("alpha"), 4);

  // Another handle reopened from the same store observes the cached repeat too.
  const thirdHandle = createSearchCache({ file, now: () => now });
  const repeatFromThird = await run(thirdHandle, "alpha", alphaQ1, alphaPolicy);
  assert.equal(repeatFromThird.ok, true);
  assert.equal(repeatFromThird.fromCache, true);
  assert.equal(repeatFromThird.fetchedAt, retryAt);
  assert.deepEqual(repeatFromThird.results, firstFreshAlpha.results);
  assert.equal(requester.count("alpha"), 4);

  // Beta's next-day budget still has one slot left and hits the following midnight.
  const betaSecondNextDay = await run(thirdHandle, "beta", betaQ2, betaPolicy);
  assert.equal(betaSecondNextDay.fromCache, true);
  const betaThirdNextDay = await run(
    thirdHandle,
    "beta",
    { text: "new-topic", page: 1 },
    betaPolicy,
  );
  assert.equal(betaThirdNextDay.ok, true);
  const betaExhaustedNextDay = await run(
    thirdHandle,
    "beta",
    { text: "another-topic", page: 1 },
    betaPolicy,
  );
  assert.equal(betaExhaustedNextDay.ok, false);
  assert.equal(betaExhaustedNextDay.kind, "limit-reached");
  assert.equal(betaExhaustedNextDay.retryAt, nextDayBoundary);
  assert.equal(requester.count("beta"), 4);
});

test("same-day retry deadline still preserves prior daily usage after clearing answers", async () => {
  const file = memoryCacheFile();
  let now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const retryAt = now + 10 * 60_000;
  const midnight = Date.UTC(2026, 11, 31, 0, 0, 0);
  const policy = { saveToDisk: true, keepMs: 60 * 60_000, dailyLimit: 3 };

  const requester = makeFakeRequester({
    "gamma:search:2": () => ({
      ok: false,
      kind: "rate-limited",
      message: "gamma short pause",
      retryAt,
    }),
  });

  const handle = createSearchCache({ file, now: () => now });
  const run = (cache, input) =>
    cache.search(
      "gamma",
      input,
      policy,
      requester.ask("gamma", input, () => now),
    );

  const p1 = await run(handle, { text: "search", page: 1 });
  assert.equal(p1.ok, true);
  const p2 = await run(handle, { text: "search", page: 2 });
  assert.equal(p2.ok, false);
  assert.equal(p2.retryAt, retryAt);
  assert.equal(requester.count("gamma"), 2);

  await handle.clear();
  const reopened = createSearchCache({ file, now: () => now });

  // Blocked while retryAt is active even though 1 daily request remains.
  const blocked = await run(reopened, { text: "search", page: 1 });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.kind, "limit-reached");
  assert.equal(blocked.retryAt, retryAt);
  assert.equal(requester.count("gamma"), 2);

  // Once retryAt passes on the same day, exactly 1 request remains before midnight.
  now = retryAt;
  const fresh = await run(reopened, { text: "search", page: 1 });
  assert.equal(fresh.ok, true);
  assert.equal(fresh.fetchedAt, retryAt);
  assert.equal(requester.count("gamma"), 3);

  const exhausted = await run(reopened, { text: "search", page: 3 });
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.kind, "limit-reached");
  assert.equal(exhausted.retryAt, midnight);
  assert.equal(requester.count("gamma"), 3);
});
