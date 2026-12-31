import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const SOURCE = "fixture-primary";
const BACKOFF_SOURCE = "fixture-backoff";
const QUERY = { text: "year boundary fixture", owner: "sample-org", limit: 5 };
const POLICY = {
  saveToDisk: true,
  keepMs: 84 * 60 * 60 * 1_000,
  dailyLimit: 2,
};

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "cache-quota-year-transition-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function listing(source, page, response) {
  return {
    source,
    name: `${source}-page-${page}-response-${response}`,
    listingUrl: `https://fixture.test/${source}/${page}/${response}`,
    scores: [],
  };
}

function makeConnector(source, now, requests, { backoffUntil } = {}) {
  let response = 0;
  return {
    source,
    async search(input) {
      response++;
      requests.push({ source, page: input.page, at: now(), response });
      if (backoffUntil !== undefined) {
        return {
          ok: false,
          kind: "offline",
          message: "fixture source is waiting",
          retryAt: backoffUntil,
        };
      }
      return {
        ok: true,
        results: [listing(source, input.page, response)],
      };
    },
  };
}

function countKey(source, day) {
  return JSON.stringify([source, day]);
}

function requestAt(requests, source, page) {
  const request = requests.find(
    (entry) => entry.source === source && entry.page === page,
  );
  assert.ok(request, `missing request for ${source} page ${page}`);
  return request;
}

test("reopened search cache preserves year-end quota, response lifetime, and independent backoff", async (t) => {
  const cachePath = join(await sandbox(t), "search-cache.json");
  const dec31 = Date.UTC(2027, 11, 31, 23, 30);
  const jan1 = Date.UTC(2028, 0, 1, 0, 30);
  const monday = Date.UTC(2028, 0, 3, 9, 0);
  const mondayExpiry = dec31 + POLICY.keepMs;
  const backoffUntil = Date.UTC(2028, 0, 4, 12, 0);
  let now = dec31;
  const requests = [];
  const primary = makeConnector(SOURCE, () => now, requests);
  const backoff = makeConnector(BACKOFF_SOURCE, () => now, requests, {
    backoffUntil,
  });
  const open = () =>
    createSearchCache({ file: nodeCacheFile(cachePath), now: () => now });
  const sources = (cache) => [
    createCachedSourceSearch(primary, cache, POLICY),
    createCachedSourceSearch(backoff, cache, POLICY),
  ];
  const search = (cache, input) =>
    searchAllSources(sources(cache), input, { timeLimitMs: 30_000 });

  // Friday's first page spans midnight and the weekend. The second distinct
  // request consumes the rest of Friday's fixture budget.
  const fridayCache = open();
  const fridayPage = await search(fridayCache, { ...QUERY, page: 1 });
  assert.deepEqual(
    fridayPage.found.map((entry) => entry.source),
    [SOURCE],
  );
  assert.deepEqual(fridayPage.skipped, [
    {
      source: BACKOFF_SOURCE,
      reason: "offline",
      message: "Source is offline.",
      retryAt: backoffUntil,
    },
  ]);
  assert.equal(
    fridayPage.found[0].results[0].name,
    `${SOURCE}-page-1-response-1`,
  );
  assert.equal(requestAt(requests, SOURCE, 1).at, dec31);

  now = dec31 + 10 * 60 * 1_000;
  const fridayPageTwo = await search(fridayCache, { ...QUERY, page: 2 });
  assert.equal(
    fridayPageTwo.found[0].results[0].name,
    `${SOURCE}-page-2-response-2`,
  );
  assert.equal(requestAt(requests, SOURCE, 2).at, now);

  // Saturday's new UTC date has a fresh allowance. The saved page is served
  // without a charge, while page three consumes the first new-day request.
  now = jan1;
  const saturdayCache = open();
  const cachedPage = await search(saturdayCache, { ...QUERY, page: 1 });
  assert.deepEqual(cachedPage.found[0], {
    source: SOURCE,
    results: [listing(SOURCE, 1, 1)],
    more: false,
  });
  const freshPage = await search(saturdayCache, { ...QUERY, page: 3 });
  assert.equal(
    freshPage.found[0].results[0].name,
    `${SOURCE}-page-3-response-3`,
  );
  assert.equal(requestAt(requests, SOURCE, 3).at, jan1);

  now = jan1 + 60 * 60 * 1_000;
  const secondFreshPage = await search(saturdayCache, { ...QUERY, page: 4 });
  assert.equal(
    secondFreshPage.found[0].results[0].name,
    `${SOURCE}-page-4-response-4`,
  );
  assert.equal(requestAt(requests, SOURCE, 4).at, now);

  // Monday starts a fresh budget after the weekend. Spend it, then reopen
  // while exhausted. The old cached page still works and a new page is blocked.
  now = monday;
  const mondayCache = open();
  const mondayPageFive = await search(mondayCache, { ...QUERY, page: 5 });
  assert.equal(
    mondayPageFive.found[0].results[0].name,
    `${SOURCE}-page-5-response-5`,
  );
  now = monday + 60 * 60 * 1_000;
  const mondayPageSix = await search(mondayCache, { ...QUERY, page: 6 });
  assert.ok(mondayPageSix.found[0], JSON.stringify(mondayPageSix));
  assert.equal(
    mondayPageSix.found[0].results[0].name,
    `${SOURCE}-page-6-response-6`,
  );
  const mondayReopened = open();
  const mondayCached = await search(mondayReopened, { ...QUERY, page: 1 });
  assert.equal(
    mondayCached.found[0].results[0].name,
    `${SOURCE}-page-1-response-1`,
  );
  const mondayBlocked = await search(mondayReopened, { ...QUERY, page: 7 });
  assert.deepEqual(mondayBlocked.found, []);
  assert.deepEqual(mondayBlocked.skipped, [
    {
      source: SOURCE,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: Date.UTC(2028, 0, 4),
    },
    {
      source: BACKOFF_SOURCE,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: backoffUntil,
    },
  ]);

  // Spend Tuesday's allowance before the original response expires. At its
  // exact expiry, it no longer bypasses the exhausted quota.
  now = Date.UTC(2028, 0, 4, 0, 30);
  const tuesdayCache = open();
  await search(tuesdayCache, { ...QUERY, page: 8 });
  now += 60 * 60 * 1_000;
  await search(tuesdayCache, { ...QUERY, page: 9 });
  now = mondayExpiry;
  assert.ok(now < backoffUntil);
  const expiryCache = open();
  const expiredAndBlocked = await search(expiryCache, { ...QUERY, page: 1 });
  assert.deepEqual(expiredAndBlocked.found, []);
  assert.deepEqual(expiredAndBlocked.skipped, [
    {
      source: SOURCE,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: Date.UTC(2028, 0, 5),
    },
    {
      source: BACKOFF_SOURCE,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: backoffUntil,
    },
  ]);
  assert.deepEqual(
    requests
      .map(({ source, page, at }) => ({ source, page, at }))
      .sort(
        (left, right) =>
          (left.source < right.source
            ? -1
            : left.source > right.source
              ? 1
              : 0) || left.page - right.page,
      ),
    [
      { source: BACKOFF_SOURCE, page: 1, at: dec31 },
      { source: SOURCE, page: 1, at: dec31 },
      { source: SOURCE, page: 2, at: dec31 + 10 * 60 * 1_000 },
      { source: SOURCE, page: 3, at: jan1 },
      { source: SOURCE, page: 4, at: jan1 + 60 * 60 * 1_000 },
      { source: SOURCE, page: 5, at: monday },
      { source: SOURCE, page: 6, at: monday + 60 * 60 * 1_000 },
      { source: SOURCE, page: 8, at: Date.UTC(2028, 0, 4, 0, 30) },
      { source: SOURCE, page: 9, at: Date.UTC(2028, 0, 4, 1, 30) },
    ],
  );

  const persisted = JSON.parse(await readFile(cachePath, "utf8"));
  assert.deepEqual(persisted.counts, {
    [countKey(SOURCE, "2027-12-31")]: 2,
    [countKey(BACKOFF_SOURCE, "2027-12-31")]: 1,
    [countKey(SOURCE, "2028-01-01")]: 2,
    [countKey(SOURCE, "2028-01-03")]: 2,
    [countKey(SOURCE, "2028-01-04")]: 2,
  });
  assert.equal(persisted.blocks[BACKOFF_SOURCE], backoffUntil);
  assert.equal(persisted.blocks[SOURCE], undefined);
});
