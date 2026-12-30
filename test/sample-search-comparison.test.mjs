import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  compareSearches,
  comparisonMarkdown,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const REPORT_PATH = path.resolve(
  import.meta.dirname,
  "..",
  "docs",
  "research",
  "sample-search-comparison.md",
);

const MAX_RESULTS = 5;

function selectComparisonJobs(samples) {
  const excludedNoSearch = [];
  const jobs = [];

  for (const sample of samples) {
    if (sample.expectedIntent === "no-search") {
      excludedNoSearch.push(sample.id);
      continue;
    }

    jobs.push({
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      wording: sample.wording === "literal" ? "same" : "different",
    });
  }

  return { jobs, excludedNoSearch };
}

function makeCorpus(entries) {
  return entries.map((entry) => structuredClone(entry));
}

test("selects only known-answer jobs with literal and paraphrased wording", () => {
  const { jobs, excludedNoSearch } = selectComparisonJobs(
    SEARCH_CHOICE_SAMPLES,
  );

  assert.equal(SEARCH_CHOICE_SAMPLES.length, 27);
  assert.equal(excludedNoSearch.length, 6);
  assert.equal(jobs.length, 21);

  const sameCount = jobs.filter((job) => job.wording === "same").length;
  const differentCount = jobs.filter(
    (job) => job.wording === "different",
  ).length;
  assert.equal(sameCount, 14);
  assert.equal(differentCount, 7);

  for (const job of jobs) {
    assert.ok(job.query.trim().length > 0, `Blank query for ${job.id}`);
    assert.ok(job.rightIds.length > 0, `Empty rightIds for ${job.id}`);
    assert.ok(!excludedNoSearch.includes(job.id));
  }
});

test("compares startLocalQuery and plainTextSearch on the same jobs and corpus and reproduces the report", async () => {
  const { jobs, excludedNoSearch } = selectComparisonJobs(
    SEARCH_CHOICE_SAMPLES,
  );
  const indexCorpus = makeCorpus(SYNTHETIC_INDEX_ENTRIES);
  const plainCorpus = makeCorpus(SYNTHETIC_INDEX_ENTRIES);

  assert.deepEqual(indexCorpus, plainCorpus);

  const indexSeenCorpora = [];
  const indexSeenQueries = [];
  const plainSeenQueries = [];

  const indexStore = {
    all() {
      const snapshot = makeCorpus(indexCorpus);
      indexSeenCorpora.push(snapshot);
      return snapshot;
    },
  };

  const basePlainSearch = plainTextSearch(plainCorpus);

  const indexSearch = async (query) => {
    indexSeenQueries.push(query);
    const session = startLocalQuery(indexStore, {
      text: query,
      limit: MAX_RESULTS,
    });
    assert.ok(session.result.hits.length <= MAX_RESULTS);
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };

  const plainSearch = async (query) => {
    plainSeenQueries.push(query);
    const answer = await basePlainSearch(query);
    assert.ok(answer.ids.length <= MAX_RESULTS);
    return answer;
  };

  const comparison = await compareSearches(jobs, indexSearch, plainSearch);
  const expectedQueries = jobs.map((job) => job.query);

  assert.deepEqual(indexSeenQueries, expectedQueries);
  assert.deepEqual(plainSeenQueries, expectedQueries);
  assert.equal(indexSeenCorpora.length, jobs.length);
  for (const seen of indexSeenCorpora) {
    assert.deepEqual(seen, plainCorpus);
  }

  assert.deepEqual(comparison.totals, {
    jobs: 21,
    indexHits: 21,
    plainHits: 21,
    indexTokens: 2617,
    plainTokens: 1778,
  });

  const worseJobs = comparison.jobs.filter((job) => job.worse);
  assert.equal(worseJobs.length, 21);

  const generated = comparisonMarkdown(comparison);
  const reportText = (await readFile(REPORT_PATH, "utf8")).replace(
    /\r\n/g,
    "\n",
  );

  assert.ok(
    reportText.includes(generated.trimEnd()),
    "docs/research/sample-search-comparison.md must contain the exact comparisonMarkdown output",
  );
  assert.ok(reportText.includes("## Where the index did worse"));

  for (const id of excludedNoSearch) {
    assert.ok(
      !generated.includes(`| ${id} |`),
      `no-search sample ${id} must not appear in comparison table`,
    );
  }
});
