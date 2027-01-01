import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function resultFor(name, source, installs) {
  return [{ name, source, installs }];
}

test("simultaneous first searches keep loader cancellation and evidence local", async (t) => {
  await t.test(
    "a canceled loader can reject late without poisoning the survivor or cache",
    async () => {
      const firstLoad = deferred();
      const secondLoad = deferred();
      const searchCalls = [];
      let loadCount = 0;
      const connector = createSkillsShConnector({
        official: { owners: ["official-owner"] },
        loadSearch: () => {
          loadCount += 1;
          return loadCount === 1 ? firstLoad.promise : secondLoad.promise;
        },
      });
      const canceledController = new AbortController();

      const canceledSearch = connector.search(
        { text: "abandoned query", owner: "abandoned-owner", limit: 2 },
        canceledController.signal,
      );
      const survivingSearch = connector.search({
        text: "surviving query",
        owner: "official-owner",
        limit: 3,
      });
      canceledController.abort();

      assert.deepEqual(await canceledSearch, {
        ok: false,
        kind: "offline",
        message: "The source could not be reached.",
      });

      secondLoad.resolve(async (query, options) => {
        searchCalls.push({ query, options });
        return resultFor("Survivor", "official-owner/survivor", 31);
      });
      const survivor = await survivingSearch;
      assert.equal(survivor.ok, true);
      assert.deepEqual(searchCalls, [
        {
          query: "surviving query",
          options: { owner: "official-owner", limit: 3 },
        },
      ]);
      assert.equal(
        survivor.results[0].repo,
        "github.com/official-owner/survivor",
      );
      assert.deepEqual(survivor.results[0].official, {
        basis: "skills.sh official list",
      });

      firstLoad.reject(new Error("late package load failure"));
      const followup = await connector.search({
        text: "followup query",
        owner: "community-owner",
        limit: 4,
      });
      assert.equal(followup.ok, true);
      assert.equal(loadCount, 2);
      assert.deepEqual(searchCalls[1], {
        query: "followup query",
        options: { owner: "community-owner", limit: 4 },
      });
      assert.equal(
        followup.results[0].repo,
        "github.com/official-owner/survivor",
      );
    },
  );

  await t.test(
    "cancellation after loading does not replace another query's search result",
    async () => {
      const loadA = deferred();
      const loadB = deferred();
      const searchA = deferred();
      const searchB = deferred();
      const searchCalls = [];
      let loadCount = 0;
      const searchFunction = (query, options) => {
        searchCalls.push({ query, options });
        return query === "cancel during search"
          ? searchA.promise
          : searchB.promise;
      };
      const connector = createSkillsShConnector({
        official: { repos: ["github.com/publisher/official-repo"] },
        loadSearch: () => {
          loadCount += 1;
          return loadCount === 1 ? loadA.promise : loadB.promise;
        },
      });
      const canceledController = new AbortController();

      const canceledSearch = connector.search(
        { text: "cancel during search", owner: "cancel-owner", limit: 5 },
        canceledController.signal,
      );
      const survivingSearch = connector.search({
        text: "keep this result",
        owner: "publisher",
        limit: 6,
      });
      loadA.resolve(searchFunction);
      loadB.resolve(searchFunction);

      await Promise.resolve();
      await Promise.resolve();
      assert.deepEqual(
        searchCalls.toSorted((left, right) =>
          left.query.localeCompare(right.query),
        ),
        [
          {
            query: "cancel during search",
            options: { owner: "cancel-owner", limit: 5 },
          },
          {
            query: "keep this result",
            options: { owner: "publisher", limit: 6 },
          },
        ].toSorted((left, right) => left.query.localeCompare(right.query)),
      );
      canceledController.abort();
      assert.deepEqual(await canceledSearch, {
        ok: false,
        kind: "offline",
        message: "The source could not be reached.",
      });

      searchB.resolve(
        resultFor("Official result", "publisher/official-repo", 67),
      );
      const survivor = await survivingSearch;
      assert.equal(survivor.ok, true);
      assert.equal(survivor.results[0].name, "Official result");
      assert.equal(
        survivor.results[0].repo,
        "github.com/publisher/official-repo",
      );
      assert.deepEqual(survivor.results[0].official, {
        basis: "skills.sh official list",
      });

      searchA.reject(new Error("late canceled search failure"));
      const followup = await connector.search({
        text: "after cancellation",
        owner: "followup-owner",
        limit: 7,
      });
      assert.equal(followup.ok, true);
      assert.equal(loadCount, 2);
      assert.deepEqual(searchCalls[2], {
        query: "after cancellation",
        options: { owner: "followup-owner", limit: 7 },
      });
      assert.deepEqual(followup.results[0].official, {
        basis: "skills.sh official list",
      });
    },
  );

  await t.test(
    "an unavailable package can be retried after simultaneous first attempts",
    async () => {
      const unavailableLoad = deferred();
      const successfulLoad = deferred();
      let loadCount = 0;
      const calls = [];
      const connector = createSkillsShConnector({
        loadSearch: () => {
          loadCount += 1;
          return loadCount === 1
            ? unavailableLoad.promise
            : successfulLoad.promise;
        },
      });

      const unavailable = connector.search({ text: "not installed yet" });
      const retry = connector.search({ text: "retry package" });
      unavailableLoad.resolve(undefined);
      successfulLoad.resolve(async (query, options) => {
        calls.push({ query, options });
        return resultFor("Retry result", "retry-owner/retry-repo", 8);
      });

      assert.deepEqual(await unavailable, {
        ok: false,
        kind: "not-installed",
        message: "The skills package is not installed.",
      });
      const retried = await retry;
      assert.equal(retried.ok, true);
      assert.deepEqual(calls, [
        { query: "retry package", options: { limit: 10 } },
      ]);

      const afterRetry = await connector.search({ text: "cached package" });
      assert.equal(afterRetry.ok, true);
      assert.equal(loadCount, 2);
      assert.deepEqual(calls[1], {
        query: "cached package",
        options: { limit: 10 },
      });
    },
  );
});
