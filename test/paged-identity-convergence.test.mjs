import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { startSearchPageLifecycle } from "../packages/core/src/search-page-lifecycle.ts";

const SHARED_HASH = "a".repeat(64);
const OTHER_HASH = "b".repeat(64);
const SHARED_REPO = "github.com/example-org/toolkit";
const SHARED_PATH = "skills/release-notes";
const OTHER_REPO = "github.com/other-org/release-notes";
const OTHER_PATH = "tools/release-notes";

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeListing(source, name, listingUrl, overrides = {}) {
  return {
    source,
    name,
    listingUrl,
    scores: [{ label: "stars", value: 10 }],
    ...overrides,
  };
}

function makeControlledSources(pageMap, completionOrders) {
  const calls = [];
  const gatesByRound = [];

  const sources = Object.entries(pageMap).map(([sourceName, pages]) => ({
    source: sourceName,
    search(input, signal) {
      calls.push([sourceName, input.text, input.page]);
      const roundIndex = input.page - 1;
      const answer = pages[roundIndex];
      if (!answer) {
        return Promise.resolve({
          ok: false,
          kind: "bad-response",
          message: `unexpected page ${input.page} for ${sourceName}`,
        });
      }
      if (answer === "hang") {
        return new Promise((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        });
      }
      const gate = deferred();
      if (!gatesByRound[roundIndex]) gatesByRound[roundIndex] = new Map();
      gatesByRound[roundIndex].set(sourceName, {
        resolve: () => gate.resolve(answer),
      });
      return gate.promise;
    },
  }));

  async function releaseRound(roundIndex) {
    const order = completionOrders[roundIndex] ?? Object.keys(pageMap);
    const gates = gatesByRound[roundIndex] ?? new Map();
    for (const sourceName of order) {
      gates.get(sourceName)?.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  return { sources, calls, releaseRound };
}

function buildScenarioPages() {
  const alphaShared = makeListing(
    "alpha",
    "release-notes",
    "https://alpha.example/skills/release-notes",
    {
      description: "Generate release notes from merged changes.",
      contentHash: SHARED_HASH,
      sourceVersion: "1.2.0",
      tags: ["releases"],
      scores: [{ label: "stars", value: 42 }],
    },
  );
  const betaShared = makeListing(
    "beta",
    "release-notes",
    "https://beta.example/catalog/release-notes",
    {
      description: "Generate release notes from merged changes.",
      contentHash: SHARED_HASH,
      sourceVersion: "1.2.0",
      scores: [{ label: "installs", value: 310 }],
    },
  );
  const gammaShared = makeListing(
    "gamma",
    "release-notes",
    "https://gamma.example/entries/release-notes",
    {
      description: "Generate release notes from merged changes.",
      repo: SHARED_REPO,
      path: SHARED_PATH,
      contentHash: SHARED_HASH,
      sourceVersion: "1.2.0",
      scores: [{ label: "votes", value: 19 }],
    },
  );
  const sameNameOther = makeListing(
    "alpha",
    "release-notes",
    "https://alpha.example/other/release-notes",
    {
      description: "Unrelated tool that shares the same name.",
      repo: OTHER_REPO,
      path: OTHER_PATH,
      contentHash: OTHER_HASH,
      scores: [{ label: "stars", value: 7 }],
    },
  );
  const gammaOther = makeListing(
    "gamma",
    "commit-audit",
    "https://gamma.example/entries/commit-audit",
    {
      repo: "github.com/example-org/commit-audit",
      path: "skills/commit-audit",
      scores: [{ label: "votes", value: 11 }],
    },
  );
  const alphaFinal = makeListing(
    "alpha",
    "branch-check",
    "https://alpha.example/skills/branch-check",
    {
      repo: "github.com/example-org/branch-check",
      path: "skills/branch-check",
      scores: [{ label: "stars", value: 5 }],
    },
  );

  const pageMap = {
    alpha: [
      { ok: true, results: [alphaShared], more: true },
      { ok: true, results: [sameNameOther], more: true },
      { ok: true, results: [alphaFinal], more: false },
    ],
    beta: [{ ok: true, results: [betaShared], more: false }],
    gamma: [
      { ok: true, results: [gammaOther], more: true },
      { ok: true, results: [gammaShared], more: false },
    ],
  };

  const completeBatch = {
    found: [
      {
        source: "alpha",
        results: [alphaShared, sameNameOther, alphaFinal],
        more: false,
      },
      { source: "beta", results: [betaShared], more: false },
      { source: "gamma", results: [gammaOther, gammaShared], more: false },
    ],
    skipped: [],
  };

  return {
    pageMap,
    completeBatch,
    listings: {
      alphaShared,
      betaShared,
      gammaShared,
      sameNameOther,
      gammaOther,
      alphaFinal,
    },
  };
}

test("converges across uneven pages with late repo info and matches a single complete batch regardless of completion order", async () => {
  const { pageMap, completeBatch, listings } = buildScenarioPages();
  const baseline = combineSearchResults(completeBatch);

  const orders = [
    ["alpha", "beta", "gamma"],
    ["gamma", "beta", "alpha"],
    ["beta", "gamma", "alpha"],
  ];

  const snapshotsByOrder = [];

  for (const order of orders) {
    const { sources, calls, releaseRound } = makeControlledSources(pageMap, [
      order,
      [...order].reverse(),
      order,
    ]);

    const lifecyclePromise = startSearchPageLifecycle(
      sources,
      { text: "release-notes" },
      { timeLimitMs: 1_000 },
    );
    await releaseRound(0);
    const lifecycle = await lifecyclePromise;

    // Round 1: repo info has not arrived yet; alpha and beta merge on contentHash with null origin.
    const snap1 = lifecycle.snapshot();
    assert.equal(snap1.round, 1);
    assert.equal(snap1.hasMore, true);
    const round1 = combineSearchResults(snap1);
    assert.deepEqual(round1.moreSources, ["alpha", "gamma"]);
    assert.deepEqual(round1.skipped, []);
    assert.equal(round1.results.length, 2);

    const round1Shared = round1.results.find(
      (group) => group.name === "release-notes",
    );
    assert.ok(round1Shared);
    assert.equal(round1Shared.origin, null);
    assert.deepEqual(round1Shared.foundOn, ["alpha", "beta"]);
    assert.deepEqual(round1Shared.listings, [
      listings.alphaShared,
      listings.betaShared,
    ]);

    const round1Other = round1.results.find(
      (group) => group.name === "commit-audit",
    );
    assert.ok(round1Other);
    assert.deepEqual(round1Other.foundOn, ["gamma"]);
    assert.deepEqual(round1Other.listings, [listings.gammaOther]);

    // Round 2 (intermediate): gamma reveals repo/path for the three-site skill,
    // and alpha introduces a different skill with the same name.
    const next2Promise = lifecycle.next();
    await releaseRound(1);
    const snap2 = await next2Promise;
    assert.equal(snap2.round, 2);
    assert.equal(snap2.hasMore, true);
    const round2 = combineSearchResults(snap2);
    assert.deepEqual(round2.moreSources, ["alpha"]);
    assert.deepEqual(round2.skipped, []);
    assert.equal(round2.results.length, 3);

    const releaseNotesGroups2 = round2.results.filter(
      (group) => group.name === "release-notes",
    );
    assert.equal(releaseNotesGroups2.length, 2);

    const mergedThreeSite2 = releaseNotesGroups2.find(
      (group) => group.origin?.repo === SHARED_REPO,
    );
    assert.ok(mergedThreeSite2);
    assert.deepEqual(mergedThreeSite2.origin, {
      repo: SHARED_REPO,
      path: SHARED_PATH,
    });
    assert.deepEqual(mergedThreeSite2.foundOn, ["alpha", "beta", "gamma"]);
    assert.deepEqual(mergedThreeSite2.listings, [
      listings.alphaShared,
      listings.betaShared,
      listings.gammaShared,
    ]);
    assert.equal(mergedThreeSite2.listings[0].repo, undefined);
    assert.equal(mergedThreeSite2.listings[1].repo, undefined);
    assert.equal(mergedThreeSite2.listings[2].repo, SHARED_REPO);

    const distinctSameName2 = releaseNotesGroups2.find(
      (group) => group.origin?.repo === OTHER_REPO,
    );
    assert.ok(distinctSameName2);
    assert.deepEqual(distinctSameName2.origin, {
      repo: OTHER_REPO,
      path: OTHER_PATH,
    });
    assert.deepEqual(distinctSameName2.foundOn, ["alpha"]);
    assert.deepEqual(distinctSameName2.listings, [listings.sameNameOther]);

    // Round 3 (final): alpha finishes; final combined groups match single complete batch exactly.
    const next3Promise = lifecycle.next();
    await releaseRound(2);
    const snap3 = await next3Promise;
    assert.equal(snap3.round, 3);
    assert.equal(snap3.hasMore, false);
    const round3 = combineSearchResults(snap3);

    assert.deepEqual(round3, baseline);
    assert.deepEqual(round3.moreSources, []);
    assert.deepEqual(round3.skipped, []);

    const expectedCallSet = new Set([
      "alpha:release-notes:1",
      "alpha:release-notes:2",
      "alpha:release-notes:3",
      "beta:release-notes:1",
      "gamma:release-notes:1",
      "gamma:release-notes:2",
    ]);
    assert.equal(calls.length, expectedCallSet.size);
    assert.deepEqual(
      new Set(calls.map(([s, t, p]) => `${s}:${t}:${p}`)),
      expectedCallSet,
    );

    snapshotsByOrder.push({ round1, round2, round3 });
  }

  for (let index = 1; index < snapshotsByOrder.length; index += 1) {
    assert.deepEqual(
      snapshotsByOrder[index].round1,
      snapshotsByOrder[0].round1,
    );
    assert.deepEqual(
      snapshotsByOrder[index].round2,
      snapshotsByOrder[0].round2,
    );
    assert.deepEqual(
      snapshotsByOrder[index].round3,
      snapshotsByOrder[0].round3,
    );
  }
});

test("keeps earlier hits visible and converges with late repo info when one source stops responding", async () => {
  const { listings } = buildScenarioPages();
  const betaSameNameOther = makeListing(
    "beta",
    "release-notes",
    "https://beta.example/other/release-notes",
    {
      description: "Unrelated tool that shares the same name.",
      repo: OTHER_REPO,
      path: OTHER_PATH,
      contentHash: OTHER_HASH,
      scores: [{ label: "installs", value: 14 }],
    },
  );
  const timers = [];
  const startTimer = (callback) => {
    timers.push(callback);
    return () => {
      const idx = timers.indexOf(callback);
      if (idx >= 0) timers.splice(idx, 1);
    };
  };

  const pageMap = {
    alpha: [{ ok: true, results: [listings.alphaShared], more: true }, "hang"],
    beta: [
      {
        ok: true,
        results: [listings.betaShared, betaSameNameOther],
        more: false,
      },
    ],
    gamma: [
      { ok: true, results: [listings.gammaOther], more: true },
      { ok: true, results: [listings.gammaShared], more: false },
    ],
  };

  const { sources, calls, releaseRound } = makeControlledSources(pageMap, [
    ["alpha", "beta", "gamma"],
    ["gamma"],
  ]);

  const lifecyclePromise = startSearchPageLifecycle(
    sources,
    { text: "release-notes" },
    { timeLimitMs: 500, startTimer },
  );
  await releaseRound(0);
  const lifecycle = await lifecyclePromise;

  const round1 = combineSearchResults(lifecycle.snapshot());
  assert.deepEqual(round1.skipped, []);
  assert.deepEqual(round1.moreSources, ["alpha", "gamma"]);

  const round1Shared = round1.results.find(
    (group) => group.name === "release-notes" && group.origin === null,
  );
  assert.ok(round1Shared);
  assert.deepEqual(round1Shared.foundOn, ["alpha", "beta"]);

  // Advance to round 2: gamma returns late repo info, alpha hangs until timeout fires.
  const next2Promise = lifecycle.next();
  await releaseRound(1);
  assert.equal(timers.length, 1);
  timers.shift()();
  const snap2 = await next2Promise;

  assert.equal(snap2.round, 2);
  assert.equal(snap2.hasMore, false);
  const round2 = combineSearchResults(snap2);

  const expectedBatch = {
    found: [
      { source: "alpha", results: [listings.alphaShared], more: false },
      {
        source: "beta",
        results: [listings.betaShared, betaSameNameOther],
        more: false,
      },
      {
        source: "gamma",
        results: [listings.gammaOther, listings.gammaShared],
        more: false,
      },
    ],
    skipped: [
      {
        source: "alpha",
        reason: "timeout",
        message: "Source search timed out.",
      },
    ],
  };
  assert.deepEqual(round2, combineSearchResults(expectedBatch));
  assert.deepEqual(round2.moreSources, []);
  assert.deepEqual(round2.skipped, expectedBatch.skipped);

  // Earlier alpha hit remains visible and merged with beta and gamma under the late-arriving repo/path.
  const releaseNotesGroups = round2.results.filter(
    (group) => group.name === "release-notes",
  );
  assert.equal(releaseNotesGroups.length, 2);

  const merged = releaseNotesGroups.find(
    (group) => group.origin?.repo === SHARED_REPO,
  );
  assert.ok(merged);
  assert.deepEqual(merged.origin, { repo: SHARED_REPO, path: SHARED_PATH });
  assert.deepEqual(merged.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(merged.listings, [
    listings.alphaShared,
    listings.betaShared,
    listings.gammaShared,
  ]);

  const distinct = releaseNotesGroups.find(
    (group) => group.origin?.repo === OTHER_REPO,
  );
  assert.ok(distinct);
  assert.deepEqual(distinct.origin, { repo: OTHER_REPO, path: OTHER_PATH });
  assert.deepEqual(distinct.foundOn, ["beta"]);
  assert.deepEqual(distinct.listings, [betaSameNameOther]);

  // Exhausted next() does not re-query the timed-out source or lose earlier hits.
  const callCountBefore = calls.length;
  const snap3 = await lifecycle.next();
  assert.equal(calls.length, callCountBefore);
  assert.equal(snap3.round, 2);
  assert.deepEqual(combineSearchResults(snap3), round2);
});
