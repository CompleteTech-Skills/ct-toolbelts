import test from "node:test";
import assert from "node:assert/strict";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { createSearchCache } from "../packages/core/src/search-cache.ts";

const POLICY = {
  saveToDisk: true,
  keepMs: 90 * 24 * 60 * 60 * 1_000,
  dailyLimit: 1,
};

function memoryFile() {
  let contents;
  return {
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
    counts() {
      return JSON.parse(contents ?? '{"counts":{}}').counts;
    },
  };
}

function connector(source, calls) {
  return {
    source,
    async search(input) {
      calls.push({ source, text: input.text });
      return {
        ok: true,
        results: [
          {
            source,
            name: `${source}-${input.text}`,
            listingUrl: `https://fixture.test/${source}/${input.text}`,
            scores: [],
          },
        ],
      };
    },
  };
}

function open(file, clock) {
  return createSearchCache({ file, now: () => clock.now });
}

async function run(cache, source, input, calls) {
  const search = createCachedSourceSearch(
    connector(source, calls),
    cache,
    POLICY,
  );
  return searchAllSources([search], { text: input }, { timeLimitMs: 1_000 });
}

function count(source, day) {
  return JSON.stringify([source, day]);
}

test("daily source quotas use full UTC calendar dates across month and year boundaries", async (t) => {
  await t.test(
    "January 31 to March 31 keeps the exhausted source blocked until its exact reset",
    async () => {
      const file = memoryFile();
      const clock = { now: Date.UTC(2028, 0, 31, 23, 59) };
      const calls = [];
      const initial = open(file, clock);

      const spent = await run(initial, "jan-source", "jan31", calls);
      assert.equal(spent.found.length, 1);
      assert.equal(calls.length, 1);
      assert.deepEqual(file.counts(), {
        [count("jan-source", "2028-01-31")]: 1,
      });

      clock.now = Date.UTC(2028, 2, 31, 12);
      const marchCache = open(file, clock);
      const march = await run(marchCache, "jan-source", "mar31", calls);
      assert.equal(march.found.length, 1);
      assert.equal(calls.length, 2);
      assert.deepEqual(file.counts(), {
        [count("jan-source", "2028-01-31")]: 1,
        [count("jan-source", "2028-03-31")]: 1,
      });

      const blocked = await run(
        open(file, clock),
        "jan-source",
        "mar31-new",
        calls,
      );
      assert.deepEqual(blocked.found, []);
      assert.deepEqual(blocked.skipped, [
        {
          source: "jan-source",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: Date.UTC(2028, 3, 1),
        },
      ]);
      assert.equal(calls.length, 2);
      assert.deepEqual(file.counts(), {
        [count("jan-source", "2028-01-31")]: 1,
        [count("jan-source", "2028-03-31")]: 1,
      });

      clock.now = Date.UTC(2028, 3, 1);
      const reset = await run(open(file, clock), "jan-source", "apr1", calls);
      assert.equal(reset.found.length, 1);
      assert.equal(calls.length, 3);
      assert.deepEqual(file.counts(), {
        [count("jan-source", "2028-01-31")]: 1,
        [count("jan-source", "2028-03-31")]: 1,
        [count("jan-source", "2028-04-01")]: 1,
      });
    },
  );

  await t.test(
    "February 28, leap day, and March 1 each have their own quota window",
    async () => {
      const file = memoryFile();
      const clock = { now: Date.UTC(2028, 1, 28, 23, 30) };
      const calls = [];
      const cache = open(file, clock);

      assert.equal(
        (await run(cache, "feb-source", "feb28", calls)).found.length,
        1,
      );
      assert.deepEqual(file.counts(), {
        [count("feb-source", "2028-02-28")]: 1,
      });

      clock.now = Date.UTC(2028, 1, 29, 0, 1);
      const leapDay = await run(
        open(file, clock),
        "feb-source",
        "feb29",
        calls,
      );
      assert.equal(leapDay.found.length, 1);
      assert.equal(calls.length, 2);
      assert.deepEqual(file.counts(), {
        [count("feb-source", "2028-02-28")]: 1,
        [count("feb-source", "2028-02-29")]: 1,
      });

      clock.now = Date.UTC(2028, 2, 1);
      const march = await run(open(file, clock), "feb-source", "mar1", calls);
      assert.equal(march.found.length, 1);
      assert.equal(calls.length, 3);
      assert.deepEqual(file.counts(), {
        [count("feb-source", "2028-02-28")]: 1,
        [count("feb-source", "2028-02-29")]: 1,
        [count("feb-source", "2028-03-01")]: 1,
      });
    },
  );

  await t.test(
    "December to January resets by year and reports each exhausted source",
    async () => {
      const file = memoryFile();
      const clock = { now: Date.UTC(2028, 11, 31, 23, 45) };
      const calls = [];
      const cache = open(file, clock);
      assert.equal(
        (await run(cache, "dec-source", "dec31", calls)).found.length,
        1,
      );
      assert.equal(
        (await run(cache, "other-source", "dec31", calls)).found.length,
        1,
      );

      clock.now = Date.UTC(2029, 0, 1);
      const reopened = open(file, clock);
      assert.equal(
        (await run(reopened, "dec-source", "jan1", calls)).found.length,
        1,
      );
      assert.equal(
        (await run(reopened, "other-source", "jan1", calls)).found.length,
        1,
      );
      assert.equal(calls.length, 4);
      assert.deepEqual(file.counts(), {
        [count("dec-source", "2028-12-31")]: 1,
        [count("other-source", "2028-12-31")]: 1,
        [count("dec-source", "2029-01-01")]: 1,
        [count("other-source", "2029-01-01")]: 1,
      });

      const overflow = await searchAllSources(
        [
          createCachedSourceSearch(
            connector("dec-source", calls),
            reopened,
            POLICY,
          ),
          createCachedSourceSearch(
            connector("other-source", calls),
            reopened,
            POLICY,
          ),
        ],
        { text: "jan1-overflow" },
        { timeLimitMs: 1_000 },
      );
      assert.deepEqual(overflow.found, []);
      assert.deepEqual(overflow.skipped, [
        {
          source: "dec-source",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: Date.UTC(2029, 0, 2),
        },
        {
          source: "other-source",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt: Date.UTC(2029, 0, 2),
        },
      ]);
      assert.equal(calls.length, 4);
    },
  );

  await t.test(
    "a fresh answer across reset does not consume the new day's allowance",
    async () => {
      const file = memoryFile();
      const clock = { now: Date.UTC(2028, 0, 31, 23, 59) };
      const calls = [];
      const cache = open(file, clock);
      const cached = await run(cache, "cached-source", "same-query", calls);
      assert.equal(cached.found.length, 1);
      assert.equal(calls.length, 1);

      clock.now = Date.UTC(2028, 1, 1, 0, 1);
      const reopened = open(file, clock);
      const hit = await run(reopened, "cached-source", "same-query", calls);
      assert.equal(hit.found.length, 1);
      assert.equal(hit.found[0].results[0].name, "cached-source-same-query");
      assert.equal(calls.length, 1);

      const newQuery = await run(reopened, "cached-source", "new-query", calls);
      assert.equal(newQuery.found.length, 1);
      assert.equal(calls.length, 2);
      assert.deepEqual(file.counts(), {
        [count("cached-source", "2028-01-31")]: 1,
        [count("cached-source", "2028-02-01")]: 1,
      });
    },
  );
});
