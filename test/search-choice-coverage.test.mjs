import assert from "node:assert/strict";
import test from "node:test";
import {
  compareChoiceCoverage,
  runChoiceCoverage,
  selectChoiceJobs,
} from "../experiments/search-choice-coverage.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const sampleJob = (overrides = {}) => ({
  id: "multi",
  query: "several jobs",
  acceptableResultIds: ["belt:good", "skill:one", "skill:two"],
  fittingBeltIds: ["belt:good"],
  singleAlternativeIds: ["skill:one", "skill:two"],
  group: "belt-and-alternatives",
  ...overrides,
});

const answer = (ids) => ({ ids, text: ids.join("\n") });

test("selects the shared jobs and excludes no-search samples", () => {
  const { jobs, excludedNoSearch } = selectChoiceJobs(SEARCH_CHOICE_SAMPLES);
  assert.equal(SEARCH_CHOICE_SAMPLES.length, 27);
  assert.equal(jobs.length, 21);
  assert.equal(excludedNoSearch.length, 6);
  assert.ok(jobs.some((job) => job.group === "belt-and-alternatives"));
  assert.equal(jobs.filter((job) => job.group === "partial-only").length, 1);
  assert.ok(jobs.every((job) => !excludedNoSearch.includes(job.id)));
});

test("compares local index and plain text on the shared synthetic corpus", async () => {
  const report = await runChoiceCoverage(
    SEARCH_CHOICE_SAMPLES,
    SYNTHETIC_INDEX_ENTRIES,
  );
  assert.equal(report.totals.jobs, 21);
  assert.equal(report.totals.multiNeedJobs, 7);
  assert.equal(report.totals.partialOnlyJobs, 1);
  assert.equal(
    Object.values(report.totals.outcomes).reduce(
      (sum, count) => sum + count,
      0,
    ),
    7,
  );
  assert.equal(report.totals.indexHits, 21);
  assert.equal(report.totals.plainHits, 21);
  assert.equal(report.totals.indexTokens, 2617);
  assert.equal(report.totals.plainTokens, 1778);
  assert.ok(
    report.jobs.every(
      (job) =>
        job.index.state !== null || job.group !== "belt-and-alternatives",
    ),
  );
});

test("reports belt-only, alternatives-only, neither, and lost alternatives deterministically", async () => {
  const jobs = [
    sampleJob({ id: "belt-only", query: "belt-only" }),
    sampleJob({ id: "alts-only", query: "alts-only" }),
    sampleJob({ id: "neither", query: "neither" }),
  ];
  const results = new Map([
    ["belt-only", ["belt:good", "unknown"]],
    ["alts-only", ["skill:two", "unknown"]],
    ["neither", ["unknown"]],
  ]);
  const search = async (query) => answer(results.get(query));
  const report = await compareChoiceCoverage(jobs, search, search);
  assert.deepEqual(
    report.jobs.map((job) => job.index.state),
    ["belt-only", "alternatives-only", "neither"],
  );
  assert.deepEqual(report.jobs[0].index.lostAlternatives, [
    "skill:one",
    "skill:two",
  ]);
  assert.deepEqual(report.jobs[1].index.lostAlternatives, ["skill:one"]);
  assert.deepEqual(report.totals.outcomes, {
    both: 0,
    "belt-only": 1,
    "alternatives-only": 1,
    neither: 1,
  });
  assert.equal(report.jobs[2].index.hit, false);
});

test("a fitting belt outside fifth position is hidden even when a useful alternative makes the job a hit", async () => {
  const job = sampleJob();
  const results = ["skill:one", "u:1", "u:2", "u:3", "u:4", "belt:good"];
  const report = await compareChoiceCoverage(
    [job],
    async () => answer(results),
    async () => answer([]),
  );
  assert.equal(report.jobs[0].index.hit, true);
  assert.equal(report.jobs[0].index.state, "alternatives-only");
  assert.deepEqual(report.jobs[0].index.lostAlternatives, ["skill:two"]);
  assert.deepEqual(report.jobs[0].plainOnlyLostAlternatives, ["skill:one"]);
});

test("deduplicates result IDs, ignores unknown IDs for hits, and rejects duplicate job IDs", async () => {
  const job = sampleJob({ singleAlternativeIds: ["skill:one"] });
  const report = await compareChoiceCoverage(
    [job],
    async () => answer(["unknown", "skill:one", "skill:one"]),
    async () => answer(["unknown"]),
  );
  assert.equal(report.jobs[0].index.hit, true);
  assert.equal(report.jobs[0].index.state, "alternatives-only");
  assert.equal(report.jobs[0].plain.hit, false);
  await assert.rejects(
    compareChoiceCoverage(
      [job, job],
      async () => answer([]),
      async () => answer([]),
    ),
    /repeated job id: multi/,
  );
  assert.throws(
    () =>
      selectChoiceJobs([SEARCH_CHOICE_SAMPLES[0], SEARCH_CHOICE_SAMPLES[0]]),
    /repeated job id/,
  );
});
