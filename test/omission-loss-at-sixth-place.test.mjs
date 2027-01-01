import assert from "node:assert/strict";
import test from "node:test";
import { explainMissedAnswerRanks } from "../packages/core/src/comparison-missed-answer-ranks.ts";
import { compareSearchWordOmissions } from "../packages/core/src/search-comparison-word-omission.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

// HOLD pending #186, #83. These orders are synthetic controls for the two reports.
const sample = SEARCH_CHOICE_SAMPLES.find(
  (s) => s.id === "single-pdf-paraphrase",
);
const job = {
  id: "repeat-pdf",
  query: `${sample.query.text} pdf`,
  rightIds: sample.acceptableResultIds,
  wording: "different",
};
const [skill, tool] = job.rightIds;
const names = {
  merge: "📄 Join PDF",
  split: "Split PDF",
  edit: "Edit invoice",
  count: "Count rows",
  sort: "Sort rows",
  preview: "Preview invoice layout",
  [skill]: "PDF Table Extractor",
  [tool]: "PDF Extract Tool",
};

function trace(ids, truncated = false) {
  const text = ids
    .slice(0, 5)
    .map((id) => names[id])
    .join("\n");
  return { ids, text, truncated };
}

const firstFour = ["merge", "split", "edit", "count"];
const fifth = trace([...firstFour, skill, "sort"]);
const sixth = trace([...firstFour, "sort", skill]);
const plainHit = trace([skill, ...firstFour, "sort"]);
const responses = {
  "pdf invoice rows pdf": { index: fifth, plain: plainHit },
  "invoice rows pdf": { index: sixth, plain: plainHit },
  "pdf rows pdf": {
    index: trace([...firstFour, "sort"], true),
    plain: trace(["merge", tool, "split", "count", "sort", skill]),
  },
  "pdf invoice pdf": { index: fifth, plain: sixth },
  "pdf invoice rows": {
    index: trace(["merge", "split", tool, "edit", "preview", skill]),
    plain: plainHit,
  },
};

test("omitting the first pdf costs a top-five hit while omitting the last keeps an alternative", async () => {
  const omissions = await compareSearchWordOmissions(
    [job],
    async (query) => responses[query].index,
    async (query) => responses[query].plain,
  );
  const [{ original, variants, rightIds, wording }] = omissions.jobs;
  assert.deepEqual(rightIds, job.rightIds);
  assert.equal(wording, job.wording);
  assert.deepEqual(original, {
    id: job.id,
    wording,
    index: { hit: true, tokens: 16 },
    plain: { hit: true, tokens: 16 },
    worse: false,
  });

  // The displayed lines, including separators, have 64 code points intact
  // and 54 after "Sort rows" takes fifth place. The hidden sixth costs nothing.
  const unchanged = {
    hit: true,
    tokens: 16,
    hitChange: "unchanged",
    tokenDelta: 0,
  };
  const lost = { hit: false, tokens: 14, hitChange: "lost", tokenDelta: -2 };
  assert.deepEqual(variants, [
    {
      position: 1,
      word: "pdf",
      query: "invoice rows pdf",
      index: lost,
      plain: unchanged,
      worse: true,
    },
    {
      position: 2,
      word: "invoice",
      query: "pdf rows pdf",
      index: lost,
      plain: { hit: true, tokens: 15, hitChange: "unchanged", tokenDelta: -1 },
      worse: true,
    },
    {
      position: 3,
      word: "rows",
      query: "pdf invoice pdf",
      index: unchanged,
      plain: lost,
      worse: false,
    },
    {
      position: 4,
      word: "pdf",
      query: "pdf invoice rows",
      index: { hit: true, tokens: 19, hitChange: "unchanged", tokenDelta: 3 },
      plain: unchanged,
      worse: true,
    },
  ]);
  assert.deepEqual(omissions.variantTotals, {
    variants: 4,
    index: { hits: 2, hitsLost: 2, hitsGained: 0, tokens: 63, tokenDelta: -1 },
    plain: { hits: 3, hitsLost: 1, hitsGained: 0, tokens: 61, tokenDelta: -3 },
  });

  const jobs = [
    job,
    ...variants.map(({ position, query }) => ({
      id: `${job.id}-omit-${position}`,
      query,
      rightIds,
      wording,
    })),
  ];
  const traces = Object.fromEntries(
    jobs.map(({ id, query }) => [id, responses[query]]),
  );
  const ranks = explainMissedAnswerRanks(jobs, traces);
  const comparisons = [original, ...variants];
  for (const [i, rank] of ranks.jobs.entries()) {
    assert.equal(rank.id, jobs[i].id);
    assert.equal(rank.wording, wording);
    assert.equal(rank.worse, comparisons[i].worse);
    for (const method of ["index", "plain"]) {
      assert.equal(rank[method].hit, comparisons[i][method].hit);
      assert.equal(rank[method].tokens, comparisons[i][method].tokens);
    }
  }
  assert.deepEqual(ranks.indexWorseJobIds, [
    "repeat-pdf-omit-1",
    "repeat-pdf-omit-2",
    "repeat-pdf-omit-4",
  ]);

  const [intact, firstPdf, invoice, rows, lastPdf] = ranks.jobs;
  assert.equal(intact.index.outcome, "top-five-hit");
  assert.equal(intact.index.firstAcceptableRank, 5);
  assert.equal(intact.plain.firstAcceptableRank, 1);

  // Dropping the first pdf swaps the skill with Sort rows only on the index.
  assert.deepEqual(firstPdf.plain, intact.plain);
  assert.equal(firstPdf.index.outcome, "found-past-five");
  assert.equal(firstPdf.index.firstAcceptableRank, 6);
  assert.equal(firstPdf.index.firstRankPastFive, 6);
  assert.equal(firstPdf.index.additionalResultsNeeded, 1);
  assert.equal(firstPdf.index.endedBeforeAnswer, false);

  // The same five visible results cannot establish rank six without the tail.
  assert.equal(invoice.plain.firstAcceptableRank, 2);
  assert.equal(invoice.index.outcome, "incomplete-trace");
  assert.equal(invoice.index.truncated, true);
  assert.equal(invoice.index.endedBeforeAnswer, true);
  assert.equal(invoice.index.firstAcceptableRank, null);
  assert.equal(invoice.index.firstRankPastFive, null);
  assert.equal(invoice.index.additionalResultsNeeded, null);

  // Dropping rows instead costs plain search the hit.
  assert.deepEqual(rows.index, intact.index);
  assert.deepEqual(rows.plain, firstPdf.index);

  // The tool at three counts before the skill at six. Only cost breaks the tie.
  assert.deepEqual(lastPdf.plain, intact.plain);
  assert.equal(lastPdf.index.outcome, "top-five-hit");
  assert.equal(lastPdf.index.firstAcceptableRank, 3);
  assert.equal(lastPdf.index.firstRankPastFive, null);
  assert.equal(lastPdf.index.additionalResultsNeeded, 0);
});
