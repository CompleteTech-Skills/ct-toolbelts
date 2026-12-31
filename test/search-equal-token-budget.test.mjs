import assert from "node:assert/strict";
import test from "node:test";
import {
  compareEqualTokenBudgets,
  equalBudgetMarkdown,
} from "../experiments/search-equal-token-budget.ts";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function fixedSearch(answers) {
  return async (query) => answers[query];
}

function jobsFrom(samples) {
  return samples
    .filter((sample) => sample.expectedIntent !== "no-search")
    .map((sample) => ({
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      wording: sample.wording === "literal" ? "same" : "different",
    }));
}

function indexSearch(entries) {
  return async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(entries) },
      { text: query, limit: 5 },
    );
    return {
      ids: session.result.hits.map((item) => item.id),
      text: session.result.hits.map((item) => item.line).join("\n"),
    };
  };
}

test("equal budgets retain only complete leading lines and handle exact, oversized, Unicode, and multiple valid IDs", async () => {
  const jobs = [
    {
      id: "exact",
      query: "q1",
      rightIds: ["second", "first"],
      wording: "same",
    },
    { id: "oversized", query: "q2", rightIds: ["first"], wording: "different" },
    { id: "unicode", query: "q3", rightIds: ["unicode"], wording: "same" },
  ];
  const index = fixedSearch({
    q1: { ids: ["first", "second", "third"], text: "aaaa\nbbbb\ncccc" },
    q2: { ids: ["first", "second"], text: "abcdefgh\nz" },
    q3: { ids: ["unicode"], text: "😀😀😀😀" },
  });
  const plain = fixedSearch({
    q1: { ids: ["first", "second", "third"], text: "aaaa\nbbbb\ncccc" },
    q2: { ids: ["first", "second"], text: "abcdefgh\nz" },
    q3: { ids: ["unicode"], text: "😀😀😀😀" },
  });

  const result = await compareEqualTokenBudgets(jobs, index, plain, [3, 2, 1]);
  assert.deepEqual(result.runs[0].jobs[0].index, {
    hit: true,
    resultCount: 2,
    estimatedTokens: 3,
    unusedBudget: 0,
  });
  assert.deepEqual(result.runs[1].jobs[0].index, {
    hit: true,
    resultCount: 1,
    estimatedTokens: 1,
    unusedBudget: 1,
  });
  assert.equal(result.runs[2].jobs[1].index.resultCount, 0);
  assert.equal(result.runs[2].jobs[1].index.unusedBudget, 1);
  assert.equal(result.runs[0].jobs[2].index.hit, true);
});

test("unrestricted equal budget reproduces baseline hits and separates no-search samples", async () => {
  const jobs = jobsFrom(SEARCH_CHOICE_SAMPLES);
  const noSearch = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent === "no-search",
  ).map((sample) => sample.id);
  const plain = plainTextSearch(structuredClone(SYNTHETIC_INDEX_ENTRIES));
  const index = indexSearch(SYNTHETIC_INDEX_ENTRIES);
  const baseline = await compareSearches(jobs, index, plain);
  const comparison = await compareEqualTokenBudgets(
    jobs,
    index,
    plain,
    [10000],
    noSearch,
  );
  const run = comparison.runs[0];

  assert.equal(run.totals.indexHits, baseline.totals.indexHits);
  assert.equal(run.totals.plainHits, baseline.totals.plainHits);
  assert.deepEqual(
    run.jobs.map((job) => job.index.hit),
    baseline.jobs.map((job) => job.index.hit),
  );
  assert.deepEqual(
    run.jobs.map((job) => job.plain.hit),
    baseline.jobs.map((job) => job.plain.hit),
  );
  assert.equal(run.totals.indexLostBaselineHits, 0);
  assert.equal(run.totals.plainLostBaselineHits, 0);
  assert.equal(comparison.noSearchJobs.length, 6);
  assert.match(equalBudgetMarkdown(comparison), /not a tokenizer measurement/i);
  assert.match(equalBudgetMarkdown(comparison), /## No-search jobs/);
});

test("records budget losses and gains relative to the other method", async () => {
  const jobs = [
    { id: "tradeoff", query: "q", rightIds: ["good"], wording: "same" },
  ];
  const index = fixedSearch({
    q: { ids: ["noise", "good"], text: "long first line\ngood" },
  });
  const plain = fixedSearch({ q: { ids: ["good"], text: "good" } });
  const run = (await compareEqualTokenBudgets(jobs, index, plain, [1])).runs[0];
  assert.equal(run.jobs[0].indexLostBaselineHit, true);
  assert.equal(run.jobs[0].plainLostBaselineHit, false);
  assert.equal(run.jobs[0].plainGain, true);
  assert.equal(run.jobs[0].indexGain, false);
});
