import assert from "node:assert/strict";
import test from "node:test";
import {
  TOP_FIVE_LIMIT,
  explainMissedAnswerRanks,
  measureMethodMissedRank,
  missedAnswerRanksMarkdown,
} from "../packages/core/src/comparison-missed-answer-ranks.ts";
import { compareNameLossByParaphrase } from "../packages/core/src/comparison-name-loss-by-paraphrase.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { comparePairedSearches } from "../packages/core/src/paired-search-report.ts";
import { SYNTHETIC_INDEX_ENTRIES } from "./fixtures/search-choice-samples.mjs";

function distractors(prefix, count) {
  return Array.from({ length: count }, (_, i) => `${prefix}-${i + 1}`);
}

function entryById(id) {
  const entry = SYNTHETIC_INDEX_ENTRIES.find((item) => item.id === id);
  assert.ok(entry, `missing fixture entry ${id}`);
  return entry;
}

function pairedJobsFromCases(cases) {
  return cases.flatMap((item) => [
    {
      id: `${item.pairId}-original`,
      pairId: item.pairId,
      wording: "original",
      query: item.namedQuery,
      acceptableIds: item.acceptableIds,
    },
    {
      id: `${item.pairId}-paraphrase`,
      pairId: item.pairId,
      wording: "paraphrase",
      query: item.namelessQuery,
      acceptableIds: item.acceptableIds,
    },
  ]);
}

function missedRankJobsFromCases(cases) {
  return cases.map((item) => ({
    id: item.pairId,
    query: item.namelessQuery,
    rightIds: item.acceptableIds,
    wording: "different",
  }));
}

function buildScenarioCases() {
  const pdf = entryById("skill:pdf-table-extract");
  const style = entryById("skill:house-style-lint");
  const shot = entryById("skill:browser-shot");
  const contrast = entryById("skill:color-contrast");

  const cases = [
    {
      pairId: "rank-five-to-six",
      listingName: pdf.name,
      namedQuery: `Use ${pdf.name} to convert invoice tables`,
      namelessQuery: "Convert invoice tables into clean CSV rows",
      acceptableIds: [pdf.id],
      named: {
        index: {
          ids: [...distractors("pdf-n-idx", 4), pdf.id],
          text: "12345678",
        },
        plain: {
          ids: ["pdf-n-pln-1", pdf.id, "pdf-n-pln-2"],
          text: "1234",
        },
      },
      neutral: {
        // Index drops from rank 5 to rank 6; plain keeps rank 2.
        index: {
          ids: [...distractors("pdf-p-idx", 5), pdf.id],
          text: "12345678901234567890",
        },
        plain: {
          ids: ["pdf-p-pln-1", pdf.id, "pdf-p-pln-2"],
          text: "12345678",
        },
      },
    },
    {
      pairId: "truncated-vs-exhausted",
      listingName: style.name,
      namedQuery: `Run ${style.name} on the draft article`,
      namelessQuery: "Check draft article tone and wording rules",
      acceptableIds: [style.id],
      named: {
        index: {
          ids: [...distractors("sty-n-idx", 3), style.id],
          text: "abcd",
        },
        plain: {
          ids: [...distractors("sty-n-pln", 2), style.id],
          text: "abcdefgh",
        },
      },
      neutral: {
        // Index trace ends early (unknown tail); plain list is exhausted.
        index: {
          ids: distractors("sty-p-idx", 5),
          text: "abcdefghijkl",
          truncated: true,
        },
        plain: {
          ids: distractors("sty-p-pln", 7),
          text: "abcdefghijklmnop",
          truncated: false,
        },
      },
    },
    {
      pairId: "plain-drops-past-five",
      listingName: shot.name,
      namedQuery: `Use ${shot.name} on the local page`,
      namelessQuery: "Capture a full-page image of the rendered URL",
      acceptableIds: [shot.id],
      named: {
        index: {
          ids: [...distractors("sht-n-idx", 4), shot.id],
          text: "xxxx",
        },
        plain: {
          ids: [...distractors("sht-n-pln", 4), shot.id],
          text: "xxxx",
        },
      },
      neutral: {
        // Index keeps rank 5; plain drops to rank 8.
        index: {
          ids: [...distractors("sht-p-idx", 4), shot.id],
          text: "xxxx",
        },
        plain: {
          ids: [...distractors("sht-p-pln", 7), shot.id],
          text: "xxxxxxxxxxxx",
        },
      },
    },
    {
      pairId: "exhausted-index-truncated-plain",
      listingName: contrast.name,
      namedQuery: `Run ${contrast.name} on stylesheet colors`,
      namelessQuery: "Verify stylesheet color pairs meet WCAG ratio",
      acceptableIds: [contrast.id],
      named: {
        index: {
          ids: [...distractors("ctr-n-idx", 2), contrast.id],
          text: "1234",
        },
        plain: {
          ids: [...distractors("ctr-n-pln", 3), contrast.id],
          text: "12345678",
        },
      },
      neutral: {
        // Index list is exhausted; plain trace is truncated before an answer.
        index: {
          ids: distractors("ctr-p-idx", 8),
          text: "123456789012",
          truncated: false,
        },
        plain: {
          ids: distractors("ctr-p-pln", 5),
          text: "1234567890123456",
          truncated: true,
        },
      },
    },
  ];

  // Confirm every paraphrase removes its listing name while keeping answers fixed.
  for (const item of cases) {
    assert.ok(
      item.namedQuery.toLowerCase().includes(item.listingName.toLowerCase()),
      `expected listing name in original query for ${item.pairId}`,
    );
    assert.ok(
      !item.namelessQuery
        .toLowerCase()
        .includes(item.listingName.toLowerCase()),
      `expected listing name removed from paraphrase query for ${item.pairId}`,
    );
  }

  return cases;
}

async function runNameLossReport(cases) {
  const jobs = pairedJobsFromCases(cases);
  const answerLookup = (condition, method) => {
    const byQuery = new Map();
    for (const item of cases) {
      byQuery.set(item.namedQuery, item[condition][method]);
      byQuery.set(item.namelessQuery, item[condition][method]);
    }
    return async (query) => byQuery.get(query);
  };

  const originalReport = await comparePairedSearches(
    jobs,
    answerLookup("named", "index"),
    answerLookup("named", "plain"),
  );
  const neutralReport = await comparePairedSearches(
    jobs,
    answerLookup("neutral", "index"),
    answerLookup("neutral", "plain"),
  );

  return {
    originalReport,
    neutralReport,
    nameLoss: compareNameLossByParaphrase(originalReport, neutralReport),
  };
}

function runMissedRankReport(cases) {
  const jobs = missedRankJobsFromCases(cases);
  const traces = Object.fromEntries(
    cases.map((item) => [item.pairId, item.neutral]),
  );
  return {
    jobs,
    traces,
    rankReport: explainMissedAnswerRanks(jobs, traces),
  };
}

test("explains compareNameLossByParaphrase losses with rank 5/6, truncated, and exhausted traces", async () => {
  assert.equal(TOP_FIVE_LIMIT, 5);
  const cases = buildScenarioCases();
  const casesSnapshot = structuredClone(cases);

  const { nameLoss, neutralReport } = await runNameLossReport(cases);
  const { jobs, traces, rankReport } = runMissedRankReport(cases);

  // Inputs remain unmutated.
  assert.deepEqual(cases, casesSnapshot);
  assert.deepEqual(jobs, missedRankJobsFromCases(casesSnapshot));
  assert.deepEqual(
    traces,
    Object.fromEntries(
      casesSnapshot.map((item) => [item.pairId, item.neutral]),
    ),
  );

  assert.equal(nameLoss.totals.completePairs, 4);
  assert.equal(nameLoss.totals.incompletePairs, 0);
  assert.equal(nameLoss.totals.indexLost, 3);
  assert.equal(nameLoss.totals.indexGained, 0);
  assert.equal(nameLoss.totals.plainLost, 3);
  assert.equal(nameLoss.totals.plainGained, 0);

  const byPair = new Map(nameLoss.pairs.map((pair) => [pair.pairId, pair]));
  const byJob = new Map(rankReport.jobs.map((job) => [job.id, job]));

  // Every method's neutral hit and token count matches between both reports.
  for (const item of cases) {
    const pairedNeutral = neutralReport.pairs.find(
      (pair) => pair.pairId === item.pairId,
    ).paraphrase;
    const rankRow = byJob.get(item.pairId);
    assert.equal(rankRow.index.hit, pairedNeutral.index.hit);
    assert.equal(rankRow.index.tokens, pairedNeutral.index.tokens);
    assert.equal(rankRow.plain.hit, pairedNeutral.plain.hit);
    assert.equal(rankRow.plain.tokens, pairedNeutral.plain.tokens);
  }

  // Case 1: index drops rank 5 -> 6 while plain keeps its hit at rank 2.
  const rankDropLoss = byPair.get("rank-five-to-six");
  const rankDropExplain = byJob.get("rank-five-to-six");
  assert.equal(rankDropLoss.index.change, "lost");
  assert.equal(rankDropLoss.index.original.bestWorstCaseRank, 5);
  assert.equal(rankDropLoss.index.neutral.bestWorstCaseRank, null);
  assert.equal(rankDropLoss.index.rankDelta, null);
  assert.deepEqual(rankDropLoss.index.lostSharedIds, [
    "skill:pdf-table-extract",
  ]);
  assert.deepEqual(rankDropLoss.index.gainedSharedIds, []);
  assert.deepEqual(rankDropLoss.index.tokenDeltas, {
    original:
      estimateItemSize("12345678901234567890") - estimateItemSize("12345678"),
    paraphrase:
      estimateItemSize("12345678901234567890") - estimateItemSize("12345678"),
    total:
      2 *
      (estimateItemSize("12345678901234567890") - estimateItemSize("12345678")),
  });
  assert.equal(rankDropLoss.plain.change, "unchanged");
  assert.equal(rankDropLoss.plain.original.bestWorstCaseRank, 2);
  assert.equal(rankDropLoss.plain.neutral.bestWorstCaseRank, 2);
  assert.equal(rankDropLoss.plain.rankDelta, 0);
  assert.deepEqual(rankDropLoss.plain.tokenDeltas, {
    original: estimateItemSize("12345678") - estimateItemSize("1234"),
    paraphrase: estimateItemSize("12345678") - estimateItemSize("1234"),
    total: 2 * (estimateItemSize("12345678") - estimateItemSize("1234")),
  });
  assert.equal(rankDropExplain.index.outcome, "found-past-five");
  assert.equal(rankDropExplain.index.firstAcceptableRank, 6);
  assert.equal(rankDropExplain.index.firstRankPastFive, 6);
  assert.equal(rankDropExplain.index.additionalResultsNeeded, 1);
  assert.equal(rankDropExplain.index.endedBeforeAnswer, false);
  assert.equal(rankDropExplain.index.truncated, false);
  assert.equal(rankDropExplain.plain.outcome, "top-five-hit");
  assert.equal(rankDropExplain.plain.firstAcceptableRank, 2);
  assert.equal(rankDropExplain.plain.firstRankPastFive, null);
  assert.equal(rankDropExplain.plain.additionalResultsNeeded, 0);
  assert.equal(rankDropExplain.worse, true);

  // Case 2: index truncated (unknown tail) vs plain exhausted (confirmed miss).
  const truncLoss = byPair.get("truncated-vs-exhausted");
  const truncExplain = byJob.get("truncated-vs-exhausted");
  assert.equal(truncLoss.index.change, "lost");
  assert.equal(truncLoss.plain.change, "lost");
  assert.equal(truncLoss.index.tokenDeltas.total, 4);
  assert.equal(truncLoss.plain.tokenDeltas.total, 4);
  assert.equal(truncExplain.index.outcome, "incomplete-trace");
  assert.equal(truncExplain.index.firstAcceptableRank, null);
  assert.equal(truncExplain.index.firstRankPastFive, null);
  assert.equal(truncExplain.index.additionalResultsNeeded, null);
  assert.equal(truncExplain.index.endedBeforeAnswer, true);
  assert.equal(truncExplain.index.truncated, true);
  assert.equal(truncExplain.plain.outcome, "confirmed-miss");
  assert.equal(truncExplain.plain.firstAcceptableRank, null);
  assert.equal(truncExplain.plain.firstRankPastFive, null);
  assert.equal(truncExplain.plain.additionalResultsNeeded, null);
  assert.equal(truncExplain.plain.endedBeforeAnswer, true);
  assert.equal(truncExplain.plain.truncated, false);

  // Case 3: index keeps rank 5 while plain drops to rank 8.
  const plainDropLoss = byPair.get("plain-drops-past-five");
  const plainDropExplain = byJob.get("plain-drops-past-five");
  assert.equal(plainDropLoss.index.change, "unchanged");
  assert.equal(plainDropLoss.index.rankDelta, 0);
  assert.equal(plainDropLoss.index.tokenDeltas.total, 0);
  assert.equal(plainDropLoss.plain.change, "lost");
  assert.equal(plainDropLoss.plain.rankDelta, null);
  assert.equal(plainDropLoss.plain.tokenDeltas.total, 4);
  assert.equal(plainDropExplain.index.outcome, "top-five-hit");
  assert.equal(plainDropExplain.index.firstAcceptableRank, 5);
  assert.equal(plainDropExplain.index.additionalResultsNeeded, 0);
  assert.equal(plainDropExplain.plain.outcome, "found-past-five");
  assert.equal(plainDropExplain.plain.firstAcceptableRank, 8);
  assert.equal(plainDropExplain.plain.firstRankPastFive, 8);
  assert.equal(plainDropExplain.plain.additionalResultsNeeded, 3);
  assert.equal(plainDropExplain.worse, false);

  // Case 4: index exhausted (confirmed miss) vs plain truncated (unknown tail).
  const exhLoss = byPair.get("exhausted-index-truncated-plain");
  const exhExplain = byJob.get("exhausted-index-truncated-plain");
  assert.equal(exhLoss.index.change, "lost");
  assert.equal(exhLoss.plain.change, "lost");
  assert.equal(exhLoss.index.tokenDeltas.total, 4);
  assert.equal(exhLoss.plain.tokenDeltas.total, 4);
  assert.equal(exhExplain.index.outcome, "confirmed-miss");
  assert.equal(exhExplain.index.firstAcceptableRank, null);
  assert.equal(exhExplain.index.additionalResultsNeeded, null);
  assert.equal(exhExplain.index.truncated, false);
  assert.equal(exhExplain.plain.outcome, "incomplete-trace");
  assert.equal(exhExplain.plain.firstAcceptableRank, null);
  assert.equal(exhExplain.plain.additionalResultsNeeded, null);
  assert.equal(exhExplain.plain.truncated, true);

  // Separate breakdowns for index and plain.
  assert.deepEqual(rankReport.breakdown, {
    index: {
      topFiveHits: 1,
      foundPastFive: 1,
      incompleteTraces: 1,
      confirmedMisses: 1,
      totalAdditionalResultsKnown: 1,
      maxAdditionalResultsKnown: 1,
    },
    plain: {
      topFiveHits: 1,
      foundPastFive: 1,
      incompleteTraces: 1,
      confirmedMisses: 1,
      totalAdditionalResultsKnown: 3,
      maxAdditionalResultsKnown: 3,
    },
  });
  assert.deepEqual(rankReport.indexWorseJobIds, ["rank-five-to-six"]);
});

test("keeps a pair shared when one acceptable answer drops from rank five to six while another stays inside top five", async () => {
  const rankFive = measureMethodMissedRank(
    { ids: [...distractors("r5", 4), "ok-a", "ok-b"], text: "abcd" },
    ["ok-a", "ok-b"],
  );
  const rankSix = measureMethodMissedRank(
    { ids: [...distractors("r6", 5), "ok-a"], text: "abcd" },
    ["ok-a", "ok-b"],
  );
  assert.equal(rankFive.outcome, "top-five-hit");
  assert.equal(rankFive.firstAcceptableRank, 5);
  assert.equal(rankFive.additionalResultsNeeded, 0);
  assert.equal(rankSix.outcome, "found-past-five");
  assert.equal(rankSix.firstAcceptableRank, 6);
  assert.equal(rankSix.additionalResultsNeeded, 1);

  const jobs = [
    {
      id: "dual-original",
      pairId: "dual",
      wording: "original",
      query: "Use Dual Skill",
      acceptableIds: ["ok-a", "ok-b"],
    },
    {
      id: "dual-paraphrase",
      pairId: "dual",
      wording: "paraphrase",
      query: "Run the workflow without its name",
      acceptableIds: ["ok-a", "ok-b"],
    },
  ];
  const before = await comparePairedSearches(
    jobs,
    async () => ({ ids: ["ok-b", "x1", "x2", "x3", "ok-a"], text: "abcd" }),
    async () => ({ ids: ["ok-b", "x1", "x2", "x3", "x4"], text: "abcd" }),
  );
  const after = await comparePairedSearches(
    jobs,
    async () => ({
      ids: ["ok-b", "x1", "x2", "x3", "x4", "ok-a"],
      text: "abcdefgh",
    }),
    async () => ({ ids: ["ok-b", "x1", "x2", "x3", "x4"], text: "abcd" }),
  );
  const comparison = compareNameLossByParaphrase(before, after).pairs[0];
  assert.equal(comparison.index.change, "unchanged");
  assert.deepEqual(comparison.index.lostSharedIds, ["ok-a"]);
  assert.deepEqual(comparison.index.gainedSharedIds, []);
  assert.equal(comparison.index.rankDelta, 0);
  assert.deepEqual(comparison.index.tokenDeltas, {
    original: 1,
    paraphrase: 1,
    total: 2,
  });
  assert.equal(comparison.plain.change, "unchanged");
  assert.deepEqual(comparison.plain.tokenDeltas, {
    original: 0,
    paraphrase: 0,
    total: 0,
  });
});

test("renders missed answer markdown matching supplied rankings without presenting fixtures as product quality", () => {
  const cases = buildScenarioCases();
  const { rankReport } = runMissedRankReport(cases);
  const markdown = missedAnswerRanksMarkdown(rankReport);

  assert.match(markdown, /# Missed answer rank comparison/);
  assert.match(markdown, /HOLD pending #186, #83/);
  assert.match(
    markdown,
    /supplied ordered result IDs for both methods without live searches or model calls/i,
  );
  assert.doesNotMatch(
    markdown,
    /measured product quality|live benchmark|production quality/i,
  );

  // Per-row verification against supplied rankings.
  assert.match(
    markdown,
    /\| rank-five-to-six \| different \| index \| no \| 5 \| found-past-five \| 6 \| 1 \| no \| yes \|/,
  );
  assert.match(
    markdown,
    /\| rank-five-to-six \| different \| plain \| yes \| 2 \| top-five-hit \| — \| 0 \| no \| yes \|/,
  );
  assert.match(
    markdown,
    /\| truncated-vs-exhausted \| different \| index \| no \| 3 \| incomplete-trace \| — \| — \| yes \| no \|/,
  );
  assert.match(
    markdown,
    /\| truncated-vs-exhausted \| different \| plain \| no \| 4 \| confirmed-miss \| — \| — \| yes \| no \|/,
  );
  assert.match(
    markdown,
    /\| plain-drops-past-five \| different \| index \| yes \| 1 \| top-five-hit \| — \| 0 \| no \| no \|/,
  );
  assert.match(
    markdown,
    /\| plain-drops-past-five \| different \| plain \| no \| 3 \| found-past-five \| 8 \| 3 \| no \| no \|/,
  );
  assert.match(
    markdown,
    /\| exhausted-index-truncated-plain \| different \| index \| no \| 3 \| confirmed-miss \| — \| — \| yes \| no \|/,
  );
  assert.match(
    markdown,
    /\| exhausted-index-truncated-plain \| different \| plain \| no \| 4 \| incomplete-trace \| — \| — \| yes \| no \|/,
  );

  // Breakdown totals and named sections.
  assert.match(markdown, /\| index \| 1 \| 1 \| 1 \| 1 \| 1 \| 1 \|/);
  assert.match(markdown, /\| plain \| 1 \| 1 \| 1 \| 1 \| 3 \| 3 \|/);
  assert.match(
    markdown,
    /## Incomplete traces\s+- truncated-vs-exhausted \(index, different\): supplied 5 result\(s\) before truncation\s+- exhausted-index-truncated-plain \(plain, different\): supplied 5 result\(s\) before truncation/,
  );
  assert.match(
    markdown,
    /## Confirmed misses\s+- truncated-vs-exhausted \(plain, different\): supplied 7 result\(s\), none acceptable\s+- exhausted-index-truncated-plain \(index, different\): supplied 8 result\(s\), none acceptable/,
  );
  assert.match(
    markdown,
    /## Where the index did worse\s+- rank-five-to-six\s*$/,
  );
});
