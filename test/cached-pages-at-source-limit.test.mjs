import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN_SOURCES } from "../packages/connectors/src/source-list.ts";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

const limited = "skillsmp";
const peer = "skills.sh";
const query = "charts";
const keepMs = 60_000;
const midnight = Date.UTC(2027, 0, 2);

function listing(source, text, page, at) {
  return {
    source,
    name: `${source}-${text}-${page}`,
    listingUrl: `https://example.test/${source}/${text}/${page}`,
    sourceVersion: String(at),
    scores: [],
  };
}

function pages(source, fetchTimes, more = true) {
  return {
    source,
    page: fetchTimes.length,
    results: fetchTimes.map((at, i) => listing(source, query, i + 1, at)),
    more,
  };
}

function checkRound(snapshot, round, progress, skipped = []) {
  assert.deepEqual(snapshot, {
    round,
    progress,
    found: progress.map(({ source, results, more }) => ({
      source,
      results,
      more,
    })),
    skipped,
    hasMore: progress.some(({ more }) => more),
  });
}

test("cached pages remain usable at a source's daily limit and across UTC midnight", async () => {
  const first = midnight - 70_000;
  const second = midnight - 40_000;
  const expiry = first + keepMs;
  let now = first;
  let saved;
  const cache = createSearchCache({
    now: () => now,
    file: {
      read: async () => saved,
      async replace(text) {
        saved = text;
      },
    },
  });

  // Use the repository's storage choices with small, synthetic daily limits.
  const calls = [];
  function cachedSource(source, dailyLimit) {
    const entry = BUILT_IN_SOURCES.sources.find(({ id }) => id === source);
    const connector = {
      source,
      async search({ text, page }) {
        calls.push([source, text, page]);
        return {
          ok: true,
          results: [listing(source, text, page, now)],
          more: page < 4,
          dropped: 0,
        };
      },
    };
    return createCachedSourceSearch(connector, cache, {
      saveToDisk: entry.saveResults,
      keepMs,
      dailyLimit,
    });
  }
  const capped = cachedSource(limited, 3);
  const other = cachedSource(peer, 5);
  const start = (sources = [capped, other], text = query) =>
    startSearchPageLifecycle(
      sources,
      { text, limit: 1 },
      {
        timeLimitMs: 1_000,
        startTimer: () => () => {},
      },
    );
  function checkCalls(...expected) {
    assert.deepEqual(calls.splice(0), expected);
  }

  // The preview stops at page one. Only the single-source search asks for page two.
  const warm = await start([capped]);
  checkRound(warm.snapshot(), 1, [pages(limited, [first])]);
  checkCalls([limited, query, 1]);
  const preview = await start();
  const firstPages = [pages(limited, [first]), pages(peer, [first])];
  checkRound(preview.snapshot(), 1, firstPages);
  checkCalls([peer, query, 1]);

  now = second;
  const warmPages = pages(limited, [first, second]);
  checkRound(await warm.next(), 2, [warmPages]);
  checkCalls([limited, query, 2]);

  // A different query spends the last request. Its caller never asks for more.
  const extra = await start([capped], "tables");
  assert.deepEqual(extra.snapshot().found, [
    {
      source: limited,
      results: [listing(limited, "tables", 1, now)],
      more: true,
    },
  ]);
  checkCalls([limited, "tables", 1]);

  const peerFetch = expiry - 1;
  now = peerFetch;
  const replay = await start();
  checkRound(replay.snapshot(), 1, firstPages);
  checkCalls();
  const [next, joined] = await Promise.all([replay.next(), replay.next()]);
  checkRound(next, 2, [warmPages, pages(peer, [first, now])]);
  assert.deepEqual(joined, next);
  checkCalls([peer, query, 2]);

  const blocked = [
    {
      source: limited,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: midnight,
    },
  ];
  const stopped = pages(limited, [first, second], false);
  checkRound(
    await replay.next(),
    3,
    [stopped, pages(peer, [first, now, now])],
    blocked,
  );
  checkCalls([peer, query, 3]);
  const finished = await replay.next();
  checkRound(
    finished,
    4,
    [stopped, pages(peer, [first, now, now, now], false)],
    blocked,
  );
  checkCalls([peer, query, 4]);
  assert.deepEqual(await replay.next(), finished);
  checkCalls();

  // Start one more search while page one is still fresh, then pause it.
  const paused = await start();
  checkRound(paused.snapshot(), 1, firstPages);
  checkCalls();

  // A new search cannot skip an expired first page to reach a cached second page.
  now = expiry;
  const expired = await start();
  checkRound(expired.snapshot(), 1, [pages(peer, [expiry])], blocked);
  checkCalls([peer, query, 1]);
  const peerTimes = [expiry, peerFetch, peerFetch, peerFetch];
  for (const round of [2, 3, 4]) {
    checkRound(
      await expired.next(),
      round,
      [pages(peer, peerTimes.slice(0, round), round < 4)],
      blocked,
    );
    checkCalls();
  }

  // The paused caller already has page one and can still use both second pages.
  checkRound(await paused.next(), 2, [
    warmPages,
    pages(peer, [first, peerFetch]),
  ]);
  checkCalls();
  checkRound(preview.snapshot(), 1, firstPages);

  // The new budget covers exactly pages one, three and four. Page two keeps
  // its original version across midnight and the peer's pages are all fresh.
  now = midnight;
  const renewed = await start();
  checkRound(renewed.snapshot(), 1, [
    pages(limited, [midnight]),
    pages(peer, [expiry]),
  ]);
  checkCalls([limited, query, 1]);
  const limitedTimes = [midnight, second, midnight, midnight];
  for (const round of [2, 3, 4]) {
    checkRound(await renewed.next(), round, [
      pages(limited, limitedTimes.slice(0, round), round < 4),
      pages(peer, peerTimes.slice(0, round), round < 4),
    ]);
    if (round === 2) checkCalls();
    else checkCalls([limited, query, round]);
  }
  assert.equal(renewed.hasMore, false);
  const overBudget = await start([capped], "maps");
  checkRound(
    overBudget.snapshot(),
    1,
    [],
    [{ ...blocked[0], retryAt: Date.UTC(2027, 0, 3) }],
  );
  checkCalls();
});
