import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../../packages/core/src/merge-listings.ts";
import { searchAllSources } from "../../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../../packages/core/src/search-cache.ts";
import { SOURCE_IDS, fiveSources } from "./samples.mjs";

const FIXED_NOW = Date.UTC(2026, 11, 30, 12, 0, 0);

function noopTimer() {
  return () => {};
}

function memoryCacheFile() {
  let content;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

function flushMicrotasks(turns = 5) {
  let chain = Promise.resolve();
  for (let i = 0; i < turns; i += 1) {
    chain = chain.then(() => undefined);
  }
  return chain;
}

test("each source can be offline alone", async (t) => {
  assert.equal(SOURCE_IDS.length, 5);
  for (const offlineId of SOURCE_IDS) {
    await t.test(`${offlineId} offline leaves four working`, async () => {
      const result = await searchAllSources(
        fiveSources({ offline: offlineId }),
        { query: "docs" },
        { timeLimitMs: 1_000, startTimer: noopTimer },
      );
      const expectedFound = SOURCE_IDS.filter((id) => id !== offlineId);
      assert.deepEqual(
        result.found.map((entry) => entry.source),
        expectedFound,
      );
      assert.ok(!result.found.some((entry) => entry.source === offlineId));
      assert.equal(result.skipped.length, 1);
      assert.equal(result.skipped[0].source, offlineId);
      assert.equal(result.skipped[0].reason, "offline");
      assert.equal(typeof result.skipped[0].message, "string");
      assert.ok(result.skipped[0].message.length > 0);
    });
  }
});

test("a source that throws leaves four working", async () => {
  const failingId = SOURCE_IDS[1];
  const base = fiveSources();
  const sources = base.map((entry) =>
    entry.source === failingId
      ? {
          source: failingId,
          search() {
            throw new Error("sync boom");
          },
        }
      : entry,
  );

  const result = await searchAllSources(
    sources,
    { query: "docs" },
    { timeLimitMs: 1_000, startTimer: noopTimer },
  );
  assert.equal(result.found.length, 4);
  assert.ok(!result.found.some((entry) => entry.source === failingId));
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].source, failingId);
  assert.equal(result.skipped[0].reason, "error");
});

test("a source that never answers leaves four working", async () => {
  const hangingId = SOURCE_IDS[2];
  let hangingSignal;
  let fireTimer;
  let timerCleared = false;
  const startTimer = (callback) => {
    fireTimer = callback;
    return () => {
      timerCleared = true;
    };
  };

  const base = fiveSources();
  const sources = base.map((entry) =>
    entry.source === hangingId
      ? {
          source: hangingId,
          search(_input, signal) {
            hangingSignal = signal;
            return new Promise(() => {});
          },
        }
      : entry,
  );

  const promise = searchAllSources(
    sources,
    { query: "docs" },
    { timeLimitMs: 5_000, startTimer },
  );

  await flushMicrotasks();
  assert.equal(typeof fireTimer, "function");
  assert.ok(hangingSignal);
  assert.equal(hangingSignal.aborted, false);

  fireTimer();
  const result = await promise;

  assert.equal(timerCleared, true);
  assert.equal(hangingSignal.aborted, true);
  assert.equal(result.found.length, 4);
  assert.ok(!result.found.some((entry) => entry.source === hangingId));
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].source, hangingId);
  assert.equal(result.skipped[0].reason, "timeout");
});

test("a broken answer leaves four working", async () => {
  const brokenId = SOURCE_IDS[3];
  const base = fiveSources();
  const sources = base.map((entry) =>
    entry.source === brokenId
      ? {
          source: brokenId,
          async search() {
            return { ok: true, results: "not-an-array" };
          },
        }
      : entry,
  );

  const result = await searchAllSources(
    sources,
    { query: "docs" },
    { timeLimitMs: 1_000, startTimer: noopTimer },
  );
  assert.equal(result.found.length, 4);
  assert.ok(!result.found.some((entry) => entry.source === brokenId));
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].source, brokenId);
  assert.equal(result.skipped[0].reason, "bad-response");
});

test("the reason is ours, not the source's text", async () => {
  const offlineId = SOURCE_IDS[0];
  const throwId = SOURCE_IDS[4];
  const offlineMark = "UNIQUE-SOURCE-OFFLINE-MARK-7f3a";
  const throwMark = "UNIQUE-SOURCE-THROW-MARK-9c2e";

  const base = fiveSources();
  const sources = base.map((entry) => {
    if (entry.source === offlineId) {
      return {
        source: offlineId,
        async search() {
          return {
            ok: false,
            kind: "offline",
            message: offlineMark,
          };
        },
      };
    }
    if (entry.source === throwId) {
      return {
        source: throwId,
        async search() {
          throw new Error(throwMark);
        },
      };
    }
    return entry;
  });

  const result = await searchAllSources(
    sources,
    { query: "docs" },
    { timeLimitMs: 1_000, startTimer: noopTimer },
  );

  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(offlineMark));
  assert.ok(!serialized.includes(throwMark));
  assert.equal(result.found.length, 3);
  assert.equal(result.skipped.length, 2);

  const offlineSkip = result.skipped.find((s) => s.source === offlineId);
  const throwSkip = result.skipped.find((s) => s.source === throwId);
  assert.equal(offlineSkip.reason, "offline");
  assert.equal(offlineSkip.message, "Source is offline.");
  assert.equal(throwSkip.reason, "error");
  assert.equal(throwSkip.message, "Source search failed.");
});

test("merged results keep the four sources", async () => {
  const offlineId = SOURCE_IDS[1];
  const sources = SOURCE_IDS.map((source) => ({
    source,
    async search() {
      if (source === offlineId) {
        return {
          ok: false,
          kind: "offline",
          message: "Source is offline.",
        };
      }
      return {
        ok: true,
        results: [
          {
            source,
            name: "shared-docs-skill",
            listingUrl: `https://${source}.example/skills/shared-docs-skill`,
            repo: "github.com/example-org/shared-docs-skill",
            path: "skills/shared-docs-skill",
          },
        ],
        more: false,
      };
    },
  }));

  const searchResult = await searchAllSources(
    sources,
    { query: "shared-docs-skill" },
    { timeLimitMs: 1_000, startTimer: noopTimer },
  );
  const listings = searchResult.found.flatMap((entry) => entry.results);
  const merged = mergeListings(listings);

  assert.equal(merged.length, 1);
  const expectedSources = SOURCE_IDS.filter((id) => id !== offlineId).sort();
  assert.deepEqual(merged[0].foundOn, expectedSources);
  assert.ok(!merged[0].foundOn.includes(offlineId));
  assert.equal(merged[0].listings.length, 4);
  assert.ok(!merged[0].listings.some((item) => item.source === offlineId));
});

test("all five offline is an empty result with five reasons, not an error", async () => {
  const sources = SOURCE_IDS.map((source) => ({
    source,
    async search() {
      return {
        ok: false,
        kind: "offline",
        message: "Source is offline.",
      };
    },
  }));

  const result = await searchAllSources(
    sources,
    { query: "docs" },
    { timeLimitMs: 1_000, startTimer: noopTimer },
  );
  assert.deepEqual(result.found, []);
  assert.equal(result.skipped.length, 5);
  assert.deepEqual(
    result.skipped.map((entry) => entry.source),
    [...SOURCE_IDS],
  );
  for (const entry of result.skipped) {
    assert.equal(entry.reason, "offline");
  }
});

test("a person cancelling stops the search", async () => {
  const controller = new AbortController();
  const cancelReason = new Error("search cancelled by user");
  const signals = [];

  const sources = SOURCE_IDS.map((source) => ({
    source,
    search(_input, signal) {
      signals.push(signal);
      return new Promise(() => {});
    },
  }));

  const promise = searchAllSources(
    sources,
    { query: "docs" },
    { timeLimitMs: 5_000, startTimer: noopTimer, signal: controller.signal },
  );

  await flushMicrotasks();
  controller.abort(cancelReason);

  await assert.rejects(promise, (err) => err === cancelReason);
  assert.equal(signals.length, 5);
  for (const signal of signals) {
    assert.equal(signal.aborted, true);
  }
});

test("an offline answer is not kept as a result", async () => {
  const sourceId = SOURCE_IDS[0];
  const file = memoryCacheFile();
  const cache = createSearchCache({ file, now: () => FIXED_NOW });
  const input = { text: "docs" };
  const policy = { saveToDisk: true, keepMs: 60_000 };

  let calls = 0;
  let online = false;
  const ask = async () => {
    calls += 1;
    if (!online) {
      return {
        ok: false,
        kind: "offline",
        message: "Source is offline.",
      };
    }
    return {
      ok: true,
      results: [{ source: sourceId, name: "recovered-skill" }],
    };
  };

  const first = await cache.search(sourceId, input, policy, ask);
  assert.equal(first.ok, false);
  assert.equal(first.kind, "offline");
  assert.equal(first.fromCache, undefined);
  assert.equal(calls, 1);

  online = true;
  const second = await cache.search(sourceId, input, policy, ask);
  assert.equal(second.ok, true);
  assert.equal(second.fromCache, undefined);
  assert.equal(second.fetchedAt, FIXED_NOW);
  assert.deepEqual(second.results, [
    { source: sourceId, name: "recovered-skill" },
  ]);
  assert.equal(calls, 2);

  const third = await cache.search(sourceId, input, policy, ask);
  assert.equal(third.ok, true);
  assert.equal(third.fromCache, true);
  assert.equal(calls, 2);
});
