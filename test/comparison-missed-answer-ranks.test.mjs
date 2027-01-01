import assert from "node:assert/strict";
import test from "node:test";
import { compareSearches } from "../experiments/index-comparison.ts";
import {
  TOP_FIVE_LIMIT,
  explainMissedAnswerRanks,
  measureMethodMissedRank,
  missedAnswerRanksMarkdown,
} from "../packages/core/src/comparison-missed-answer-ranks.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

function makeIds(count, prefix = "miss") {
  return Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);
}

test("picks earliest acceptable answer across multiple acceptable IDs and counts duplicate slots", () => {
  const pastFive = measureMethodMissedRank(
    {
      ids: [...makeIds(6), "ok-b", "miss-7", "ok-a"],
      text: "top five text",
    },
    ["ok-a", "ok-b"],
  );
  assert.deepEqual(pastFive, {
    hit: false,
    tokens: estimateItemSize("top five text"),
    outcome: "found-past-five",
    firstAcceptableRank: 7,
    firstRankPastFive: 7,
    additionalResultsNeeded: 2,
    suppliedCount: 9,
    endedBeforeAnswer: false,
    truncated: false,
  });

  const duplicateAndTopFive = measureMethodMissedRank(
    {
      ids: ["dup", "dup", "dup", "ok-b", "dup", "ok-a"],
      text: "four",
    },
    ["ok-a", "ok-b"],
  );
  assert.equal(TOP_FIVE_LIMIT, 5);
  assert.deepEqual(duplicateAndTopFive, {
    hit: true,
    tokens: estimateItemSize("four"),
    outcome: "top-five-hit",
    firstAcceptableRank: 4,
    firstRankPastFive: null,
    additionalResultsNeeded: 0,
    suppliedCount: 6,
    endedBeforeAnswer: false,
    truncated: false,
  });
});

test("distinguishes rank five hit from rank six and rank eleven misses", () => {
  const rankFive = measureMethodMissedRank(
    { ids: [...makeIds(4), "target", "tail"], text: "abcd" },
    ["target"],
  );
  const rankSix = measureMethodMissedRank(
    { ids: [...makeIds(5), "target"], text: "abcdefgh" },
    ["target"],
  );
  const rankEleven = measureMethodMissedRank(
    { ids: [...makeIds(10), "target"], text: "abcdefghijkl" },
    ["target"],
  );

  assert.equal(rankFive.outcome, "top-five-hit");
  assert.equal(rankFive.hit, true);
  assert.equal(rankFive.firstRankPastFive, null);
  assert.equal(rankFive.additionalResultsNeeded, 0);

  assert.equal(rankSix.outcome, "found-past-five");
  assert.equal(rankSix.hit, false);
  assert.equal(rankSix.firstAcceptableRank, 6);
  assert.equal(rankSix.firstRankPastFive, 6);
  assert.equal(rankSix.additionalResultsNeeded, 1);
  assert.equal(rankSix.endedBeforeAnswer, false);

  assert.equal(rankEleven.outcome, "found-past-five");
  assert.equal(rankEleven.hit, false);
  assert.equal(rankEleven.firstAcceptableRank, 11);
  assert.equal(rankEleven.firstRankPastFive, 11);
  assert.equal(rankEleven.additionalResultsNeeded, 6);
  assert.equal(rankEleven.endedBeforeAnswer, false);
});

test("separates truncated incomplete traces from confirmed misses", () => {
  const truncatedMiss = measureMethodMissedRank(
    { ids: makeIds(5), text: "short", truncated: true },
    ["target"],
  );
  assert.deepEqual(truncatedMiss, {
    hit: false,
    tokens: estimateItemSize("short"),
    outcome: "incomplete-trace",
    firstAcceptableRank: null,
    firstRankPastFive: null,
    additionalResultsNeeded: null,
    suppliedCount: 5,
    endedBeforeAnswer: true,
    truncated: true,
  });

  const confirmedMiss = measureMethodMissedRank(
    { ids: makeIds(8), text: "short", truncated: false },
    ["target"],
  );
  assert.deepEqual(confirmedMiss, {
    hit: false,
    tokens: estimateItemSize("short"),
    outcome: "confirmed-miss",
    firstAcceptableRank: null,
    firstRankPastFive: null,
    additionalResultsNeeded: null,
    suppliedCount: 8,
    endedBeforeAnswer: true,
    truncated: false,
  });

  const omittedFlagMiss = measureMethodMissedRank({ ids: [], text: "" }, [
    "target",
  ]);
  assert.equal(omittedFlagMiss.outcome, "confirmed-miss");
  assert.equal(omittedFlagMiss.endedBeforeAnswer, true);
  assert.equal(omittedFlagMiss.additionalResultsNeeded, null);

  // If a truncated trace still contains an acceptable answer, report its rank.
  const truncatedButFound = measureMethodMissedRank(
    { ids: [...makeIds(5), "target"], text: "found", truncated: true },
    ["target"],
  );
  assert.equal(truncatedButFound.outcome, "found-past-five");
  assert.equal(truncatedButFound.firstRankPastFive, 6);
  assert.equal(truncatedButFound.additionalResultsNeeded, 1);
  assert.equal(truncatedButFound.endedBeforeAnswer, false);
  assert.equal(truncatedButFound.truncated, true);
});

test("reports paraphrase where plain search wins and preserves original top-five metrics", async () => {
  const paraphraseSample = SEARCH_CHOICE_SAMPLES.find(
    (sample) =>
      sample.wording === "paraphrase" && sample.expectedIntent !== "no-search",
  );
  assert.ok(paraphraseSample);

  const jobs = [
    {
      id: "rank-six-vs-eleven",
      query: "find target item",
      rightIds: ["target-a", "target-b"],
      wording: "same",
    },
    {
      id: paraphraseSample.id,
      query: paraphraseSample.query.text,
      rightIds: [...paraphraseSample.acceptableResultIds],
      wording: "different",
    },
    {
      id: "truncated-vs-confirmed",
      query: "unresolved query",
      rightIds: ["wanted"],
      wording: "different",
    },
  ];

  const traces = {
    "rank-six-vs-eleven": {
      index: {
        ids: [...makeIds(5), "target-b", "miss-x", "target-a"],
        text: "index top five text for job one",
      },
      plain: {
        ids: [...makeIds(10), "target-a"],
        text: "plain top five text",
      },
    },
    [paraphraseSample.id]: {
      index: {
        ids: [...makeIds(7), paraphraseSample.acceptableResultIds[0]],
        text: "index missed paraphrase text",
      },
      plain: {
        ids: ["other", paraphraseSample.acceptableResultIds[0]],
        text: "plain hit paraphrase text",
      },
    },
    "truncated-vs-confirmed": {
      index: {
        ids: makeIds(5),
        text: "truncated output",
        truncated: true,
      },
      plain: {
        ids: makeIds(9),
        text: "confirmed empty tail",
        truncated: false,
      },
    },
  };

  const jobsSnapshot = structuredClone(jobs);
  const tracesSnapshot = structuredClone(traces);

  const baseline = await compareSearches(
    jobs,
    async (query) => {
      const job = jobs.find((item) => item.query === query);
      return traces[job.id].index;
    },
    async (query) => {
      const job = jobs.find((item) => item.query === query);
      return traces[job.id].plain;
    },
  );

  const report = explainMissedAnswerRanks(jobs, traces);

  // Inputs must not be mutated.
  assert.deepEqual(jobs, jobsSnapshot);
  assert.deepEqual(traces, tracesSnapshot);

  // Original top-five metrics and token estimates match compareSearches exactly.
  assert.deepEqual(report.totals, baseline.totals);
  for (let i = 0; i < jobs.length; i++) {
    assert.equal(report.jobs[i].id, baseline.jobs[i].id);
    assert.equal(report.jobs[i].wording, baseline.jobs[i].wording);
    assert.equal(report.jobs[i].index.hit, baseline.jobs[i].index.hit);
    assert.equal(report.jobs[i].index.tokens, baseline.jobs[i].index.tokens);
    assert.equal(report.jobs[i].plain.hit, baseline.jobs[i].plain.hit);
    assert.equal(report.jobs[i].plain.tokens, baseline.jobs[i].plain.tokens);
    assert.equal(report.jobs[i].worse, baseline.jobs[i].worse);
  }

  // Paraphrase where plain search wins is highlighted.
  const paraphraseRow = report.jobs.find(
    (row) => row.id === paraphraseSample.id,
  );
  assert.equal(paraphraseRow.wording, "different");
  assert.equal(paraphraseRow.plain.hit, true);
  assert.equal(paraphraseRow.index.hit, false);
  assert.equal(paraphraseRow.index.firstRankPastFive, 8);
  assert.equal(paraphraseRow.index.additionalResultsNeeded, 3);
  assert.equal(paraphraseRow.worse, true);
  assert.deepEqual(report.indexWorseJobIds, [
    "rank-six-vs-eleven",
    paraphraseSample.id,
  ]);

  assert.deepEqual(report.breakdown, {
    index: {
      topFiveHits: 0,
      foundPastFive: 2,
      incompleteTraces: 1,
      confirmedMisses: 0,
      totalAdditionalResultsKnown: 4,
      maxAdditionalResultsKnown: 3,
    },
    plain: {
      topFiveHits: 1,
      foundPastFive: 1,
      incompleteTraces: 0,
      confirmedMisses: 1,
      totalAdditionalResultsKnown: 6,
      maxAdditionalResultsKnown: 6,
    },
  });

  const markdown = missedAnswerRanksMarkdown(report);
  assert.match(markdown, /HOLD pending #186, #83/);
  assert.match(
    markdown,
    /## Incomplete traces\s+- truncated-vs-confirmed \(index, different\)/,
  );
  assert.match(
    markdown,
    /## Confirmed misses\s+- truncated-vs-confirmed \(plain, different\)/,
  );
  assert.match(
    markdown,
    new RegExp(
      `## Where the index did worse\\s+- rank-six-vs-eleven\\s+- ${paraphraseSample.id}`,
    ),
  );
});

test("refuses invalid inputs without mutating them", () => {
  const validJob = {
    id: "j1",
    query: "sample",
    rightIds: ["a"],
    wording: "same",
  };
  const validTrace = {
    index: { ids: ["a"], text: "a" },
    plain: { ids: ["b"], text: "b" },
  };
  const jobsSnapshot = structuredClone([validJob]);
  const tracesSnapshot = structuredClone({ j1: validTrace });

  assert.throws(() => explainMissedAnswerRanks([], {}), /empty/);
  assert.throws(
    () => explainMissedAnswerRanks([validJob, validJob], { j1: validTrace }),
    /repeated/,
  );
  assert.throws(
    () => explainMissedAnswerRanks([{ ...validJob, id: "toString" }], {}),
    /missing traces/,
  );
  assert.throws(
    () =>
      explainMissedAnswerRanks([validJob], {
        j1: {
          index: { ids: ["a"], text: "a", truncated: "yes" },
          plain: validTrace.plain,
        },
      }),
    /boolean/,
  );
  assert.throws(
    () =>
      explainMissedAnswerRanks([{ ...validJob, wording: "other" }], {
        j1: validTrace,
      }),
    /wording/,
  );
  assert.throws(
    () =>
      explainMissedAnswerRanks([{ ...validJob, rightIds: [] }], {
        j1: validTrace,
      }),
    /rightIds/,
  );

  assert.deepEqual([validJob], jobsSnapshot);
  assert.deepEqual({ j1: validTrace }, tracesSnapshot);
});

test("escapes markdown cells containing pipes and line breaks", () => {
  const report = explainMissedAnswerRanks(
    [
      {
        id: "job|one\r\nline",
        query: "q",
        rightIds: ["a"],
        wording: "same",
      },
    ],
    {
      "job|one\r\nline": {
        index: { ids: [], text: "", truncated: true },
        plain: { ids: ["a"], text: "a" },
      },
    },
  );
  const markdown = missedAnswerRanksMarkdown(report);
  assert.match(markdown, /job\\\|one line/);
  assert.doesNotMatch(markdown, /job\|one\r?\nline/);
});
