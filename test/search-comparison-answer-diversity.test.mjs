import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSearchAnswerDiversityReport,
  compareSearchAnswerDiversity,
  searchAnswerDiversityMarkdown,
} from "../packages/core/src/search-comparison-answer-diversity.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function answer(ids) {
  return { ids, text: ids.map((id) => `${id}: result`).join("\n") };
}

test("counts distinct acceptable alternatives in the first five results", async () => {
  const jobs = [
    {
      id: "choices",
      query: "choices",
      rightIds: ["a", "b", "a", "c", "d"],
      wording: "same",
    },
  ];
  const report = await compareSearchAnswerDiversity(
    jobs,
    async () => answer(["noise", "a", "a", "noise-2", "noise-3", "b", "c"]),
    async () => answer(["c", "noise", "noise", "b", "a"]),
  );

  assert.deepEqual(report.jobs[0].index, {
    hit: true,
    tokens: estimateItemSize(
      answer(["noise", "a", "a", "noise-2", "noise-3", "b", "c"]).text,
    ),
    matchedAlternatives: ["a"],
    missedAlternatives: ["b", "c", "d"],
    earliestCorrectRank: 2,
  });
  assert.deepEqual(report.jobs[0].plain, {
    hit: true,
    tokens: estimateItemSize(answer(["c", "noise", "noise", "b", "a"]).text),
    matchedAlternatives: ["c", "b", "a"],
    missedAlternatives: ["d"],
    earliestCorrectRank: 1,
  });
  assert.equal(report.jobs[0].bothHitOnlyOneHasExtraChoice, true);
});

test("ties, short lists, rank six, duplicate references, and deterministic fixtures", async () => {
  const report = await buildSearchAnswerDiversityReport();
  const repeated = await buildSearchAnswerDiversityReport();
  assert.deepEqual(report, repeated);
  assert.equal(
    searchAnswerDiversityMarkdown(report),
    searchAnswerDiversityMarkdown(repeated),
  );
  assert.equal(report.jobs.filter((job) => job.synthetic).length, 4);
  const sampleJobs = report.jobs.filter((job) => !job.synthetic);
  const syntheticJobs = report.jobs.filter((job) => job.synthetic);
  const expectedTotals = (jobs) => ({
    jobs: jobs.length,
    indexHits: jobs.filter((job) => job.index.hit).length,
    plainHits: jobs.filter((job) => job.plain.hit).length,
    indexTokens: jobs.reduce((sum, job) => sum + job.index.tokens, 0),
    plainTokens: jobs.reduce((sum, job) => sum + job.plain.tokens, 0),
  });
  assert.deepEqual(report.totals, expectedTotals(sampleJobs));
  assert.deepEqual(report.syntheticTotals, expectedTotals(syntheticJobs));
  assert.equal(report.totals.jobs, 21);
  assert.equal(report.totals.indexHits, 21);
  assert.equal(report.totals.plainHits, 21);
  assert.equal(report.bothHitOnlyOneHasExtraChoice, 0);
  assert.equal(
    report.syntheticBothHitOnlyOneHasExtraChoice,
    syntheticJobs.filter((job) => job.bothHitOnlyOneHasExtraChoice).length,
  );

  const byId = new Map(report.jobs.map((job) => [job.id, job]));
  assert.equal(
    byId.get("synthetic-duplicate-references").index.matchedAlternatives.length,
    2,
  );
  assert.equal(
    byId.get("synthetic-tied-results").plain.matchedAlternatives.length,
    2,
  );
  assert.equal(byId.get("synthetic-short-list").index.earliestCorrectRank, 2);
  assert.equal(byId.get("synthetic-rank-six").index.hit, false);
  assert.equal(
    byId
      .get("synthetic-rank-six")
      .index.missedAlternatives.includes("synthetic:right"),
    true,
  );
  assert.match(
    searchAnswerDiversityMarkdown(report),
    /Both-hit jobs with only one extra choice/,
  );
  assert.match(searchAnswerDiversityMarkdown(report), /synthetic/);
  assert.match(
    searchAnswerDiversityMarkdown(report),
    /\| Sample jobs \| 21 \| 21 \| 21 \|/,
  );
  assert.match(
    searchAnswerDiversityMarkdown(report),
    /\| Synthetic controls \| 4 \|/,
  );
  assert.match(
    searchAnswerDiversityMarkdown(report),
    /Sample jobs: 0\.\nSynthetic controls: 1\./,
  );
});

test("preserves baseline hit and token metrics and validates inputs before searching", async () => {
  let calls = 0;
  const jobs = [
    { id: "both", query: "q", rightIds: ["a", "b"], wording: "same" },
  ];
  const report = await compareSearchAnswerDiversity(
    jobs,
    async () => {
      calls += 1;
      return answer(["a", "b"]);
    },
    async () => {
      calls += 1;
      return answer(["a"]);
    },
  );
  assert.equal(calls, 2);
  assert.deepEqual(report.totals, {
    jobs: 1,
    indexHits: 1,
    plainHits: 1,
    indexTokens: report.jobs[0].index.tokens,
    plainTokens: report.jobs[0].plain.tokens,
  });
  calls = 0;
  await assert.rejects(() =>
    compareSearchAnswerDiversity(
      [],
      async () => {
        calls += 1;
        return answer([]);
      },
      async () => answer([]),
    ),
  );
  assert.equal(calls, 0);
});
