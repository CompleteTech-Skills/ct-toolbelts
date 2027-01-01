import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const REPO = "github.com/example-org/sample-skills";
const SHARED_PATH = "skills/shared-skill";
const SPLIT_PATH_A = "skills/shared-skill-a";
const SPLIT_PATH_B = "skills/shared-skill-b";
const QUERY = { text: "sample skill", limit: 10, page: 1 };

const T0 = Date.UTC(2026, 5, 1, 23, 55, 0);
const T1_ALPHA_EXPIRED = T0 + 60_000;
const T2_BOTH_EXPIRED = T0 + 120_000;
const T3_WARM_REPEAT = T0 + 150_000;
const T4_NEXT_WINDOW = Date.UTC(2026, 5, 2, 0, 0, 0);

const DAY_1 = "2026-06-01";
const DAY_2 = "2026-06-02";

const POLICIES = {
  alpha: { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 },
  beta: { saveToDisk: true, keepMs: 120_000, dailyLimit: 2 },
};

function memoryFile() {
  let text;
  let reads = 0;
  let writes = 0;
  return {
    async read() {
      reads += 1;
      return text;
    },
    async replace(next) {
      writes += 1;
      text = next;
    },
    snapshot() {
      return text === undefined ? undefined : JSON.parse(text);
    },
    stats() {
      return { reads, writes };
    },
  };
}

function cacheKey(source, input) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        source,
        input.text.trim(),
        input.owner,
        input.limit,
        input.page,
      ]),
    )
    .digest("hex");
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function makeListing(source, name, path) {
  return {
    source,
    name,
    listingUrl: `https://fixture.example/${source}/${path}`,
    repo: REPO,
    path,
  };
}

function observeCache(inner) {
  const answers = [];
  return {
    answers,
    clear: () => inner.clear(),
    async search(source, input, policy, ask) {
      const answer = await inner.search(source, input, policy, ask);
      answers.push({ source, answer });
      return answer;
    },
  };
}

function bySource(observed, source) {
  const entry = observed.answers.find((item) => item.source === source);
  assert.ok(entry, `expected cache answer for ${source}`);
  return entry.answer;
}

test("deduplicated search preserves per-source quota attribution when merged origin splits", async () => {
  const file = memoryFile();
  let now = T0;
  const calls = [];
  const callCounts = () => ({
    alpha: calls.filter((call) => call.source === "alpha").length,
    beta: calls.filter((call) => call.source === "beta").length,
  });

  let betaPaths = [SHARED_PATH];
  let alphaPaths = [SHARED_PATH];

  function openSession() {
    const rawCache = createSearchCache({ file, now: () => now });
    const observed = observeCache(rawCache);
    const sources = ["alpha", "beta"].map((source) =>
      createCachedSourceSearch(
        {
          source,
          async search(input) {
            calls.push({ source, text: input.text, at: now });
            const paths = source === "alpha" ? alphaPaths : betaPaths;
            return {
              ok: true,
              results: paths.map((path) =>
                makeListing(source, "sample-skill", path),
              ),
              more: false,
            };
          },
        },
        observed,
        POLICIES[source],
      ),
    );
    return { observed, sources };
  }

  async function runSearch(sources) {
    const result = await searchAllSources(sources, QUERY, {
      timeLimitMs: 1_000,
    });
    const listings = result.found.flatMap((entry) => entry.results);
    return {
      result,
      merged: mergeListings(listings),
    };
  }

  // Phase 1: Both sources fetch the same repository and folder in parallel.
  const firstSession = openSession();
  const initial = await runSearch(firstSession.sources);

  assert.equal(initial.result.skipped.length, 0);
  assert.deepEqual(callCounts(), { alpha: 1, beta: 1 });
  assert.deepEqual(calls, [
    { source: "alpha", text: QUERY.text, at: T0 },
    { source: "beta", text: QUERY.text, at: T0 },
  ]);
  assert.equal(bySource(firstSession.observed, "alpha").fetchedAt, T0);
  assert.equal(bySource(firstSession.observed, "alpha").fromCache, undefined);
  assert.equal(bySource(firstSession.observed, "beta").fetchedAt, T0);
  assert.equal(bySource(firstSession.observed, "beta").fromCache, undefined);

  assert.equal(initial.merged.length, 1);
  assert.deepEqual(initial.merged[0].origin, {
    repo: REPO,
    path: SHARED_PATH,
  });
  assert.deepEqual(initial.merged[0].foundOn, ["alpha", "beta"]);
  assert.equal(initial.merged[0].listings.length, 2);

  const initialState = file.snapshot();
  assert.equal(initialState.counts[countKey("alpha", DAY_1)], 1);
  assert.equal(initialState.counts[countKey("beta", DAY_1)], 1);
  assert.equal(initialState.results[cacheKey("alpha", QUERY)].fetchedAt, T0);
  assert.equal(initialState.results[cacheKey("beta", QUERY)].fetchedAt, T0);
  assert.equal(
    initialState.results[cacheKey("alpha", QUERY)].keepMs,
    POLICIES.alpha.keepMs,
  );
  assert.equal(
    initialState.results[cacheKey("beta", QUERY)].keepMs,
    POLICIES.beta.keepMs,
  );

  // Phase 2: Reopen after alpha's shorter retention expires while beta is still warm.
  // Alpha's daily limit (1) is exhausted, so it must be named as skipped.
  now = T1_ALPHA_EXPIRED;
  const secondSession = openSession();
  const alphaExpired = await runSearch(secondSession.sources);

  assert.deepEqual(callCounts(), { alpha: 1, beta: 1 });
  assert.deepEqual(alphaExpired.result.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: T4_NEXT_WINDOW,
    },
  ]);
  assert.equal(
    bySource(secondSession.observed, "alpha").message,
    "Daily search limit reached for alpha",
  );
  assert.equal(
    bySource(secondSession.observed, "alpha").retryAt,
    T4_NEXT_WINDOW,
  );
  assert.equal(bySource(secondSession.observed, "beta").fromCache, true);
  assert.equal(bySource(secondSession.observed, "beta").fetchedAt, T0);

  assert.equal(alphaExpired.merged.length, 1);
  assert.deepEqual(alphaExpired.merged[0].origin, {
    repo: REPO,
    path: SHARED_PATH,
  });
  assert.deepEqual(alphaExpired.merged[0].foundOn, ["beta"]);
  assert.deepEqual(
    alphaExpired.merged[0].listings.map((item) => item.source),
    ["beta"],
  );

  // Phase 3: Reopen after beta expires too; beta refreshes with two distinct folders.
  now = T2_BOTH_EXPIRED;
  betaPaths = [SPLIT_PATH_A, SPLIT_PATH_B];
  const thirdSession = openSession();
  const splitRefresh = await runSearch(thirdSession.sources);

  assert.deepEqual(callCounts(), { alpha: 1, beta: 2 });
  assert.deepEqual(calls[2], {
    source: "beta",
    text: QUERY.text,
    at: T2_BOTH_EXPIRED,
  });
  assert.deepEqual(splitRefresh.result.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: T4_NEXT_WINDOW,
    },
  ]);
  assert.equal(bySource(thirdSession.observed, "beta").fromCache, undefined);
  assert.equal(
    bySource(thirdSession.observed, "beta").fetchedAt,
    T2_BOTH_EXPIRED,
  );

  assert.equal(splitRefresh.merged.length, 2);
  assert.deepEqual(
    splitRefresh.merged.map((group) => ({
      origin: group.origin,
      foundOn: group.foundOn,
      sources: group.listings.map((item) => item.source),
    })),
    [
      {
        origin: { repo: REPO, path: SPLIT_PATH_A },
        foundOn: ["beta"],
        sources: ["beta"],
      },
      {
        origin: { repo: REPO, path: SPLIT_PATH_B },
        foundOn: ["beta"],
        sources: ["beta"],
      },
    ],
  );

  const afterSplitState = file.snapshot();
  assert.equal(afterSplitState.counts[countKey("alpha", DAY_1)], 1);
  assert.equal(afterSplitState.counts[countKey("beta", DAY_1)], 2);
  assert.equal(
    afterSplitState.results[cacheKey("beta", QUERY)].fetchedAt,
    T2_BOTH_EXPIRED,
  );
  assert.equal(afterSplitState.results[cacheKey("alpha", QUERY)], undefined);

  // Phase 4: Warm repeat before beta expires sends no request to either source.
  now = T3_WARM_REPEAT;
  const fourthSession = openSession();
  const warmRepeat = await runSearch(fourthSession.sources);

  assert.deepEqual(callCounts(), { alpha: 1, beta: 2 });
  assert.deepEqual(warmRepeat.result.skipped, [
    {
      source: "alpha",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: T4_NEXT_WINDOW,
    },
  ]);
  assert.equal(bySource(fourthSession.observed, "beta").fromCache, true);
  assert.equal(
    bySource(fourthSession.observed, "beta").fetchedAt,
    T2_BOTH_EXPIRED,
  );
  assert.deepEqual(
    warmRepeat.merged.map((group) => ({
      origin: group.origin,
      foundOn: group.foundOn,
    })),
    [
      { origin: { repo: REPO, path: SPLIT_PATH_A }, foundOn: ["beta"] },
      { origin: { repo: REPO, path: SPLIT_PATH_B }, foundOn: ["beta"] },
    ],
  );

  // Phase 5: Next UTC quota window lets alpha contribute again.
  now = T4_NEXT_WINDOW;
  alphaPaths = [SPLIT_PATH_A];
  const fifthSession = openSession();
  const nextWindow = await runSearch(fifthSession.sources);

  assert.equal(nextWindow.result.skipped.length, 0);
  assert.deepEqual(callCounts(), { alpha: 2, beta: 3 });
  assert.deepEqual(calls.slice(3), [
    { source: "alpha", text: QUERY.text, at: T4_NEXT_WINDOW },
    { source: "beta", text: QUERY.text, at: T4_NEXT_WINDOW },
  ]);
  assert.equal(
    bySource(fifthSession.observed, "alpha").fetchedAt,
    T4_NEXT_WINDOW,
  );
  assert.equal(bySource(fifthSession.observed, "alpha").fromCache, undefined);
  assert.equal(
    bySource(fifthSession.observed, "beta").fetchedAt,
    T4_NEXT_WINDOW,
  );
  assert.equal(bySource(fifthSession.observed, "beta").fromCache, undefined);

  assert.deepEqual(
    nextWindow.merged.map((group) => ({
      origin: group.origin,
      foundOn: group.foundOn,
    })),
    [
      {
        origin: { repo: REPO, path: SPLIT_PATH_A },
        foundOn: ["alpha", "beta"],
      },
      { origin: { repo: REPO, path: SPLIT_PATH_B }, foundOn: ["beta"] },
    ],
  );

  const nextWindowState = file.snapshot();
  assert.equal(nextWindowState.counts[countKey("alpha", DAY_1)], 1);
  assert.equal(nextWindowState.counts[countKey("beta", DAY_1)], 2);
  assert.equal(nextWindowState.counts[countKey("alpha", DAY_2)], 1);
  assert.equal(nextWindowState.counts[countKey("beta", DAY_2)], 1);
  assert.equal(
    nextWindowState.results[cacheKey("alpha", QUERY)].fetchedAt,
    T4_NEXT_WINDOW,
  );
  assert.equal(
    nextWindowState.results[cacheKey("beta", QUERY)].fetchedAt,
    T4_NEXT_WINDOW,
  );
});
