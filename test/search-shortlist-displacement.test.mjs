import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeShortlistDisplacements,
  buildSearchShortlistDisplacementReport,
  shortlistDisplacementMarkdown,
} from "../experiments/search-shortlist-displacement.ts";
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

test("distinguishes absent acceptable answers from answers just below the top-five cutoff", async () => {
  const jobs = [
    {
      id: "multi-answer-loss",
      query: "q-multi",
      rightIds: ["ans-a", "ans-b"],
      wording: "different",
    },
  ];
  const index = fixedSearch({
    "q-multi": {
      ids: ["shared", "d1", "d2", "d3", "d4"],
      text: "shared line\ndistractor 1\ndistractor 2\ndistractor 3\ndistractor 4",
    },
  });
  const plain = fixedSearch({
    "q-multi": {
      ids: ["shared", "ans-a", "p1", "p2", "p3"],
      text: "shared\nans a\np1",
    },
  });

  const report = await analyzeShortlistDisplacements(jobs, index, plain, {
    indexAll: async () => ["shared", "d1", "d2", "d3", "d4", "ans-a", "other"],
  });

  assert.equal(report.lossTotals.lossJobs, 1);
  assert.equal(report.lossTotals.belowCutoffAnswers, 1);
  assert.equal(report.lossTotals.absentAnswers, 1);

  const loss = report.lossJobs[0];
  assert.equal(loss.id, "multi-answer-loss");
  assert.equal(loss.indexShortList, false);
  assert.deepEqual(loss.missingAcceptable, [
    {
      id: "ans-a",
      plainRank: 2,
      indexRank: 6,
      status: "below-cutoff",
      positionsBelowCutoff: 1,
    },
    {
      id: "ans-b",
      plainRank: null,
      indexRank: null,
      status: "absent",
      positionsBelowCutoff: null,
    },
  ]);
  assert.deepEqual(loss.newlyEnteredNonAnswers, [
    { id: "d1", indexRank: 2 },
    { id: "d2", indexRank: 3 },
    { id: "d3", indexRank: 4 },
    { id: "d4", indexRank: 5 },
  ]);

  const md = shortlistDisplacementMarkdown(report);
  assert.match(md, /below-cutoff \(\+1\)/);
  assert.match(md, /status=absent/);
  assert.match(md, /`d1` \(index rank 2\)/);
});

test("uses full returned ids when indexAll option is omitted", async () => {
  const jobs = [
    {
      id: "inline-full-list",
      query: "q-inline",
      rightIds: ["target"],
      wording: "same",
    },
  ];
  const index = fixedSearch({
    "q-inline": {
      ids: ["n1", "n2", "n3", "n4", "n5", "target"],
      text: "n1\nn2\nn3\nn4\nn5\ntarget",
    },
  });
  const plain = fixedSearch({
    "q-inline": {
      ids: ["target", "n1"],
      text: "target\nn1",
    },
  });

  const report = await analyzeShortlistDisplacements(jobs, index, plain);
  assert.equal(report.lossJobs.length, 1);
  assert.deepEqual(report.lossJobs[0].missingAcceptable, [
    {
      id: "target",
      plainRank: 1,
      indexRank: 6,
      status: "below-cutoff",
      positionsBelowCutoff: 1,
    },
  ]);
  assert.deepEqual(report.lossJobs[0].newlyEnteredNonAnswers, [
    { id: "n2", indexRank: 2 },
    { id: "n3", indexRank: 3 },
    { id: "n4", indexRank: 4 },
    { id: "n5", indexRank: 5 },
  ]);
});

test("reports recurring distractors across jobs alongside estimated token costs", async () => {
  const jobs = [
    {
      id: "job-1",
      query: "q1",
      rightIds: ["right-1"],
      wording: "same",
    },
    {
      id: "job-2",
      query: "q2",
      rightIds: ["right-2"],
      wording: "different",
    },
    {
      id: "job-3-no-loss",
      query: "q3",
      rightIds: ["right-3"],
      wording: "same",
    },
  ];
  const index = fixedSearch({
    q1: {
      ids: ["noise-repeat", "noise-a", "x1", "x2", "x3"],
      text: "aaaa\nbbbb\ncccc\ndddd\neeee",
    },
    q2: {
      ids: ["noise-b", "noise-repeat", "y1", "y2", "y3"],
      text: "1111\n2222\n3333\n4444\n5555",
    },
    q3: {
      ids: ["right-3", "noise-repeat"],
      text: "very long text that costs more tokens than plain",
    },
  });
  const plain = fixedSearch({
    q1: { ids: ["right-1", "x1"], text: "r1\nx1" },
    q2: { ids: ["right-2", "y1"], text: "r2\ny1" },
    q3: { ids: ["right-3"], text: "r3" },
  });

  const report = await analyzeShortlistDisplacements(jobs, index, plain);
  assert.equal(report.lossTotals.lossJobs, 2);
  assert.equal(report.comparison.totals.jobs, 3);
  assert.equal(report.comparison.totals.indexHits, 1);
  assert.equal(report.comparison.totals.plainHits, 3);

  assert.equal(report.recurringDisplacements.length, 1);
  const recurring = report.recurringDisplacements[0];
  assert.equal(recurring.id, "noise-repeat");
  assert.equal(recurring.jobCount, 2);
  assert.deepEqual(recurring.jobIds, ["job-1", "job-2"]);
  assert.deepEqual(recurring.ranks, [1, 2]);
  assert.equal(
    recurring.totalIndexTokens,
    report.lossJobs[0].indexTokens + report.lossJobs[1].indexTokens,
  );
  assert.equal(
    recurring.totalPlainTokens,
    report.lossJobs[0].plainTokens + report.lossJobs[1].plainTokens,
  );

  // Deduplication: unique non-answer ids are sorted by jobCount desc then id asc.
  assert.equal(report.displacements[0].id, "noise-repeat");
  const md = shortlistDisplacementMarkdown(report);
  assert.match(md, /\| noise-repeat \| 2 \| job-1, job-2 \| 1, 2 \|/);
});

test("handles short result lists without inventing phantom displacing entries", async () => {
  const jobs = [
    {
      id: "short-two",
      query: "q-short",
      rightIds: ["wanted"],
      wording: "different",
    },
    {
      id: "short-empty",
      query: "q-empty",
      rightIds: ["wanted-2"],
      wording: "same",
    },
  ];
  const index = fixedSearch({
    "q-short": {
      ids: ["keep", "new-only"],
      text: "keep\nnew only",
    },
    "q-empty": {
      ids: [],
      text: "",
    },
  });
  const plain = fixedSearch({
    "q-short": {
      ids: ["wanted", "keep"],
      text: "wanted\nkeep",
    },
    "q-empty": {
      ids: ["wanted-2"],
      text: "wanted 2",
    },
  });

  const report = await analyzeShortlistDisplacements(jobs, index, plain);
  assert.equal(report.lossTotals.lossJobs, 2);

  assert.equal(report.lossJobs[0].indexShortList, true);
  assert.deepEqual(report.lossJobs[0].newlyEnteredNonAnswers, [
    { id: "new-only", indexRank: 2 },
  ]);

  assert.equal(report.lossJobs[1].indexShortList, true);
  assert.deepEqual(report.lossJobs[1].newlyEnteredNonAnswers, []);
  assert.equal(report.lossJobs[1].missingAcceptable[0].status, "absent");

  const md = shortlistDisplacementMarkdown(report);
  assert.match(md, /short list \(2\/5\)/);
  assert.match(md, /short list \(0\/5\)/);
  assert.match(md, /Newly entered non-answer IDs: none/);
});

test("checked-in synthetic fixture corpus produces zero top-five hit losses and reconciles with compareSearches", async () => {
  const report = await buildSearchShortlistDisplacementReport();

  const jobs = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: [...sample.acceptableResultIds],
    wording: sample.wording === "literal" ? "same" : "different",
  }));
  const corpus = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const plain = plainTextSearch(corpus);
  const index = async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(corpus) },
      { text: query, limit: 5 },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  const baseline = await compareSearches(jobs, index, plain);

  assert.deepEqual(report.comparison.totals, baseline.totals);
  assert.equal(report.comparison.totals.jobs, 21);
  assert.equal(report.comparison.totals.indexHits, 21);
  assert.equal(report.comparison.totals.plainHits, 21);
  assert.equal(report.comparison.totals.indexTokens, 2617);
  assert.equal(report.comparison.totals.plainTokens, 1778);
  assert.equal(report.lossTotals.lossJobs, 0);
  assert.equal(report.lossJobs.length, 0);
  assert.equal(report.recurringDisplacements.length, 0);
  assert.equal(report.noSearchJobs.length, 6);

  const md = shortlistDisplacementMarkdown(report);
  assert.match(md, /synthetic evidence only/i);
  assert.match(md, /not a tokenizer measurement/i);
  assert.match(md, /None \(0 top-five hit losses on this corpus\)\./);
  assert.match(md, /## Excluded no-search jobs/);
});
