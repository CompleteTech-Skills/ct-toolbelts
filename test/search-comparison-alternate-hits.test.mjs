import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { comparePairedSearches } from "../packages/core/src/paired-search-report.ts";
import {
  alternateHitsMarkdown,
  compareAlternateHits,
} from "../packages/core/src/search-comparison-alternate-hits.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

function syntheticJob(pairId, wording, id) {
  return { pairId, wording, id, query: id, acceptableIds: ["a", "b"] };
}

test("synthetic reordering switches the first answer for only one method", async () => {
  const paired = await comparePairedSearches(
    [
      syntheticJob("synthetic-reorder", "paraphrase", "draft-9"),
      syntheticJob("synthetic-reorder", "original", "request-42"),
    ],
    async (id) =>
      id === "request-42"
        ? { ids: ["noise", "b", "a"], text: "abcd" }
        : { ids: ["a", "b"], text: "abcdefghijkl" },
    async (id) =>
      id === "request-42"
        ? { ids: ["b", "a"], text: "abcdefgh" }
        : { ids: ["x", "x", "x", "x", "b"], text: "abcd" },
  );
  const before = structuredClone(paired);
  const report = compareAlternateHits(paired);
  const jobs = {
    pairId: "synthetic-reorder",
    originalJobId: "request-42",
    paraphraseJobId: "draft-9",
  };
  assert.deepEqual(report.rows, [
    {
      ...jobs,
      method: "index",
      outcome: "switch",
      original: { id: "b", rank: 2 },
      paraphrase: { id: "a", rank: 1 },
      originalTokens: 1,
      paraphraseTokens: 3,
      tokenDelta: 2,
    },
    {
      ...jobs,
      method: "plain",
      outcome: "stable",
      original: { id: "b", rank: 1 },
      paraphrase: { id: "b", rank: 5 },
      originalTokens: 2,
      paraphraseTokens: 1,
      tokenDelta: -1,
    },
  ]);
  assert.deepEqual(paired, before);
  assert.deepEqual(compareAlternateHits(paired), report);
  const markdown = alternateHitsMarkdown(report);
  assert.match(
    markdown,
    /index.*switched answer.*request-42.*b.*\(2\).*draft-9.*a.*\(1\).*1 → 3.*\+2/,
  );
  assert.match(
    markdown,
    /plain.*retained answer.*request-42.*draft-9.*2 → 1.*-1/,
  );
});

test("synthetic sixth-place results miss even with stale hit flags and missing partners interleaved", async () => {
  const paired = await comparePairedSearches(
    [
      syntheticJob("synthetic-alone", "original", "only-original"),
      syntheticJob("synthetic-loss", "original", "before"),
      syntheticJob("synthetic-other", "paraphrase", "only-paraphrase"),
      syntheticJob("synthetic-gain", "paraphrase", "retry"),
      syntheticJob("synthetic-loss", "paraphrase", "after"),
      syntheticJob("synthetic-gain", "original", "first"),
    ],
    async (id) =>
      id === "before" || id === "retry"
        ? { ids: ["a"], text: "abcd" }
        : { ids: [], text: "" },
    async (id) => ({
      ids: id === "first" || id === "retry" ? [] : ["b"],
      text: "abcd",
    }),
  );
  // Supply an untrimmed list directly so the report consumer sees rank six.
  const loss = paired.pairs.find((pair) => pair.pairId === "synthetic-loss");
  Object.assign(loss.paraphrase.index, {
    ids: ["x", "x", "x", "x", "x", "b"],
    hit: true,
    tokens: 5,
  });

  const report = compareAlternateHits(paired);
  assert.deepEqual(
    report.rows.map(
      ({ method, originalJobId, paraphraseJobId, outcome, tokenDelta }) => [
        method,
        originalJobId,
        paraphraseJobId,
        outcome,
        tokenDelta,
      ],
    ),
    [
      ["index", "before", "after", "loss", 4],
      ["plain", "before", "after", "stable", 0],
      ["index", "first", "retry", "gain", 1],
      ["plain", "first", "retry", "double-miss", 0],
    ],
  );
  assert.equal(report.rows[0].paraphrase, null);
  assert.equal(report.rows[2].original, null);
  assert.deepEqual(report.missingPartners, [
    { pairId: "synthetic-alone", missing: "paraphrase" },
    { pairId: "synthetic-other", missing: "original" },
  ]);
  assert.deepEqual(report.indexOnlyLossPairIds, ["synthetic-loss"]);
  const markdown = alternateHitsMarkdown(report);
  assert.match(markdown, /index.*lost hit.*before.*after.*—.*\+4/);
  assert.match(markdown, /index.*recovered hit.*first.*retry/);
  assert.match(markdown, /plain.*neither.*first.*retry/);
  assert.match(markdown, /synthetic-alone.*missing paraphrase/);
  assert.match(markdown, /synthetic-other.*missing original/);
});

test("the shared synthetic jobs expose costlier switches without filling missing partners", async () => {
  const jobs = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    pairId: sample.id.replace(/-(literal|paraphrase)$/, ""),
    id: sample.id,
    wording: sample.wording === "literal" ? "original" : "paraphrase",
    query: sample.query.text,
    acceptableIds: sample.acceptableResultIds,
  }));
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
    jobs,
    index,
    plainTextSearch(SYNTHETIC_INDEX_ENTRIES),
  );
  const report = compareAlternateHits(paired);
  assert.equal(report.rows.length, 14);
  assert.equal(report.missingPartners.length, 7);
  assert.deepEqual(report.missingPartners, paired.missingPartners);
  for (const method of ["index", "plain"]) {
    const rows = report.rows.filter((row) => row.method === method);
    assert.equal(
      rows.reduce((sum, row) => sum + row.tokenDelta, 0),
      paired.totals[`${method}TokenDelta`],
    );
    assert.deepEqual(report.totals[method], {
      stable: 6,
      switch: 1,
      loss: 0,
      gain: 0,
      "double-miss": 0,
    });
  }
  const markdown = alternateHitsMarkdown(report);
  assert.match(markdown, /HOLD pending #186 and #83/);
  assert.match(markdown, /estimated tokens.*paraphrase minus original/i);
  assert.match(
    markdown,
    /index.*switched answer.*single-screenshot-literal.*tool:screenshot-capture.*single-screenshot-paraphrase.*skill:browser-shot.*88 → 142.*\+54/,
  );
  assert.match(
    markdown,
    /plain.*switched answer.*single-pdf-literal.*tool:pdf-extract.*single-pdf-paraphrase.*skill:pdf-table-extract.*41 → 41.* 0 /,
  );
});

test("synthetic identifiers stay in their cells and ambiguous pair IDs cannot misattribute costs", async () => {
  const search = async () => ({ ids: ["a"], text: "abcd" });
  const paired = await comparePairedSearches(
    [
      syntheticJob("synthetic|pair", "original", "one\r\ntwo"),
      syntheticJob("synthetic|pair", "paraphrase", "three`|four"),
    ],
    search,
    search,
  );
  const report = compareAlternateHits(paired);
  assert.equal(report.rows[0].originalJobId, "one\r\ntwo");
  const rows = alternateHitsMarkdown(report)
    .split(/\r?\n/)
    .filter((line) => line.includes("retained answer"));
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.split("|").length, 11);
    assert.match(row, /synthetic.*pair.*one.*two.*three.*four/);
  }
  paired.pairs.push(structuredClone(paired.pairs[0]));
  assert.throws(() => compareAlternateHits(paired), /repeated pairId/);
});
