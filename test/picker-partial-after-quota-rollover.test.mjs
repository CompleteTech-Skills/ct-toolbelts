import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readPicks,
  searchStateFrom,
  searchView,
} from "../packages/picker/src/search-view.ts";

const SHARED_NAME = "Site Check";
const PRIMER_QUERY = "quota primer";
const TARGET_QUERY = "site check";

function memoryCacheFile() {
  let contents;
  let queue = Promise.resolve();
  return {
    withLock(operation) {
      const next = queue.then(operation, operation);
      queue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    read: async () => contents,
    replace: async (next) => {
      contents = next;
    },
  };
}

function makeListing(overrides) {
  return {
    source: overrides.source,
    name: overrides.name,
    listingUrl: overrides.listingUrl,
    description: overrides.description,
    provider: overrides.provider,
    scores: overrides.scores,
  };
}

function rowsFromFound(found, trustBySource) {
  const rows = [];
  for (const entry of found) {
    for (const listing of entry.results) {
      const slug = listing.listingUrl.split("/").pop() ?? listing.name;
      rows.push({
        id: `${entry.source}:${slug}`,
        kind: "skill",
        name: listing.name,
        description: listing.description,
        provider: listing.provider ?? null,
        sources: [entry.source],
        trust: trustBySource[entry.source] ?? "unknown",
        scores: listing.scores.map((score) => ({
          ...score,
          source: entry.source,
        })),
      });
    }
  }
  return rows;
}

test("partial search recovers after quota rollover with distinct identities and plain text descriptions", async () => {
  const cacheFile = memoryCacheFile();
  const resetAt = Date.UTC(2026, 11, 31, 0, 0, 0);
  const resetIso = new Date(resetAt).toISOString();
  let now = resetAt - 60_000;

  const calls = { alpha: 0, beta: 0 };
  const trustBySource = {
    "alpha-catalog": "verified",
    "beta-registry": "community",
  };

  const alphaConnector = {
    source: "alpha-catalog",
    async search(input) {
      calls.alpha += 1;
      if (input.text === PRIMER_QUERY) {
        return { ok: true, results: [], more: false, dropped: 0 };
      }
      return {
        ok: true,
        results: [
          makeListing({
            source: "alpha-catalog",
            name: SHARED_NAME,
            listingUrl: "https://alpha-catalog.example/skills/site-check-a",
            description:
              '<img src=x onerror="alert(1)"> Checks links & headers.',
            provider: "Alpha Org",
            scores: [{ label: "Stars", value: 42, max: 100 }],
          }),
        ],
        more: false,
        dropped: 0,
      };
    },
  };

  const betaConnector = {
    source: "beta-registry",
    async search(input) {
      calls.beta += 1;
      if (input.text === PRIMER_QUERY) {
        return { ok: true, results: [], more: false, dropped: 0 };
      }
      return {
        ok: true,
        results: [
          makeListing({
            source: "beta-registry",
            name: SHARED_NAME,
            listingUrl: "https://beta-registry.example/skills/site-check-b",
            description: '<script>alert("beta")</script> Audits pages & forms.',
            provider: "Beta Labs",
            scores: [{ label: "Quality", value: 9, max: 10 }],
          }),
        ],
        more: false,
        dropped: 0,
      };
    },
  };

  const openSources = () => {
    const cache = createSearchCache({
      file: cacheFile,
      now: () => now,
    });
    return [
      createCachedSourceSearch(alphaConnector, cache, {
        saveToDisk: true,
        keepMs: 10_000,
      }),
      createCachedSourceSearch(betaConnector, cache, {
        saveToDisk: true,
        keepMs: 60_000,
        dailyLimit: 1,
      }),
    ];
  };

  // Query 1 consumes beta-registry's daily allowance before midnight.
  const primer = await searchAllSources(
    openSources(),
    { text: PRIMER_QUERY },
    {
      timeLimitMs: 1_000,
    },
  );
  assert.equal(primer.found.length, 2);
  assert.equal(primer.skipped.length, 0);
  assert.deepEqual(calls, { alpha: 1, beta: 1 });

  // Query 2 runs before the UTC reset: alpha stays fresh, beta is rate-limited.
  now = resetAt - 30_000;
  const beforeReset = await searchAllSources(
    openSources(),
    { text: TARGET_QUERY },
    { timeLimitMs: 1_000 },
  );
  assert.equal(beforeReset.found.length, 1);
  assert.equal(beforeReset.found[0].source, "alpha-catalog");
  assert.equal(beforeReset.skipped.length, 1);
  assert.equal(beforeReset.skipped[0].source, "beta-registry");
  assert.equal(beforeReset.skipped[0].reason, "limit-reached");
  assert.equal(beforeReset.skipped[0].retryAt, resetAt);
  assert.deepEqual(calls, { alpha: 2, beta: 1 });

  const rowsBefore = rowsFromFound(beforeReset.found, trustBySource);
  assert.equal(rowsBefore.length, 1);
  const alphaId = rowsBefore[0].id;
  assert.equal(alphaId, "alpha-catalog:site-check-a");

  const stateBefore = searchStateFrom(
    TARGET_QUERY,
    rowsBefore,
    beforeReset.skipped,
    beforeReset.found.length,
  );
  assert.equal(stateBefore.state, "results");
  assert.equal("allSourcesFailed" in stateBefore, false);

  const viewBefore = searchView(stateBefore);
  const htmlBefore = renderNodes(viewBefore.body);
  assert.match(htmlBefore, /Partial results/);
  assert.match(htmlBefore, /Skipped sources/);
  assert.match(
    htmlBefore,
    new RegExp(
      `beta-registry: Rate limit reached \\(retry at ${resetIso.replace(/\./g, "\\.")}\\)`,
    ),
  );
  assert.match(htmlBefore, /Site Check/);
  assert.match(htmlBefore, /Alpha Org/);
  assert.match(htmlBefore, /alpha-catalog/);
  assert.match(htmlBefore, /verified/);
  assert.match(htmlBefore, /alpha-catalog: Stars 42 \/ 100/);
  assert.doesNotMatch(htmlBefore, /<img\b/i);
  assert.match(
    htmlBefore,
    /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; Checks links &amp; headers\./,
  );
  assert.match(viewBefore.announcement ?? "", /1 result, 1 skipped source\./);

  // Selections before recovery only accept the available alpha identity.
  assert.deepEqual(readPicks({ item: [alphaId] }, rowsBefore), {
    ok: true,
    ids: [alphaId],
  });
  assert.equal(
    readPicks({ item: ["beta-registry:site-check-b"] }, rowsBefore).ok,
    false,
  );
  assert.equal(readPicks({}, rowsBefore).ok, false);
  assert.equal(readPicks({ item: [alphaId, alphaId] }, rowsBefore).ok, false);

  // Advance the fake clock to UTC midnight reset; both sources now succeed.
  now = resetAt;
  const afterReset = await searchAllSources(
    openSources(),
    { text: TARGET_QUERY },
    { timeLimitMs: 1_000 },
  );
  assert.equal(afterReset.found.length, 2);
  assert.equal(afterReset.skipped.length, 0);
  assert.deepEqual(calls, { alpha: 3, beta: 2 });

  const rowsAfter = rowsFromFound(afterReset.found, trustBySource);
  assert.equal(rowsAfter.length, 2);
  const betaId = rowsAfter.find((row) =>
    row.sources.includes("beta-registry"),
  )?.id;
  assert.equal(betaId, "beta-registry:site-check-b");
  assert.notEqual(alphaId, betaId);
  assert.equal(rowsAfter[0].name, rowsAfter[1].name);

  const stateAfter = searchStateFrom(
    TARGET_QUERY,
    rowsAfter,
    afterReset.skipped,
    afterReset.found.length,
  );
  assert.equal(stateAfter.state, "results");

  const viewAfter = searchView(stateAfter);
  const htmlAfter = renderNodes(viewAfter.body);
  assert.doesNotMatch(htmlAfter, /Partial results/);
  assert.doesNotMatch(htmlAfter, /Skipped sources/);
  assert.doesNotMatch(htmlAfter, /Rate limit reached/);
  assert.doesNotMatch(htmlAfter, /retry at/);

  // Both listings share a display name while keeping separate attribution, scores, and escaped text.
  assert.equal(
    (htmlAfter.match(/<h3 id="result-name-\d+">Site Check<\/h3>/g) ?? [])
      .length,
    2,
  );
  assert.match(htmlAfter, /Alpha Org/);
  assert.match(htmlAfter, /Beta Labs/);
  assert.match(htmlAfter, /verified/);
  assert.match(htmlAfter, /community/);
  assert.match(htmlAfter, /alpha-catalog: Stars 42 \/ 100/);
  assert.match(htmlAfter, /beta-registry: Quality 9 \/ 10/);
  assert.doesNotMatch(htmlAfter, /<img\b/i);
  assert.doesNotMatch(htmlAfter, /<script\b/i);
  assert.match(
    htmlAfter,
    /&lt;script&gt;alert\(&quot;beta&quot;\)&lt;\/script&gt; Audits pages &amp; forms\./,
  );
  assert.match(viewAfter.announcement ?? "", /2 results, 0 skipped sources\./);

  // readPicks keeps exact identities before and after result order changes.
  assert.deepEqual(readPicks({ item: [alphaId] }, rowsAfter), {
    ok: true,
    ids: [alphaId],
  });
  assert.deepEqual(readPicks({ item: [betaId] }, rowsAfter), {
    ok: true,
    ids: [betaId],
  });
  assert.deepEqual(readPicks({ item: [alphaId, betaId] }, rowsAfter), {
    ok: true,
    ids: [alphaId, betaId],
  });

  const reorderedRows = [rowsAfter[1], rowsAfter[0]];
  const reorderedHtml = renderNodes(
    searchView(searchStateFrom(TARGET_QUERY, reorderedRows, [], 2)).body,
  );
  assert.ok(
    reorderedHtml.indexOf(`value="${betaId}"`) <
      reorderedHtml.indexOf(`value="${alphaId}"`),
  );
  assert.deepEqual(readPicks({ item: [betaId] }, reorderedRows), {
    ok: true,
    ids: [betaId],
  });
  assert.deepEqual(readPicks({ item: [alphaId] }, reorderedRows), {
    ok: true,
    ids: [alphaId],
  });
  assert.deepEqual(readPicks({ item: [alphaId, betaId] }, reorderedRows), {
    ok: true,
    ids: [alphaId, betaId],
  });
});

test("distinguishes empty success from partial empty success and completely unavailable search", async () => {
  const cacheFile = memoryCacheFile();
  const resetAt = Date.UTC(2026, 11, 31, 0, 0, 0);
  const now = resetAt - 30_000;

  const emptyConnector = (source) => ({
    source,
    async search() {
      return { ok: true, results: [], more: false, dropped: 0 };
    },
  });
  const offlineConnector = (source) => ({
    source,
    async search() {
      return { ok: false, kind: "offline", message: "Unreachable." };
    },
  });

  // 1. Empty success: all sources succeed with zero rows.
  const emptyCache = createSearchCache({
    file: cacheFile,
    now: () => now,
  });
  const emptyResult = await searchAllSources(
    [
      createCachedSourceSearch(emptyConnector("alpha-empty"), emptyCache, {
        saveToDisk: true,
        keepMs: 60_000,
        dailyLimit: 1,
      }),
      createCachedSourceSearch(emptyConnector("beta-empty"), emptyCache, {
        saveToDisk: true,
        keepMs: 60_000,
        dailyLimit: 1,
      }),
    ],
    { text: "nothing-here" },
    { timeLimitMs: 1_000 },
  );
  assert.equal(emptyResult.found.length, 2);
  assert.equal(emptyResult.skipped.length, 0);

  const emptyState = searchStateFrom(
    "nothing-here",
    [],
    emptyResult.skipped,
    emptyResult.found.length,
  );
  assert.equal(emptyState.state, "results");
  assert.equal("allSourcesFailed" in emptyState, false);
  const emptyView = searchView(emptyState);
  const emptyHtml = renderNodes(emptyView.body);
  assert.match(emptyHtml, /<p>No results<\/p>/);
  assert.doesNotMatch(emptyHtml, /Partial results/);
  assert.doesNotMatch(emptyHtml, /All sources failed/);
  assert.doesNotMatch(emptyHtml, /Offline/);
  assert.match(
    emptyView.announcement ?? "",
    /^0 results, 0 skipped sources\.$/,
  );

  // 2. Partial empty success: one source succeeds with zero rows, one hits daily limit.
  const partialCache = createSearchCache({
    file: cacheFile,
    now: () => now,
  });
  const partialResult = await searchAllSources(
    [
      createCachedSourceSearch(emptyConnector("alpha-fresh"), partialCache, {
        saveToDisk: true,
        keepMs: 60_000,
      }),
      createCachedSourceSearch(emptyConnector("beta-empty"), partialCache, {
        saveToDisk: true,
        keepMs: 60_000,
        dailyLimit: 1,
      }),
    ],
    { text: "different-query" },
    { timeLimitMs: 1_000 },
  );
  assert.equal(partialResult.found.length, 1);
  assert.equal(partialResult.skipped.length, 1);
  assert.equal(partialResult.skipped[0].reason, "limit-reached");
  const partialState = searchStateFrom(
    "different-query",
    [],
    partialResult.skipped,
    partialResult.found.length,
  );
  assert.equal(partialState.state, "results");
  assert.equal("allSourcesFailed" in partialState, false);
  const partialHtml = renderNodes(searchView(partialState).body);
  assert.match(partialHtml, /Partial results/);
  assert.match(partialHtml, /No results from the sources that responded\./);
  assert.doesNotMatch(partialHtml, /All sources failed/);

  // 3. Completely unavailable (all rate-limited): zero sources responded.
  const limitedCache = createSearchCache({
    file: cacheFile,
    now: () => now,
  });
  const limitedResult = await searchAllSources(
    [
      createCachedSourceSearch(emptyConnector("alpha-empty"), limitedCache, {
        saveToDisk: true,
        keepMs: 60_000,
        dailyLimit: 1,
      }),
      createCachedSourceSearch(emptyConnector("beta-empty"), limitedCache, {
        saveToDisk: true,
        keepMs: 60_000,
        dailyLimit: 1,
      }),
    ],
    { text: "blocked-query" },
    { timeLimitMs: 1_000 },
  );
  assert.equal(limitedResult.found.length, 0);
  assert.equal(limitedResult.skipped.length, 2);
  const limitedState = searchStateFrom(
    "blocked-query",
    [],
    limitedResult.skipped,
    limitedResult.found.length,
  );
  assert.equal(limitedState.state, "results");
  assert.equal(limitedState.allSourcesFailed, true);
  const limitedView = searchView(limitedState);
  const limitedHtml = renderNodes(limitedView.body);
  assert.match(limitedHtml, /All sources failed/);
  assert.match(
    limitedHtml,
    /Every attempted source failed\. No sources responded\./,
  );
  assert.match(limitedHtml, /Rate limit reached \(2\)/);
  assert.doesNotMatch(limitedHtml, /No results/);
  assert.doesNotMatch(limitedHtml, /Partial results/);
  assert.match(
    limitedView.announcement ?? "",
    /^All sources failed\. 0 results, 2 skipped sources\.$/,
  );

  // 4. Completely unavailable (all offline): distinct offline state.
  const offlineCache = createSearchCache({
    file: cacheFile,
    now: () => now,
  });
  const offlineResult = await searchAllSources(
    [
      createCachedSourceSearch(offlineConnector("alpha-off"), offlineCache, {
        saveToDisk: true,
        keepMs: 60_000,
      }),
      createCachedSourceSearch(offlineConnector("beta-off"), offlineCache, {
        saveToDisk: true,
        keepMs: 60_000,
      }),
    ],
    { text: "offline-query" },
    { timeLimitMs: 1_000 },
  );
  assert.equal(offlineResult.found.length, 0);
  assert.equal(offlineResult.skipped.length, 2);
  const offlineState = searchStateFrom(
    "offline-query",
    [],
    offlineResult.skipped,
    offlineResult.found.length,
  );
  assert.equal(offlineState.state, "offline");
  const offlineView = searchView(offlineState);
  const offlineHtml = renderNodes(offlineView.body);
  assert.match(offlineHtml, /<h2>Offline<\/h2>/);
  assert.match(offlineHtml, /No saved results\./);
  assert.match(offlineHtml, /Offline \(2\)/);
  assert.doesNotMatch(offlineHtml, /All sources failed/);
  assert.match(
    offlineView.announcement ?? "",
    /^Offline\. 0 results, 2 skipped sources\.$/,
  );
});
