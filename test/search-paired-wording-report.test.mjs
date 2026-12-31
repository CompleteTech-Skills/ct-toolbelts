import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  comparePairedSearches,
  pairedSearchReportMarkdown,
} from "../packages/core/src/paired-search-report.ts";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const PARAPHRASES = [
  "convert rows in a portable document into a comma separated file",
  "extract invoice line items from a document into rows",
  "save a full length image of a page after it renders",
  "capture the entire visible website as a picture",
  "check whether stylesheet foreground and background colors are readable",
  "count unresolved high priority defects in the tracker",
  "edit article copy to follow our voice and formatting guide",
  "make sure draft writing follows the team's tone conventions",
  "write the team's standard change log announcement for a version",
  "draft a version update using the usual sections and style",
  "check that a proposed code change follows our review checklist",
  "review a patch against the team's expected process",
  "write git summaries with the team's required prefix",
  "prepare a release by running checks and writing its update",
  "get a software version ready with tests and announcement text",
  "rebuild the docs, apply house style, and verify destinations",
  "check a website visually and report accessibility issues",
  "review a patch for dependency risks and test coverage",
  "look for vulnerable libraries and missing tests in a change",
  "diagnose a slow service using traces, query plans, and an incident brief",
  "run the release checks, write version notes, and validate documentation links",
];

function fixtureJobs() {
  const known = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  );
  const jobs = [];
  for (const [i, sample] of known.entries()) {
    const pairId = sample.id;
    jobs.push({
      id: `${sample.id}-original`,
      pairId,
      wording: "original",
      query: sample.query.text,
      acceptableIds: [...sample.acceptableResultIds],
    });
    jobs.push({
      id: `${sample.id}-synthetic-paraphrase`,
      pairId,
      wording: "paraphrase",
      query: PARAPHRASES[i],
      acceptableIds: [...sample.acceptableResultIds],
    });
  }
  return jobs;
}

function searches() {
  const corpus = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const plainBase = plainTextSearch(corpus);
  return {
    index: async (query) => {
      const session = startLocalQuery(
        { all: () => structuredClone(corpus) },
        { text: query, limit: 5 },
      );
      return {
        ids: session.result.hits.map((hit) => hit.id),
        text: session.result.hits.map((hit) => hit.line).join("\n"),
      };
    },
    plain: plainBase,
  };
}

test("pairs every known-answer job with identical acceptable IDs and reproduces the offline report", async () => {
  const jobs = fixtureJobs();
  assert.equal(jobs.filter((job) => job.wording === "original").length, 21);
  assert.equal(jobs.filter((job) => job.wording === "paraphrase").length, 21);
  for (const job of jobs.filter((item) => item.wording === "paraphrase")) {
    const original = jobs.find(
      (item) => item.pairId === job.pairId && item.wording === "original",
    );
    assert.deepEqual(job.acceptableIds, original.acceptableIds);
  }
  const { index, plain } = searches();
  const report = await comparePairedSearches(jobs, index, plain);
  assert.equal(report.totals.pairs, 21);
  assert.equal(report.missingPartners.length, 0);
  const generated = pairedSearchReportMarkdown(report);
  const file = path.resolve(
    import.meta.dirname,
    "..",
    "docs/research/paired-search-report.md",
  );
  const reportText = await readFile(file, "utf8");
  for (const pair of report.pairs) {
    assert.ok(reportText.includes(pair.pairId), `report omits ${pair.pairId}`);
  }
  assert.ok(
    reportText.includes(
      `Index estimated token delta: ${report.totals.indexTokenDelta}`,
    ),
  );
  assert.ok(
    reportText.includes(
      `Plain estimated token delta: ${report.totals.plainTokenDelta}`,
    ),
  );
  assert.match(generated, /Individual index hit regressions:/);
});

test("reports missing partners and rejects mismatched acceptable answers", async () => {
  const job = {
    id: "only-original",
    pairId: "p",
    wording: "original",
    query: "word",
    acceptableIds: ["a"],
  };
  const report = await comparePairedSearches(
    [job],
    async () => ({ ids: [], text: "" }),
    async () => ({ ids: [], text: "" }),
  );
  assert.deepEqual(report.missingPartners, [
    { pairId: "p", missing: "paraphrase" },
  ]);
  assert.equal(report.totals.pairs, 0);
  await assert.rejects(
    comparePairedSearches(
      [
        job,
        {
          id: "p-para",
          pairId: "p",
          wording: "paraphrase",
          query: "other",
          acceptableIds: ["b"],
        },
      ],
      async () => ({ ids: [], text: "" }),
      async () => ({ ids: [], text: "" }),
    ),
    /acceptableIds differ/,
  );
});

test("keeps individual regressions visible and produces deterministic output", async () => {
  const jobs = [
    {
      id: "a1",
      pairId: "a",
      wording: "original",
      query: "a-before",
      acceptableIds: ["good"],
    },
    {
      id: "a2",
      pairId: "a",
      wording: "paraphrase",
      query: "a-after",
      acceptableIds: ["good"],
    },
    {
      id: "b1",
      pairId: "b",
      wording: "original",
      query: "b-before",
      acceptableIds: ["good"],
    },
    {
      id: "b2",
      pairId: "b",
      wording: "paraphrase",
      query: "b-after",
      acceptableIds: ["good"],
    },
  ];
  const search = async (query) => {
    const hit = query === "a-before" || query === "b-after";
    const long = query === "a-after" || query === "b-before";
    return {
      ids: hit ? ["good", "old"] : ["new"],
      text: long ? "abcdefgh" : "abcd",
    };
  };
  const report = await comparePairedSearches(jobs, search, search);
  assert.equal(report.totals.indexRegressions, 1);
  assert.equal(report.totals.indexTokenDelta, 0);
  assert.deepEqual(report.pairs[0].original.index.ids, ["good", "old"]);
  const output = pairedSearchReportMarkdown(report);
  assert.equal(output, pairedSearchReportMarkdown(report));
  assert.match(output, /old/);
  assert.match(output, /new/);
});
