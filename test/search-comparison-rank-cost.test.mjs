import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import {
  MAX_RESULTS,
  compareRankCosts,
  measureSideRankCost,
  rankCostMarkdown,
} from "../experiments/search-comparison-rank-cost.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function makeJobs(samples) {
  return samples
    .filter((sample) => sample.expectedIntent !== "no-search")
    .map((sample) => ({
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      wording: sample.wording === "literal" ? "same" : "different",
    }));
}

function makeCorpus(entries) {
  return entries.map((entry) => structuredClone(entry));
}

function localIndexSearch(entries) {
  return async (query) => {
    const session = startLocalQuery(
      { all: () => makeCorpus(entries) },
      { text: query, limit: MAX_RESULTS },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function fixedSearch(answers) {
  return async (query) => {
    if (!(query in answers)) {
      throw new Error(`Unexpected query: ${query}`);
    }
    return answers[query];
  };
}

test("measureSideRankCost picks earliest acceptable rank across multiple acceptable IDs", () => {
  const lines = [
    "one: unrelated first",
    "two: second acceptable",
    "three: unrelated third",
    "four: earlier in rightIds but later in list",
  ];
  const cost = measureSideRankCost(
    { ids: ["r1", "ok-b", "r3", "ok-a"], text: lines.join("\n") },
    ["ok-a", "ok-b"],
  );

  assert.deepEqual(cost, {
    hit: true,
    firstAcceptableRank: 2,
    displayedCount: 4,
    prefixCount: 2,
    estimatedPrefixTokens: estimateItemSize(lines.slice(0, 2).join("\n")),
    estimatedFullListTokens: estimateItemSize(lines.join("\n")),
  });
});

test("measureSideRankCost handles rank five hit and rank six miss cutoff", () => {
  const lines = [
    "l1: a",
    "l2: bb",
    "l3: ccc",
    "l4: dddd",
    "l5: eeeee",
    "l6: x",
  ];
  const rankFive = measureSideRankCost(
    { ids: ["a", "b", "c", "d", "target", "f"], text: lines.join("\n") },
    ["target"],
  );
  const rankSix = measureSideRankCost(
    { ids: ["a", "b", "c", "d", "e", "target"], text: lines.join("\n") },
    ["target"],
  );

  const topFiveText = lines.slice(0, 5).join("\n");
  assert.deepEqual(rankFive, {
    hit: true,
    firstAcceptableRank: 5,
    displayedCount: 5,
    prefixCount: 5,
    estimatedPrefixTokens: estimateItemSize(topFiveText),
    estimatedFullListTokens: estimateItemSize(topFiveText),
  });
  assert.deepEqual(rankSix, {
    hit: false,
    firstAcceptableRank: null,
    displayedCount: 5,
    prefixCount: 5,
    estimatedPrefixTokens: estimateItemSize(topFiveText),
    estimatedFullListTokens: estimateItemSize(topFiveText),
  });
});

test("measureSideRankCost handles empty lists and misses with full short list cost", () => {
  const empty = measureSideRankCost({ ids: [], text: "" }, ["target"]);
  assert.deepEqual(empty, {
    hit: false,
    firstAcceptableRank: null,
    displayedCount: 0,
    prefixCount: 0,
    estimatedPrefixTokens: 0,
    estimatedFullListTokens: 0,
  });

  const missLines = ["alpha: first item", "beta: second item"];
  const miss = measureSideRankCost(
    { ids: ["x", "y"], text: missLines.join("\r\n") },
    ["target"],
  );
  assert.deepEqual(miss, {
    hit: false,
    firstAcceptableRank: null,
    displayedCount: 2,
    prefixCount: 2,
    estimatedPrefixTokens: estimateItemSize(missLines.join("\n")),
    estimatedFullListTokens: estimateItemSize(missLines.join("\n")),
  });
});

test("measureSideRankCost rejects displayed text with fewer lines than ids", () => {
  assert.throws(
    () =>
      measureSideRankCost({ ids: ["a", "b"], text: "only one line" }, ["a"]),
    /1 line\(s\) for 2 result id\(s\)/,
  );
  assert.throws(
    () => measureSideRankCost({ ids: ["a"], text: "" }, ["a"]),
    /empty/,
  );
});

test("compareRankCosts flags jobs where both sides hit and index costs more to reach the answer", async () => {
  const jobs = [
    {
      id: "both-hit|index\ncostlier",
      query: "q1",
      rightIds: ["ok-1", "ok-2"],
      wording: "same",
    },
    {
      id: "both-hit-plain-costlier",
      query: "q2",
      rightIds: ["ok"],
      wording: "different",
    },
    {
      id: "plain-miss-index-hit",
      query: "q3",
      rightIds: ["ok"],
      wording: "different",
    },
  ];

  const index = fixedSearch({
    q1: {
      ids: ["noise", "ok-2"],
      text: "noise line with extra metadata\nok-2 [skill; docs] - result",
    },
    q2: {
      ids: ["ok", "noise"],
      text: "ok: brief\nnoise: long tail ignored on hit",
    },
    q3: {
      ids: ["ok"],
      text: "ok: found only by index",
    },
  });
  const plain = fixedSearch({
    q1: {
      ids: ["ok-1", "noise"],
      text: "ok-1: short\nnoise: second line ignored on hit",
    },
    q2: {
      ids: ["noise-1", "ok"],
      text: "noise-1: longer first item\nok: found second",
    },
    q3: {
      ids: [],
      text: "",
    },
  });

  const comparison = await compareRankCosts(jobs, index, plain);
  assert.equal(comparison.reconciledWithBaseline, true);
  assert.equal(comparison.totals.jobs, 3);
  assert.equal(comparison.totals.indexHits, 3);
  assert.equal(comparison.totals.plainHits, 2);
  assert.equal(comparison.totals.indexMisses, 0);
  assert.equal(comparison.totals.plainMisses, 1);
  assert.equal(comparison.totals.bothHit, 2);
  assert.equal(comparison.totals.bothHitIndexCostlier, 1);

  assert.equal(comparison.jobs[0].bothHitIndexCostlier, true);
  assert.equal(comparison.jobs[0].index.firstAcceptableRank, 2);
  assert.equal(comparison.jobs[0].plain.firstAcceptableRank, 1);
  assert.ok(comparison.jobs[0].prefixTokenDelta > 0);

  assert.equal(comparison.jobs[1].bothHitIndexCostlier, false);
  assert.ok(comparison.jobs[1].prefixTokenDelta < 0);

  assert.equal(comparison.jobs[2].bothHitIndexCostlier, false);
  assert.equal(comparison.jobs[2].plain.hit, false);
  assert.equal(comparison.jobs[2].plain.firstAcceptableRank, null);
  assert.equal(comparison.jobs[2].plain.estimatedPrefixTokens, 0);

  const md = rankCostMarkdown(comparison);
  assert.match(md, /estimates, not tokenizer measurements/i);
  assert.match(md, /no claims about live agents/i);
  assert.ok(md.includes("both-hit\\|index costlier"));
  assert.ok(!md.includes("both-hit|index\ncostlier"));
  const costlierSection = md.split(
    "## Both hit, index cost more to reach first acceptable result",
  )[1];
  assert.ok(costlierSection);
  assert.ok(costlierSection.includes("both-hit\\|index costlier"));
  assert.ok(!costlierSection.includes("both-hit-plain-costlier"));
  assert.ok(!costlierSection.includes("plain-miss-index-hit"));
});

test("compareRankCosts reuses sample jobs, reconciles with compareSearches, and stays deterministic", async () => {
  const jobs = makeJobs(SEARCH_CHOICE_SAMPLES);
  assert.equal(jobs.length, 21);

  const indexSearch = localIndexSearch(SYNTHETIC_INDEX_ENTRIES);
  const plainSearch = plainTextSearch(makeCorpus(SYNTHETIC_INDEX_ENTRIES));

  const baseline = await compareSearches(jobs, indexSearch, plainSearch);
  const run1 = await compareRankCosts(jobs, indexSearch, plainSearch);
  const run2 = await compareRankCosts(jobs, indexSearch, plainSearch);

  assert.deepEqual(run1, run2);
  assert.equal(rankCostMarkdown(run1), rankCostMarkdown(run2));
  assert.equal(run1.reconciledWithBaseline, true);

  assert.equal(run1.totals.jobs, baseline.totals.jobs);
  assert.equal(run1.totals.indexHits, baseline.totals.indexHits);
  assert.equal(run1.totals.plainHits, baseline.totals.plainHits);
  assert.equal(
    run1.totals.estimatedIndexFullListTokens,
    baseline.totals.indexTokens,
  );
  assert.equal(
    run1.totals.estimatedPlainFullListTokens,
    baseline.totals.plainTokens,
  );

  for (let i = 0; i < jobs.length; i += 1) {
    assert.equal(run1.jobs[i].index.hit, baseline.jobs[i].index.hit);
    assert.equal(run1.jobs[i].plain.hit, baseline.jobs[i].plain.hit);
    assert.equal(
      run1.jobs[i].index.estimatedFullListTokens,
      baseline.jobs[i].index.tokens,
    );
    assert.equal(
      run1.jobs[i].plain.estimatedFullListTokens,
      baseline.jobs[i].plain.tokens,
    );
    assert.ok(
      run1.jobs[i].index.estimatedPrefixTokens <=
        run1.jobs[i].index.estimatedFullListTokens,
    );
    assert.ok(
      run1.jobs[i].plain.estimatedPrefixTokens <=
        run1.jobs[i].plain.estimatedFullListTokens,
    );
  }

  assert.equal(run1.totals.bothHit, 21);
  assert.ok(
    run1.totals.bothHitIndexCostlier > 0,
    "expected at least one sample job where both hit and index costs more to reach the answer",
  );
});

test("compareRankCosts calls each search once per job, rejects invalid jobs before calling searches, and propagates errors", async () => {
  let calls = 0;
  const spy = async () => {
    calls += 1;
    return { ids: [], text: "" };
  };

  await assert.rejects(() => compareRankCosts([], spy, spy));
  await assert.rejects(() =>
    compareRankCosts(
      [{ id: "blank", query: "   ", rightIds: ["a"], wording: "same" }],
      spy,
      spy,
    ),
  );
  assert.equal(calls, 0);

  const validJobs = [
    { id: "j1", query: "q1", rightIds: ["a"], wording: "same" },
    { id: "j2", query: "q2", rightIds: ["b"], wording: "different" },
  ];
  let indexCalls = 0;
  let plainCalls = 0;
  await compareRankCosts(
    validJobs,
    async () => {
      indexCalls += 1;
      return { ids: ["a", "b"], text: "a: one\nb: two" };
    },
    async () => {
      plainCalls += 1;
      return { ids: ["a", "b"], text: "a: one\nb: two" };
    },
  );
  assert.equal(indexCalls, 2);
  assert.equal(plainCalls, 2);

  const failing = async () => {
    throw new Error("search backend down");
  };
  const ok = fixedSearch({ q1: { ids: ["a"], text: "a: ok" } });
  await assert.rejects(
    () => compareRankCosts([validJobs[0]], failing, ok),
    /search backend down/,
  );
  await assert.rejects(
    () => compareRankCosts([validJobs[0]], ok, failing),
    /search backend down/,
  );
});
