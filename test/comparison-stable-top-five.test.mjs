import assert from "node:assert/strict";
import test from "node:test";
import { comparePairedSearches } from "../packages/core/src/paired-search-report.ts";
import {
  compareStableTopFive,
  stableTopFiveReportMarkdown,
} from "../packages/core/src/comparison-stable-top-five.ts";

function jobsFor(pairs) {
  return pairs.flatMap(({ id, acceptable, includeParaphrase = true }) => [
    {
      id: `${id}-original`,
      pairId: id,
      wording: "original",
      query: `${id}-original`,
      acceptableIds: acceptable,
    },
    ...(includeParaphrase
      ? [
          {
            id: `${id}-paraphrase`,
            pairId: id,
            wording: "paraphrase",
            query: `${id}-paraphrase`,
            acceptableIds: acceptable,
          },
        ]
      : []),
  ]);
}

function answer(ids, text = "abcd") {
  return { ids, text };
}

test("measures shared acceptable ranks, distinct hits, cutoff, missing partner, and plain wins", async () => {
  const pairs = [
    { id: "shared", acceptable: ["a", "b"] },
    { id: "split", acceptable: ["a", "b"] },
    { id: "sixth", acceptable: ["target"] },
    { id: "missing", acceptable: ["a"], includeParaphrase: false },
    { id: "plain-wins", acceptable: ["target"] },
  ];
  const answers = {
    index: {
      "shared-original": answer(["x", "a", "a", "b"]),
      "shared-paraphrase": answer(["b", "x", "a"]),
      "split-original": answer(["a"]),
      "split-paraphrase": answer(["b"]),
      "sixth-original": answer(["x", "x2", "x3", "x4", "x5", "target"]),
      "sixth-paraphrase": answer(["target", "x", "x2", "x3", "x4", "x5"]),
      "missing-original": answer(["a"]),
      "plain-wins-original": answer(["x", "x2", "x3", "target"]),
      "plain-wins-paraphrase": answer(["x", "x2", "x3", "target"]),
    },
    plain: {
      "shared-original": answer(["a"]),
      "shared-paraphrase": answer(["a"]),
      "split-original": answer(["a"]),
      "split-paraphrase": answer(["b"]),
      "sixth-original": answer(["x", "x2", "x3", "x4", "x5", "target"]),
      "sixth-paraphrase": answer(["x", "x2", "x3", "x4", "x5", "target"]),
      "missing-original": answer(["a"]),
      "plain-wins-original": answer(["target"]),
      "plain-wins-paraphrase": answer(["target"]),
    },
  };
  const paired = await comparePairedSearches(
    jobsFor(pairs),
    async (query) => answers.index[query],
    async (query) => answers.plain[query],
  );
  const report = compareStableTopFive(paired);

  assert.deepEqual(report.pairs[0].index, {
    outcome: "shared-answer",
    bestWorstCaseRank: 3,
    sharedAcceptableIds: ["a", "b"],
    originalTokens: 1,
    paraphraseTokens: 1,
  });
  assert.equal(report.pairs[1].index.outcome, "split-answers");
  assert.equal(report.pairs[1].index.bestWorstCaseRank, null);
  assert.equal(report.pairs[2].index.outcome, "not-both");
  assert.equal(report.pairs[2].index.bestWorstCaseRank, null);
  assert.equal(report.pairs[3].missing, "paraphrase");
  assert.equal(report.pairs[4].index.bestWorstCaseRank, 4);
  assert.equal(report.pairs[4].plain.bestWorstCaseRank, 1);
  assert.equal(report.totals.pairs, 4);
  assert.equal(report.totals.missingPartners, 1);
  assert.equal(report.totals.indexSplitAnswers, 1);
  assert.equal(report.totals.plainIndexWins, 2);

  const markdown = stableTopFiveReportMarkdown(report);
  assert.match(markdown, /split-answers/);
  assert.match(markdown, /missing paraphrase/);
  assert.match(
    markdown,
    /Pairs where plain search has the better stable rank: 2/,
  );
});

test("keeps token costs from both wordings distinct", async () => {
  const paired = await comparePairedSearches(
    jobsFor([{ id: "cost", acceptable: ["ok"] }]),
    async (query) =>
      answer(["ok"], query.endsWith("original") ? "abcd" : "abcdefgh"),
    async (query) =>
      answer(["ok"], query.endsWith("original") ? "abcdefghijkl" : "abcd"),
  );
  const result = compareStableTopFive(paired).pairs[0];
  assert.deepEqual(
    [result.index.originalTokens, result.index.paraphraseTokens],
    [1, 2],
  );
  assert.deepEqual(
    [result.plain.originalTokens, result.plain.paraphraseTokens],
    [3, 1],
  );
});
