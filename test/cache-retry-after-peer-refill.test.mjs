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

const SOURCE = "catalog";
const DAY_START = Date.UTC(2026, 11, 30, 12);
const NEXT_UTC_DAY = Date.UTC(2026, 11, 31, 0);
const DAY_KEY = JSON.stringify([SOURCE, "2026-12-30"]);
const NEXT_DAY_KEY = JSON.stringify([SOURCE, "2026-12-31"]);
const POLICY = { saveToDisk: true, keepMs: 60_000, dailyLimit: 2 };

function makeListing(name) {
  return {
    source: SOURCE,
    name,
    listingUrl: `https://example.test/${SOURCE}/${name}`,
    scores: [],
  };
}

function makeInput(overrides = {}) {
  return {
    text: "charts",
    owner: "example-org",
    limit: 10,
    page: 2,
    ...overrides,
  };
}

async function createIsolatedCache(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cachePath = join(dir, "cache.json");
  let now = DAY_START;
  const open = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const readState = async () => JSON.parse(await readFile(cachePath, "utf8"));
  return {
    open,
    readState,
    getNow: () => now,
    setNow(value) {
      now = value;
    },
  };
}

async function runPeerRefillScenario(t, options) {
  const { name, peerAnswer, refreshedAnswer } = options;
  const env = await createIsolatedCache(t, `cache-peer-refill-${name}-`);
  const input = makeInput();

  const firstCalls = [];
  const peerCalls = [];
  const reopenedCalls = [];

  const firstStarted = Promise.withResolvers();
  const firstReply = Promise.withResolvers();
  let firstAbortSignal;

  const firstConnector = {
    source: SOURCE,
    search(query, signal) {
      firstCalls.push({ query: { ...query }, at: env.getNow() });
      if (firstCalls.length === 1) {
        firstAbortSignal = signal;
        firstStarted.resolve();
        return firstReply.promise;
      }
      return Promise.resolve(refreshedAnswer);
    },
  };

  const peerConnector = {
    source: SOURCE,
    async search(query) {
      peerCalls.push({ query: { ...query }, at: env.getNow() });
      return peerAnswer;
    },
  };

  const reopenedConnector = {
    source: SOURCE,
    async search(query) {
      reopenedCalls.push({ query: { ...query }, at: env.getNow() });
      return refreshedAnswer;
    },
  };

  const firstHandle = createCachedSourceSearch(
    firstConnector,
    env.open(),
    POLICY,
  );
  const peerHandle = createCachedSourceSearch(
    peerConnector,
    env.open(),
    POLICY,
  );

  // Start the first request and wait until the gated callback is in flight.
  const callerAbort = new AbortController();
  const abortReason = new Error("caller cancelled");
  const abandonedCall = firstHandle.search(input, callerAbort.signal);
  await firstStarted.promise;

  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 0);
  assert.equal(firstAbortSignal.aborted, false);
  assert.deepEqual((await env.readState()).counts, { [DAY_KEY]: 1 });

  // Cancel the last caller on the first handle; the callback stays pending.
  callerAbort.abort(abortReason);
  await assert.rejects(abandonedCall, (error) => error === abortReason);
  assert.equal(firstAbortSignal.aborted, true);

  // Start the replacement on the first handle while the abandoned callback
  // is still waiting.
  let replacementSettled = false;
  const replacement = firstHandle.search(input).then((result) => {
    replacementSettled = true;
    return result;
  });

  // Have the second handle save the same owner, query and page.
  const savedAt = DAY_START + 5_000;
  env.setNow(savedAt);
  const peerResult = await peerHandle.search(input);
  const expectedSaved = {
    ok: true,
    results: peerAnswer.results,
    more: peerAnswer.more,
  };
  assert.deepEqual(peerResult, expectedSaved);
  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 1);
  assert.equal(replacementSettled, false);
  assert.deepEqual((await env.readState()).counts, { [DAY_KEY]: 2 });

  // Release the abandoned callback as a failure without a retry deadline.
  firstReply.resolve({
    ok: false,
    kind: "offline",
    message: "abandoned failure without deadline",
  });

  const replacementResult = await replacement;
  assert.deepEqual(replacementResult, expectedSaved);
  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 1);
  assert.equal(reopenedCalls.length, 0);

  const afterRefill = await env.readState();
  assert.deepEqual(afterRefill.counts, { [DAY_KEY]: 2 });
  assert.deepEqual(afterRefill.blocks, {});

  // A newly opened handle also sees the saved answer with no third dispatch.
  const reopenedHandle = createCachedSourceSearch(
    reopenedConnector,
    env.open(),
    POLICY,
  );
  assert.deepEqual(await reopenedHandle.search(input), expectedSaved);
  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 1);
  assert.equal(reopenedCalls.length, 0);

  // A different page or owner still hits the named source's daily limit.
  const expectedLimit = {
    ok: false,
    kind: "limit-reached",
    message: `Daily search limit reached for ${SOURCE}`,
    retryAt: NEXT_UTC_DAY,
  };
  assert.deepEqual(
    await reopenedHandle.search(makeInput({ page: input.page + 1 })),
    expectedLimit,
  );
  assert.deepEqual(
    await reopenedHandle.search(makeInput({ owner: "other-org" })),
    expectedLimit,
  );
  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 1);
  assert.equal(reopenedCalls.length, 0);

  // Just before expiry the saved answer is still served without dispatching.
  env.setNow(savedAt + POLICY.keepMs - 1);
  assert.deepEqual(await reopenedHandle.search(input), expectedSaved);
  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 1);
  assert.equal(reopenedCalls.length, 0);

  // Expiry: the saved entry is dropped and the daily limit is reported.
  env.setNow(savedAt + POLICY.keepMs);
  assert.deepEqual(await reopenedHandle.search(input), expectedLimit);
  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 1);
  assert.equal(reopenedCalls.length, 0);
  const afterExpiry = await env.readState();
  assert.deepEqual(afterExpiry.results, {});
  assert.deepEqual(afterExpiry.counts, { [DAY_KEY]: 2 });

  // Next UTC day: the allowance resets and the request dispatches again.
  env.setNow(NEXT_UTC_DAY);
  const nextDayResult = await reopenedHandle.search(input);
  assert.deepEqual(nextDayResult, {
    ok: true,
    results: refreshedAnswer.results,
    more: refreshedAnswer.more,
  });
  assert.equal(firstCalls.length, 1);
  assert.equal(peerCalls.length, 1);
  assert.equal(reopenedCalls.length, 1);
  assert.deepEqual((await env.readState()).counts, {
    [DAY_KEY]: 2,
    [NEXT_DAY_KEY]: 1,
  });
}

test("peer refill serves replacement and reopened handles after abandoned failure without deadline", async (t) => {
  await t.test("empty page with more results", async (sub) => {
    await runPeerRefillScenario(sub, {
      name: "empty-more",
      peerAnswer: { ok: true, results: [], more: true, dropped: 0 },
      refreshedAnswer: {
        ok: true,
        results: [makeListing("refreshed-after-empty")],
        more: false,
        dropped: 0,
      },
    });
  });

  await t.test("populated page", async (sub) => {
    await runPeerRefillScenario(sub, {
      name: "populated",
      peerAnswer: {
        ok: true,
        results: [makeListing("peer-entry")],
        more: false,
        dropped: 0,
      },
      refreshedAnswer: {
        ok: true,
        results: [makeListing("refreshed-entry")],
        more: true,
        dropped: 0,
      },
    });
  });
});
