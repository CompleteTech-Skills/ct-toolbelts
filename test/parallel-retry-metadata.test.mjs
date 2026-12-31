import test from "node:test";
import assert from "node:assert/strict";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeTimer() {
  const scheduled = [];
  const startTimer = (callback, ms) => {
    const entry = { callback, ms, cleared: false };
    scheduled.push(entry);
    return () => {
      entry.cleared = true;
    };
  };
  return { scheduled, startTimer };
}

function makeListing(source, name, path) {
  return {
    source,
    name,
    listingUrl: `https://example.test/${source}/${name}`,
    repo: "github.com/example-org/sample-skills",
    path,
    scores: [{ label: "relevance", value: 1 }],
  };
}

test("carries distinct retry times through searchAllSources and combineSearchResults across settlement orders", async () => {
  const retryAlpha = 1_767_120_010_000;
  const retryBeta = 1_767_120_045_000;
  const retryBetaSecond = 1_767_120_090_000;

  const settlementOrders = [
    ["paged-ok", "empty-ok", "offline-source", "alpha-limited", "beta-limited"],
    ["beta-limited", "alpha-limited", "offline-source", "empty-ok", "paged-ok"],
    ["alpha-limited", "empty-ok", "beta-limited", "paged-ok", "offline-source"],
  ];

  for (const order of settlementOrders) {
    const timer = makeFakeTimer();
    const pagedListing = makeListing("paged-ok", "paged-skill", "skills/paged");
    const alphaRecoveredListing = makeListing(
      "alpha-limited",
      "alpha-skill",
      "skills/alpha",
    );

    const firstDeferreds = new Map([
      ["paged-ok", deferred()],
      ["empty-ok", deferred()],
      ["offline-source", deferred()],
      ["alpha-limited", deferred()],
      ["beta-limited", deferred()],
    ]);

    const secondDeferreds = new Map([
      ["paged-ok", deferred()],
      ["empty-ok", deferred()],
      ["offline-source", deferred()],
      ["alpha-limited", deferred()],
      ["beta-limited", deferred()],
    ]);

    let queryCount = 0;
    const sources = [
      "paged-ok",
      "empty-ok",
      "offline-source",
      "alpha-limited",
      "beta-limited",
    ].map((name) => ({
      source: name,
      search(input) {
        const map = input.page === 1 ? firstDeferreds : secondDeferreds;
        return map.get(name).promise;
      },
    }));

    // First query: two limited sources with distinct retryAt, one offline without deadline,
    // one empty success page, and one paged success with more: true.
    const firstPromise = searchAllSources(
      sources,
      { text: "check site", page: 1 },
      { timeLimitMs: 5000, startTimer: timer.startTimer },
    );
    queryCount += 1;

    const firstAnswers = {
      "paged-ok": { ok: true, results: [pagedListing], more: true },
      "empty-ok": { ok: true, results: [], more: false },
      "offline-source": {
        ok: false,
        kind: "offline",
        message: "provider offline text",
      },
      "alpha-limited": {
        ok: false,
        kind: "limit-reached",
        message: "alpha rate limit text",
        retryAt: retryAlpha,
      },
      "beta-limited": {
        ok: false,
        kind: "limit-reached",
        message: "beta rate limit text",
        retryAt: retryBeta,
      },
    };

    for (const name of order) {
      firstDeferreds.get(name).resolve(firstAnswers[name]);
    }

    const firstSearch = await firstPromise;
    assert.equal(timer.scheduled.length, queryCount);
    assert.equal(timer.scheduled[0].ms, 5000);
    assert.equal(timer.scheduled[0].cleared, true);

    assert.deepEqual(firstSearch.found, [
      { source: "paged-ok", results: [pagedListing], more: true },
      { source: "empty-ok", results: [], more: false },
    ]);
    assert.deepEqual(firstSearch.skipped, [
      {
        source: "offline-source",
        reason: "offline",
        message: "Source is offline.",
      },
      {
        source: "alpha-limited",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: retryAlpha,
      },
      {
        source: "beta-limited",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: retryBeta,
      },
    ]);

    const firstCombined = combineSearchResults(firstSearch);
    assert.deepEqual(firstCombined.moreSources, ["paged-ok"]);
    assert.equal(firstCombined.results.length, 1);
    assert.deepEqual(firstCombined.results[0].foundOn, ["paged-ok"]);
    assert.deepEqual(firstCombined.results[0].listings, [pagedListing]);
    assert.deepEqual(firstCombined.skipped, [
      {
        source: "alpha-limited",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: retryAlpha,
      },
      {
        source: "beta-limited",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: retryBeta,
      },
      {
        source: "offline-source",
        reason: "offline",
        message: "Source is offline.",
      },
    ]);
    assert.equal(
      Object.hasOwn(
        firstCombined.skipped.find((s) => s.source === "offline-source"),
        "retryAt",
      ),
      false,
    );
    assert.equal(
      firstCombined.skipped.some((s) => s.source === "empty-ok"),
      false,
    );

    // Second query: only alpha-limited recovers (with results and more: true).
    const secondPromise = searchAllSources(
      sources,
      { text: "check site", page: 2 },
      { timeLimitMs: 5000, startTimer: timer.startTimer },
    );
    queryCount += 1;

    const secondAnswers = {
      "paged-ok": { ok: true, results: [pagedListing], more: true },
      "empty-ok": { ok: true, results: [], more: false },
      "offline-source": {
        ok: false,
        kind: "offline",
        message: "still offline",
      },
      "alpha-limited": {
        ok: true,
        results: [alphaRecoveredListing],
        more: true,
      },
      "beta-limited": {
        ok: false,
        kind: "limit-reached",
        message: "still limited",
        retryAt: retryBetaSecond,
      },
    };

    for (const name of [...order].reverse()) {
      secondDeferreds.get(name).resolve(secondAnswers[name]);
    }

    const secondSearch = await secondPromise;
    assert.equal(timer.scheduled.length, queryCount);
    assert.equal(timer.scheduled[1].ms, 5000);
    assert.equal(timer.scheduled[1].cleared, true);

    assert.deepEqual(secondSearch.found, [
      { source: "paged-ok", results: [pagedListing], more: true },
      { source: "empty-ok", results: [], more: false },
      {
        source: "alpha-limited",
        results: [alphaRecoveredListing],
        more: true,
      },
    ]);

    const secondCombined = combineSearchResults(secondSearch);
    assert.deepEqual(secondCombined.moreSources, ["alpha-limited", "paged-ok"]);
    assert.deepEqual(
      secondCombined.results.flatMap((entry) => entry.foundOn),
      ["alpha-limited", "paged-ok"],
    );
    assert.deepEqual(secondCombined.skipped, [
      {
        source: "beta-limited",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: retryBetaSecond,
      },
      {
        source: "offline-source",
        reason: "offline",
        message: "Source is offline.",
      },
    ]);
    assert.equal(
      Object.hasOwn(
        secondCombined.skipped.find((s) => s.source === "offline-source"),
        "retryAt",
      ),
      false,
    );
    assert.equal(
      secondCombined.skipped.some((s) => s.source === "alpha-limited"),
      false,
    );
    assert.equal(
      secondCombined.skipped.some((s) => s.source === "empty-ok"),
      false,
    );
  }
});

test("keeps a recovered empty page distinct from failures and continuation names", async () => {
  const retryBeta = 1_767_120_120_000;
  const timer = makeFakeTimer();
  const alphaDeferred = deferred();
  const betaDeferred = deferred();
  const offlineDeferred = deferred();

  const resultPromise = searchAllSources(
    [
      { source: "alpha-limited", search: () => alphaDeferred.promise },
      { source: "beta-limited", search: () => betaDeferred.promise },
      { source: "offline-source", search: () => offlineDeferred.promise },
    ],
    { text: "empty recovery", page: 2 },
    { timeLimitMs: 3000, startTimer: timer.startTimer },
  );

  alphaDeferred.resolve({ ok: true, results: [], more: false });
  betaDeferred.resolve({
    ok: false,
    kind: "limit-reached",
    message: "limit hit",
    retryAt: retryBeta,
  });
  offlineDeferred.resolve({
    ok: false,
    kind: "offline",
    message: "offline",
  });

  const search = await resultPromise;
  assert.equal(timer.scheduled[0].cleared, true);
  assert.deepEqual(search.found, [
    { source: "alpha-limited", results: [], more: false },
  ]);

  const combined = combineSearchResults(search);
  assert.deepEqual(combined.results, []);
  assert.deepEqual(combined.moreSources, []);
  assert.deepEqual(combined.skipped, [
    {
      source: "beta-limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: retryBeta,
    },
    {
      source: "offline-source",
      reason: "offline",
      message: "Source is offline.",
    },
  ]);
  assert.equal(
    combined.skipped.some((s) => s.source === "alpha-limited"),
    false,
  );
});

test("preserves distinct retry times alongside an injected timeout without mutating search results", async () => {
  const retryAlpha = 1_767_120_005_000;
  const timer = makeFakeTimer();
  const alphaDeferred = deferred();
  const stalledDeferred = deferred();
  let stalledSignal;

  const resultPromise = searchAllSources(
    [
      { source: "alpha-limited", search: () => alphaDeferred.promise },
      {
        source: "stalled-source",
        search(_input, signal) {
          stalledSignal = signal;
          return stalledDeferred.promise;
        },
      },
    ],
    { text: "timeout check", page: 1 },
    { timeLimitMs: 100, startTimer: timer.startTimer },
  );

  alphaDeferred.resolve({
    ok: false,
    kind: "limit-reached",
    message: "rate limited",
    retryAt: retryAlpha,
  });
  await Promise.resolve();
  assert.equal(timer.scheduled.length, 1);
  assert.equal(timer.scheduled[0].cleared, false);

  timer.scheduled[0].callback();
  assert.equal(stalledSignal.aborted, true);
  assert.equal(timer.scheduled[0].cleared, true);

  const search = await resultPromise;
  const combined = combineSearchResults(search);

  assert.deepEqual(combined.moreSources, []);
  assert.deepEqual(combined.skipped, [
    {
      source: "alpha-limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: retryAlpha,
    },
    {
      source: "stalled-source",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.equal(
    Object.hasOwn(
      combined.skipped.find((s) => s.source === "stalled-source"),
      "retryAt",
    ),
    false,
  );

  combined.skipped[0].retryAt = 0;
  assert.equal(search.skipped[0].retryAt, retryAlpha);
});
