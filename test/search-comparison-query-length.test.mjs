import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import {
  compareQueryLengths,
  queryLengthMarkdown,
} from "../experiments/search-comparison-query-length.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function fixedSearch(answers) {
  return async (query) => answers[query];
}

test("groups distinct Unicode words using punctuation boundaries and ignores repeats", async () => {
  const jobs = [
    {
      id: "repeat",
      query: "PDF, pdf!!! résumé 42",
      rightIds: ["a"],
      wording: "same",
    },
    { id: "plain-only", query: "solo", rightIds: ["b"], wording: "different" },
    {
      id: "punctuation-only",
      query: "!!!—...",
      rightIds: ["c"],
      wording: "same",
    },
  ];
  const answers = {
    "PDF, pdf!!! résumé 42": {
      index: { ids: ["a"], text: "indexed response" },
      plain: { ids: ["a"], text: "plain response" },
    },
    solo: {
      index: { ids: ["x"], text: "index missed" },
      plain: { ids: ["b"], text: "plain found" },
    },
    "!!!—...": {
      index: { ids: [], text: "" },
      plain: { ids: [], text: "" },
    },
  };
  const baseline = await compareSearches(
    jobs,
    fixedSearch(
      Object.fromEntries(Object.entries(answers).map(([q, a]) => [q, a.index])),
    ),
    fixedSearch(
      Object.fromEntries(Object.entries(answers).map(([q, a]) => [q, a.plain])),
    ),
  );
  const report = compareQueryLengths(jobs, baseline);

  assert.deepEqual(
    report.groups.map((group) => group.distinctWords),
    [0, 1, 3],
  );
  const oneWord = report.groups.find((group) => group.distinctWords === 1);
  assert.equal(oneWord.same.jobs, 0);
  assert.equal(oneWord.same.pairs.bothHit, 0);
  assert.deepEqual(oneWord.all.regressions, ["plain-only"]);
  assert.equal(oneWord.different.pairs.plainOnly, 1);
  assert.equal(
    report.groups.find((group) => group.distinctWords === 3).all.jobs,
    1,
  );
  assert.equal(
    report.groups.find((group) => group.distinctWords === 0).all.pairs
      .neitherHit,
    1,
  );
  assert.equal(report.reconciledWithBaseline, true);
  assert.equal(report.totals.jobs, baseline.totals.jobs);
  assert.equal(report.totals.indexTokens, baseline.totals.indexTokens);
  assert.equal(report.totals.plainTokens, baseline.totals.plainTokens);
  assert.equal(report.totals.pairs.plainOnly, 1);
  assert.match(queryLengthMarkdown(report), /plain-only/);
});

test("empty baseline and missing wording groups produce zero summaries", () => {
  const report = compareQueryLengths([], {
    jobs: [],
    totals: {
      jobs: 0,
      indexHits: 0,
      plainHits: 0,
      indexTokens: 0,
      plainTokens: 0,
    },
  });
  assert.deepEqual(report.groups, []);
  assert.deepEqual(report.totals, {
    jobs: 0,
    pairs: { bothHit: 0, indexOnly: 0, plainOnly: 0, neitherHit: 0 },
    indexTokens: 0,
    plainTokens: 0,
    regressions: [],
  });
  assert.match(queryLengthMarkdown(report), /\| all lengths \| all \| 0 \|/);
});

test("escapes pipe and newline characters in regression IDs in Markdown", async () => {
  const jobs = [
    { id: "pipe|id", query: "pipe", rightIds: ["p"], wording: "same" },
    { id: "line\nbreak", query: "line", rightIds: ["l"], wording: "same" },
  ];
  const baseline = await compareSearches(
    jobs,
    fixedSearch({
      pipe: { ids: [], text: "" },
      line: { ids: [], text: "" },
    }),
    fixedSearch({
      pipe: { ids: ["p"], text: "plain pipe hit" },
      line: { ids: ["l"], text: "plain line hit" },
    }),
  );

  const markdown = queryLengthMarkdown(compareQueryLengths(jobs, baseline));
  assert.match(markdown, /pipe\\\|id/);
  assert.match(markdown, /line break/);
  assert.equal(markdown.includes("line\nbreak"), false);
});

test("rejects a comparison whose ordered job identity does not match", () => {
  assert.throws(
    () =>
      compareQueryLengths(
        [{ id: "job", query: "word", rightIds: ["a"], wording: "same" }],
        {
          jobs: [
            {
              id: "other",
              wording: "same",
              index: { hit: false, tokens: 0 },
              plain: { hit: false, tokens: 0 },
              worse: false,
            },
          ],
          totals: {
            jobs: 1,
            indexHits: 0,
            plainHits: 0,
            indexTokens: 0,
            plainTokens: 0,
          },
        },
      ),
    /does not match/,
  );
});

test("classifies the existing offline sample comparison without changing ranking", async () => {
  const jobs = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    rightIds: [...sample.acceptableResultIds],
    wording: sample.wording === "literal" ? "same" : "different",
  }));
  const entries = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const index = async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(entries) },
      { text: query, limit: 5 },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  const baseline = await compareSearches(jobs, index, plainTextSearch(entries));
  const report = compareQueryLengths(jobs, baseline);

  assert.equal(report.totals.jobs, 21);
  assert.equal(report.reconciledWithBaseline, true);
  assert.equal(
    report.groups.reduce((sum, group) => sum + group.all.jobs, 0),
    21,
  );
  assert.equal(
    report.groups.reduce((sum, group) => sum + group.all.indexTokens, 0),
    2617,
  );
  assert.equal(
    report.groups.reduce((sum, group) => sum + group.all.plainTokens, 0),
    1778,
  );
});
