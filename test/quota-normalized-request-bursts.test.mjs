import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCachedSourceSearch } from "../packages/core/src/cached-source-search.ts";
import {
  createSearchCache,
  nodeCacheFile,
} from "../packages/core/src/search-cache.ts";

const now = Date.UTC(2026, 11, 30, 12);
const sharedInputs = [
  { text: "  normalized query", owner: "alice", limit: 5, page: 1 },
  { text: "normalized query  ", owner: "alice", limit: 5, page: 1 },
  { text: " normalized query ", owner: "alice", limit: 5, page: 1 },
];

async function runScenario(t, mode) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "quota-burst-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = nodeCacheFile(join(root, "cache.json"));
  const calls = { alpha: [], beta: [] };
  const makeSource = (name) =>
    createCachedSourceSearch(
      {
        source: name,
        async search(input) {
          calls[name].push({ ...input });
          return {
            ok: true,
            results: [
              {
                source: name,
                name: `${name}:${input.owner ?? "all"}:${input.page}`,
                listingUrl: `https://example.test/${name}/${input.owner ?? "all"}/${input.page}`,
                scores: [],
              },
            ],
            more: false,
            dropped: 0,
          };
        },
      },
      createSearchCache({ file, now: () => now }),
      {
        saveToDisk: true,
        keepMs: 60_000,
        dailyLimit: name === "alpha" ? 3 : 1,
      },
    );
  const sources = { alpha: makeSource("alpha"), beta: makeSource("beta") };
  const invoke = (source, input) => sources[source].search(input);

  if (mode === "concurrent") {
    await Promise.all(sharedInputs.map((input) => invoke("alpha", input)));
  } else {
    for (const input of sharedInputs) await invoke("alpha", input);
  }
  const distinct = [
    ["alpha", { text: "normalized query", owner: "alice", limit: 5, page: 2 }],
    ["alpha", { text: "normalized query", owner: "bob", limit: 5, page: 1 }],
    ["beta", { text: "normalized query", owner: "alice", limit: 5, page: 1 }],
  ];
  if (mode === "concurrent") {
    await Promise.all(distinct.map(([source, input]) => invoke(source, input)));
  } else {
    for (const [source, input] of distinct) await invoke(source, input);
  }

  const callsBeforeReopen = structuredClone(calls);
  const reopened = {
    alpha: createCachedSourceSearch(
      {
        source: "alpha",
        async search(input) {
          calls.alpha.push({ ...input });
          return { ok: true, results: [], more: false, dropped: 0 };
        },
      },
      createSearchCache({ file, now: () => now }),
      { saveToDisk: true, keepMs: 60_000, dailyLimit: 3 },
    ),
    beta: createCachedSourceSearch(
      {
        source: "beta",
        async search(input) {
          calls.beta.push({ ...input });
          return { ok: true, results: [], more: false, dropped: 0 };
        },
      },
      createSearchCache({ file, now: () => now }),
      { saveToDisk: true, keepMs: 60_000, dailyLimit: 1 },
    ),
  };

  for (const input of sharedInputs) {
    const result = await reopened.alpha.search(input);
    assert.equal(result.ok, true);
    assert.equal(result.results[0].name, "alpha:alice:1");
  }
  assert.equal(
    (
      await reopened.alpha.search({
        text: "normalized query",
        owner: "alice",
        limit: 5,
        page: 2,
      })
    ).results[0].name,
    "alpha:alice:2",
  );
  assert.equal(
    (
      await reopened.alpha.search({
        text: "normalized query",
        owner: "bob",
        limit: 5,
        page: 1,
      })
    ).results[0].name,
    "alpha:bob:1",
  );
  assert.equal(
    (
      await reopened.beta.search({
        text: " normalized query ",
        owner: "alice",
        limit: 5,
        page: 1,
      })
    ).results[0].name,
    "beta:alice:1",
  );

  const alphaBlocked = await reopened.alpha.search({
    text: "normalized query",
    owner: "alice",
    limit: 5,
    page: 3,
  });
  const betaBlocked = await reopened.beta.search({
    text: "normalized query",
    owner: "alice",
    limit: 5,
    page: 2,
  });
  assert.equal(alphaBlocked.kind, "limit-reached");
  assert.equal(betaBlocked.kind, "limit-reached");

  return { calls, callsBeforeReopen };
}

test("normalized concurrent bursts reserve one cached result per equivalent request and source budget", async (t) => {
  const concurrent = await runScenario(t, "concurrent");
  const sequential = await runScenario(t, "sequential");

  assert.deepEqual(concurrent.callsBeforeReopen, {
    alpha: [
      { text: "  normalized query", owner: "alice", limit: 5, page: 1 },
      { text: "normalized query", owner: "alice", limit: 5, page: 2 },
      { text: "normalized query", owner: "bob", limit: 5, page: 1 },
    ],
    beta: [{ text: "normalized query", owner: "alice", limit: 5, page: 1 }],
  });
  assert.deepEqual(concurrent.calls, sequential.calls);
  assert.equal(concurrent.calls.alpha.length, 3);
  assert.equal(concurrent.calls.beta.length, 1);
});
