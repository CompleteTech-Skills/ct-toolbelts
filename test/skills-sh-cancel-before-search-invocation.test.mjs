import test from "node:test";
import assert from "node:assert/strict";
import { createSkillsShConnector } from "../packages/connectors/src/skills-sh.ts";

const OFFLINE_RESULT = {
  ok: false,
  kind: "offline",
  message: "The source could not be reached.",
};

const NOT_INSTALLED_RESULT = {
  ok: false,
  kind: "not-installed",
  message: "The skills package is not installed.",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test("cancellation between loader resolution and search resumption makes zero queries", async () => {
  const load = deferred();
  const calls = [];
  let loadCount = 0;

  const searchFn = async (query, options) => {
    calls.push({ query, options });
    return [
      { name: "Official", source: "official-org/tools@official", installs: 20 },
      { name: "Community", source: "other-org/helper@community", installs: 5 },
    ];
  };

  const connector = createSkillsShConnector({
    official: { owners: ["official-org"] },
    loadSearch: () => {
      loadCount += 1;
      return load.promise;
    },
  });

  const controller = new AbortController();
  const canceled = connector.search(
    { text: "canceled query", owner: "canceled-owner", limit: 3 },
    controller.signal,
  );

  // Attached after raceAbort's listener so abort runs after raceAbort removes
  // its abort event listener and before the awaiting search resumes.
  load.promise.then(() => {
    controller.abort();
  });
  load.resolve(searchFn);

  assert.deepEqual(await canceled, OFFLINE_RESULT);
  assert.deepEqual(calls, []);
  assert.equal(loadCount, 1);

  const next = await connector.search({
    text: "usable query",
    owner: "active-owner",
    limit: 4,
  });
  assert.equal(next.ok, true);
  assert.deepEqual(calls, [
    { query: "usable query", options: { owner: "active-owner", limit: 4 } },
  ]);
  assert.equal(next.results.length, 2);
  assert.deepEqual(next.results[0].official, {
    basis: "skills.sh official list",
  });
  assert.equal(Object.hasOwn(next.results[1], "official"), false);
  assert.equal(loadCount, 1);
});

test("concurrent active caller completes with only its own parameters and official evidence", async () => {
  const canceledLoad = deferred();
  const activeLoad = deferred();
  const calls = [];
  let loadCount = 0;

  const searchFn = async (query, options) => {
    calls.push({ query, options });
    return [
      { name: "Matched", source: "acme/official-repo@matched", installs: 99 },
      { name: "Unmatched", source: "acme/other-repo@unmatched", installs: 12 },
    ];
  };

  const connector = createSkillsShConnector({
    official: { repos: ["github.com/acme/official-repo"] },
    loadSearch: () => {
      loadCount += 1;
      return loadCount === 1 ? canceledLoad.promise : activeLoad.promise;
    },
  });

  const controller = new AbortController();
  const canceled = connector.search(
    { text: "aborted query", owner: "aborted-owner", limit: 2 },
    controller.signal,
  );
  const active = connector.search({
    text: "active query",
    owner: "acme",
    limit: 5,
  });

  canceledLoad.promise.then(() => {
    controller.abort();
  });
  canceledLoad.resolve(searchFn);
  activeLoad.resolve(searchFn);

  assert.deepEqual(await canceled, OFFLINE_RESULT);
  const activeResult = await active;
  assert.equal(activeResult.ok, true);
  assert.equal(activeResult.results.length, 2);
  assert.deepEqual(activeResult.results[0].official, {
    basis: "skills.sh official list",
  });
  assert.equal(Object.hasOwn(activeResult.results[1], "official"), false);

  assert.deepEqual(calls, [
    { query: "active query", options: { owner: "acme", limit: 5 } },
  ]);
  assert.equal(loadCount, 2);
});

test("already-loaded path skips query when aborted and stays usable afterward", async () => {
  const calls = [];
  let loadCount = 0;

  const connector = createSkillsShConnector({
    official: { owners: ["trusted"] },
    loadSearch: async () => {
      loadCount += 1;
      return async (query, options) => {
        calls.push({ query, options });
        return [
          { name: "Trusted", source: "trusted/kit@tool", installs: 7 },
          { name: "External", source: "external/kit@tool", installs: 3 },
        ];
      };
    },
  });

  const first = await connector.search({
    text: "warmup",
    owner: "trusted",
    limit: 2,
  });
  assert.equal(first.ok, true);
  assert.equal(loadCount, 1);

  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(
    await connector.search(
      { text: "should not run", owner: "other", limit: 6 },
      controller.signal,
    ),
    OFFLINE_RESULT,
  );
  assert.equal(calls.length, 1);
  assert.equal(loadCount, 1);

  const after = await connector.search({
    text: "after cancel",
    owner: "trusted",
    limit: 4,
  });
  assert.equal(after.ok, true);
  assert.deepEqual(calls, [
    { query: "warmup", options: { owner: "trusted", limit: 2 } },
    { query: "after cancel", options: { owner: "trusted", limit: 4 } },
  ]);
  assert.deepEqual(after.results[0].official, {
    basis: "skills.sh official list",
  });
  assert.equal(Object.hasOwn(after.results[1], "official"), false);
  assert.equal(loadCount, 1);
});

test("missing-package and later-page behavior remain preserved", async () => {
  const load = deferred();
  let loadCount = 0;
  let searchCalls = 0;

  const connector = createSkillsShConnector({
    loadSearch: () => {
      loadCount += 1;
      if (loadCount === 1) return load.promise;
      if (loadCount === 2) return Promise.reject(new Error("missing"));
      return Promise.resolve(async () => {
        searchCalls += 1;
        return [];
      });
    },
  });

  assert.deepEqual(await connector.search({ text: "later page", page: 2 }), {
    ok: true,
    results: [],
    more: false,
    dropped: 0,
  });
  assert.equal(loadCount, 0);

  const missingFirst = connector.search({ text: "missing one" });
  load.resolve(undefined);
  assert.deepEqual(await missingFirst, NOT_INSTALLED_RESULT);
  assert.equal(loadCount, 1);

  assert.deepEqual(
    await connector.search({ text: "missing two" }),
    NOT_INSTALLED_RESULT,
  );
  assert.equal(loadCount, 2);

  const ok = await connector.search({ text: "available" });
  assert.equal(ok.ok, true);
  assert.equal(loadCount, 3);
  assert.equal(searchCalls, 1);
});
