import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import {
  compareFirstCorrectSwitches,
  firstCorrectSwitchesMarkdown,
} from "../packages/core/src/comparison-first-correct-switches.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { comparePairedSearches } from "../packages/core/src/paired-search-report.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function syntheticJobs(pairId) {
  return ["original", "paraphrase"].map((wording) => ({
    id: `${pairId}-${wording}`,
    pairId,
    wording,
    query: `${pairId}-${wording}`,
    acceptableIds: wording === "original" ? ["a", "b"] : ["b", "a", "b"],
  }));
}

test("uses result order and counts duplicate slots without changing the paired report", async () => {
  const paired = await comparePairedSearches(
    syntheticJobs("synthetic-reorder").reverse(),
    async (query) =>
      query.endsWith("original")
        ? { ids: ["x", "x", "b", "b", "a"], text: "abcd" }
        : { ids: ["x", "x", "a", "b"], text: "abcdefghijkl" },
    async (query) =>
      query.endsWith("original")
        ? { ids: ["b", "a"], text: "abcdefgh" }
        : { ids: ["x", "x", "x", "x", "b"], text: "abcd" },
  );
  const snapshot = structuredClone(paired);
  const report = compareFirstCorrectSwitches(paired);
  assert.deepEqual(report.pairs, [
    {
      pairId: "synthetic-reorder",
      index: {
        original: { id: "b", rank: 3 },
        paraphrase: { id: "a", rank: 3 },
        outcome: "switch",
        originalTokens: 1,
        paraphraseTokens: 3,
        tokenDelta: 2,
      },
      plain: {
        original: { id: "b", rank: 1 },
        paraphrase: { id: "b", rank: 5 },
        outcome: "stable",
        originalTokens: 2,
        paraphraseTokens: 1,
        tokenDelta: -1,
      },
    },
  ]);
  assert.deepEqual(paired, snapshot);
  assert.deepEqual(compareFirstCorrectSwitches(paired), report);
});

test("separates gains, losses and double misses and keeps individual token deltas", async () => {
  const sixth = ["x", "x", "x", "x", "x", "a"];
  const answers = {
    "synthetic-index": { index: [["a"], sixth], plain: [["b"], ["a"]] },
    "synthetic-both": { index: [["b"], []], plain: [["a"], sixth] },
    "synthetic-gain": { index: [sixth, ["b"]], plain: [sixth, []] },
    "synthetic-plain": { index: [[], []], plain: [[], ["a"]] },
  };
  const jobs = Object.keys(answers).flatMap(syntheticJobs);
  const search = (method) => async (query) => {
    const { pairId, wording } = jobs.find((job) => job.query === query);
    const ids = answers[pairId][method][wording === "original" ? 0 : 1];
    return { ids, text: ids.join("") };
  };
  const paired = await comparePairedSearches(
    jobs,
    search("index"),
    search("plain"),
  );
  const report = compareFirstCorrectSwitches(paired);
  assert.deepEqual(report.totals.index, {
    switch: 0,
    stable: 0,
    gain: 1,
    loss: 2,
    "double-miss": 1,
  });
  assert.deepEqual(report.totals.plain, {
    switch: 1,
    stable: 0,
    gain: 1,
    loss: 1,
    "double-miss": 1,
  });
  assert.deepEqual(report.indexOnlyLossPairIds, ["synthetic-index"]);
  assert.equal(report.pairs[0].index.paraphrase, null);
  assert.equal(report.pairs[2].index.original, null);
  assert.deepEqual(
    report.pairs.map(({ index }) => index.tokenDelta),
    [1, -1, -1, 0],
  );
  // A supplied list longer than the paired search cutoff must still stop at five.
  paired.pairs[0].paraphrase.index.ids = sixth;
  assert.deepEqual(compareFirstCorrectSwitches(paired), report);
});

test("lists either missing partner without inferring a gain or loss", async () => {
  const search = async () => ({ ids: ["a"], text: "abcd" });
  const paired = await comparePairedSearches(
    [syntheticJobs("one")[0], syntheticJobs("two")[1]],
    search,
    search,
  );
  const report = compareFirstCorrectSwitches(paired);
  assert.deepEqual(report.pairs, []);
  assert.deepEqual(report.missingPartners, [
    { pairId: "one", missing: "paraphrase" },
    { pairId: "two", missing: "original" },
  ]);
  assert.deepEqual(report.indexOnlyLossPairIds, []);
  for (const counts of Object.values(report.totals)) {
    assert.deepEqual(Object.values(counts), [0, 0, 0, 0, 0]);
  }
  const markdown = firstCorrectSwitchesMarkdown(report);
  assert.match(markdown, /one.*missing paraphrase/);
  assert.match(markdown, /two.*missing original/);
});

// The seven known-answer jobs without a fixture partner get a synthetic paraphrase.
const synthetic = {
  "single-contrast-literal": "estimate readability from font and backdrop hues",
  "single-tracker-literal": "tally unresolved defects by urgency",
  "single-commit-convention-literal":
    "format git summaries with the team prefix",
  "several-docs-publish-literal":
    "rebuild documentation pages, verify destinations and apply our writing rules",
  "several-web-audit-literal":
    "write an accessibility audit with page images and foreground visibility checks",
  "several-perf-debug-literal":
    "investigate latency using traces and database plans, then summarize the incident",
  "several-partial-release-docs":
    "write a version announcement, run checks and validate documentation links",
};

function sampleJobs() {
  return SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).flatMap((sample) => {
    const extra = synthetic[sample.id];
    const base = sample.id.replace(/-(literal|paraphrase)$/, "");
    const pairId = extra ? `synthetic-${base}` : base;
    const job = {
      id: sample.id,
      pairId,
      wording: sample.wording === "literal" ? "original" : "paraphrase",
      query: sample.query.text,
      acceptableIds: sample.acceptableResultIds,
    };
    return extra
      ? [job, { ...job, id: pairId, wording: "paraphrase", query: extra }]
      : [job];
  });
}

test("records offline first answers from the sample index and plain text searches", async () => {
  const index = async (text) => {
    const { hits } = startLocalQuery(
      { all: () => SYNTHETIC_INDEX_ENTRIES },
      { text, limit: 5 },
    ).result;
    return {
      ids: hits.map((hit) => hit.id),
      text: hits.map((hit) => hit.line).join("\n"),
    };
  };
  const paired = await comparePairedSearches(
    sampleJobs(),
    index,
    plainTextSearch(SYNTHETIC_INDEX_ENTRIES),
  );
  const report = compareFirstCorrectSwitches(paired);
  assert.equal(report.pairs.length, 14);
  assert.deepEqual(report.missingPartners, []);
  assert.deepEqual(report.totals, {
    index: { switch: 2, stable: 10, gain: 0, loss: 2, "double-miss": 0 },
    plain: { switch: 3, stable: 11, gain: 0, loss: 0, "double-miss": 0 },
  });
  assert.deepEqual(report.indexOnlyLossPairIds, [
    "synthetic-single-contrast",
    "synthetic-single-tracker",
  ]);
  for (const method of ["index", "plain"]) {
    assert.equal(
      report.pairs.reduce((sum, pair) => sum + pair[method].tokenDelta, 0),
      paired.totals[`${method}TokenDelta`],
    );
  }
  const markdown = firstCorrectSwitchesMarkdown(report);
  const changes = markdown
    .split(/\r?\n/)
    .filter((line) => /\| (switch|gain|loss) \|/.test(line));
  assert.deepEqual(changes, [
    "| single-pdf | plain | switch | tool:pdf-extract (1) | skill:pdf-table-extract (1) | 41 | 41 | 0 |",
    "| single-screenshot | index | switch | tool:screenshot-capture (1) | skill:browser-shot (1) | 88 | 142 | 54 |",
    "| synthetic-single-contrast | index | loss | skill:color-contrast (1) | — | 90 | 0 | -90 |",
    "| synthetic-single-contrast | plain | switch | skill:color-contrast (1) | tool:contrast-check (1) | 68 | 111 | 43 |",
    "| synthetic-single-tracker | index | loss | tool:tracker-query (1) | — | 80 | 0 | -80 |",
    "| synthetic-several-partial-release-docs | index | switch | belt:release-kit (1) | skill:release-notes-guide (1) | 147 | 150 | 3 |",
    "| synthetic-several-partial-release-docs | plain | switch | belt:release-kit (1) | belt:docs-publish-kit (2) | 117 | 115 | -2 |",
  ]);
  assert.match(
    markdown,
    /## Index-only losses\s+- synthetic-single-contrast\s+- synthetic-single-tracker/,
  );
});
