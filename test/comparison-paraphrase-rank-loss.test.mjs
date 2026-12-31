import assert from "node:assert/strict";
import test from "node:test";
import {
  compareParaphraseRankLosses,
  paraphraseRankLossMarkdown,
} from "../experiments/comparison-paraphrase-rank-loss.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

const sampleJobs = [
  SEARCH_CHOICE_SAMPLES.find((sample) => sample.acceptableResultIds.length > 1),
  ...SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).slice(2, 4),
];

function pairedJobs() {
  const [multi, drop, gain] = sampleJobs;
  const jobs = [];
  for (const [pairId, sample, originalQuery, paraphraseQuery] of [
    ["multi", multi, "multi-before", "multi-after"],
    ["drop", drop, "drop-before", "drop-after"],
    ["loss", gain, "loss-before", "loss-after"],
    ["gain", gain, "gain-before", "gain-after"],
    ["miss", multi, "miss-before", "miss-after"],
  ]) {
    for (const [wording, query] of [
      ["original", originalQuery],
      ["paraphrase", paraphraseQuery],
    ]) {
      jobs.push({
        id: `${pairId}-${wording}`,
        pairId,
        wording,
        query,
        acceptableIds: [...sample.acceptableResultIds],
      });
    }
  }
  jobs.push({
    id: "incomplete-original",
    pairId: "incomplete",
    wording: "original",
    query: "incomplete-query",
    acceptableIds: [...multi.acceptableResultIds],
  });
  return jobs;
}

function fixtureSearch(method) {
  const answer = (ids, text) => ({ ids, text });
  const answers = {
    "multi-before": answer(
      ["noise", sampleJobs[0].acceptableResultIds[0]],
      "one two three four five six seven",
    ),
    "multi-after": answer(
      [
        "noise",
        "noise-2",
        "noise-3",
        "noise-4",
        sampleJobs[0].acceptableResultIds[1],
      ],
      "one two three",
    ),
    "drop-before": answer([sampleJobs[1].acceptableResultIds[0]], "one two"),
    "drop-after": answer(
      ["x", "y", "z", "w", sampleJobs[1].acceptableResultIds[0]],
      "one two three four five six",
    ),
    "gain-before": answer(["wrong"], "one two three"),
    "gain-after": answer(
      ["wrong", sampleJobs[2].acceptableResultIds[0]],
      "one two",
    ),
    "loss-before": answer([sampleJobs[2].acceptableResultIds[0]], "one two"),
    "loss-after": answer(["wrong"], "one two three"),
    "miss-before": answer(["wrong"], "one"),
    "miss-after": answer(["also-wrong"], "one two three"),
    "incomplete-query": answer([sampleJobs[0].acceptableResultIds[0]], "one"),
  };
  return async (query) => {
    const value = answers[query];
    assert.ok(value, `${method} received an unexpected query: ${query}`);
    return value;
  };
}

test("reports first acceptable rank movement and size deltas separately from hit changes", async () => {
  assert.ok(sampleJobs.every(Boolean));
  const jobs = pairedJobs();
  const report = await compareParaphraseRankLosses(
    jobs,
    fixtureSearch("index"),
    fixtureSearch("plain"),
  );

  assert.deepEqual(report.comparison.missingPartners, [
    { pairId: "incomplete", missing: "paraphrase" },
  ]);
  for (const method of ["index", "plain"]) {
    const drop = report.rows.find(
      (row) => row.pairId === "drop" && row.method === method,
    );
    assert.equal(drop.outcome, "rank-movement");
    assert.equal(drop.originalRank, 1);
    assert.equal(drop.paraphraseRank, 5);
    assert.equal(drop.rankDelta, 4);

    const multi = report.rows.find(
      (row) => row.pairId === "multi" && row.method === method,
    );
    assert.equal(multi.originalRank, 2);
    assert.equal(multi.paraphraseRank, 5);
    assert.ok(
      multi.tokenDelta < 0,
      "fixture includes a lower estimated size at a worse rank",
    );

    assert.equal(
      report.rows.find((row) => row.pairId === "loss" && row.method === method)
        .outcome,
      "loss",
    );
    assert.equal(
      report.rows.find((row) => row.pairId === "gain" && row.method === method)
        .outcome,
      "gain",
    );
    assert.equal(
      report.rows.find((row) => row.pairId === "miss" && row.method === method)
        .outcome,
      "double-miss",
    );
    assert.deepEqual(report.totals[method], {
      "rank-movement": 2,
      loss: 1,
      gain: 1,
      "double-miss": 1,
    });
  }
  const markdown = paraphraseRankLossMarkdown(report);
  assert.match(
    markdown,
    /rank movements 2; losses 1; gains 1; double misses 1/,
  );
  assert.match(markdown, /incomplete: missing paraphrase/);
  assert.equal(markdown, paraphraseRankLossMarkdown(report));
});
