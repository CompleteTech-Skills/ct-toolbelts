import assert from "node:assert/strict";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const sharedUrl = "https://catalog.example/listings/shared";

function listing(fields = {}) {
  return {
    source: "fixture",
    name: "shared listing",
    listingUrl: sharedUrl,
    scores: [],
    ...fields,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("reopened query cache keeps listing labels isolated through refresh", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "cache-label-isolation-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const directory = await realpath(temporary);
  const cachePath = join(directory, "search-cache.json");
  const start = Date.UTC(2026, 11, 30, 12);
  let now = start;
  const calls = [];
  const answers = new Map();
  const connector = {
    source: "fixture",
    async search(input) {
      calls.push(input.text);
      const answer = answers.get(input.text).shift();
      if (answer instanceof Promise) return answer;
      return { ok: true, results: [answer], more: false, dropped: 0 };
    },
  };
  const policy = { saveToDisk: true, keepMs: 1_000, dailyLimit: 4 };
  const makeSource = () =>
    createCachedSourceSearch(
      connector,
      createSearchCache({ file: nodeCacheFile(cachePath), now: () => now }),
      policy,
    );
  const source = makeSource();
  const queryA = { text: "alpha", limit: 10, page: 1 };
  const queryB = { text: "beta", limit: 10, page: 1 };
  const queryC = { text: "gamma", limit: 10, page: 1 };
  const queryD = { text: "delta", limit: 10, page: 1 };

  const alpha = deferred();
  const beta = deferred();
  answers.set("alpha", [alpha.promise]);
  answers.set("beta", [beta.promise]);
  const alphaPending = source.search(queryA);
  const betaPending = source.search(queryB);
  alpha.resolve({
    ok: true,
    results: [
      listing({
        tags: ["alpha-tag"],
        categories: ["alpha-category"],
        official: { basis: "alpha registry" },
      }),
    ],
    more: false,
    dropped: 0,
  });
  const alphaAnswer = await alphaPending;
  now = start + 200;
  beta.resolve({
    ok: true,
    results: [listing({ tags: ["beta-tag"], categories: ["beta-category"] })],
    more: false,
    dropped: 0,
  });
  assert.deepEqual(alphaAnswer.results, [
    listing({
      tags: ["alpha-tag"],
      categories: ["alpha-category"],
      official: { basis: "alpha registry" },
    }),
  ]);
  assert.deepEqual((await betaPending).results, [
    listing({ tags: ["beta-tag"], categories: ["beta-category"] }),
  ]);
  assert.deepEqual(calls, ["alpha", "beta"]);

  now = start + 300;
  const reopened = makeSource();
  const replayAlpha = await reopened.search(queryA);
  const replayBeta = await reopened.search(queryB);
  assert.deepEqual(replayAlpha.results, [
    listing({
      tags: ["alpha-tag"],
      categories: ["alpha-category"],
      official: { basis: "alpha registry" },
    }),
  ]);
  assert.deepEqual(replayBeta.results, [
    listing({ tags: ["beta-tag"], categories: ["beta-category"] }),
  ]);
  assert.deepEqual(calls, ["alpha", "beta"], "replay spends no requests");

  now = start + policy.keepMs;
  answers.set("alpha", [listing()]);
  const refreshedAlpha = await makeSource().search(queryA);
  assert.deepEqual(refreshedAlpha.results, [listing()]);
  assert.equal(Object.hasOwn(refreshedAlpha.results[0], "tags"), false);
  assert.equal(Object.hasOwn(refreshedAlpha.results[0], "categories"), false);
  assert.equal(Object.hasOwn(refreshedAlpha.results[0], "official"), false);

  const stableBeta = await makeSource().search(queryB);
  assert.deepEqual(stableBeta.results, [
    listing({ tags: ["beta-tag"], categories: ["beta-category"] }),
  ]);
  assert.deepEqual(calls, ["alpha", "beta", "alpha"]);

  refreshedAlpha.results[0].tags ??= [];
  refreshedAlpha.results[0].tags.push("caller mutation");
  refreshedAlpha.results[0].categories = ["caller mutation"];
  const betaAfterMutation = await makeSource().search(queryB);
  assert.deepEqual(betaAfterMutation.results, [
    listing({ tags: ["beta-tag"], categories: ["beta-category"] }),
  ]);
  const alphaAfterMutation = await makeSource().search(queryA);
  assert.deepEqual(alphaAfterMutation.results, [listing()]);

  answers.set("gamma", [listing({ tags: ["gamma-tag"] })]);
  assert.deepEqual((await makeSource().search(queryC)).results, [
    listing({ tags: ["gamma-tag"] }),
  ]);
  assert.deepEqual(calls, ["alpha", "beta", "alpha", "gamma"]);
  assert.deepEqual(await makeSource().search(queryD), {
    ok: false,
    kind: "limit-reached",
    message: "Daily search limit reached for fixture",
    retryAt: Date.UTC(2026, 11, 31),
  });
  assert.deepEqual(calls, ["alpha", "beta", "alpha", "gamma"]);
});
