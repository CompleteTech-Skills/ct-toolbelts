import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeRewordingCost,
  compareRewordingCost,
  rewordingCostMarkdown,
} from "../packages/core/src/search-comparison-rewording-cost.ts";
import { comparePairedSearches } from "../packages/core/src/paired-search-report.ts";

function makeWord(
  id,
  ids,
  tokens,
  hit = ids.slice(0, 5).some((x) => x === "right"),
) {
  return { id, ids, tokens, hit };
}

test("first-try hits do not add paraphrase tokens or a second query", () => {
  const report = analyzeRewordingCost({
    pairs: [
      {
        pairId: "both-first-try",
        acceptableIds: ["right"],
        original: {
          index: makeWord("bft-o", ["right", "noise"], 10),
          plain: makeWord("bft-o", ["noise", "right"], 12),
        },
        paraphrase: {
          index: makeWord("bft-p", ["noise"], 99, false),
          plain: makeWord("bft-p", ["noise"], 88, false),
        },
      },
    ],
    missingPartners: [],
    totals: {
      pairs: 1,
      missingPartners: 0,
      indexTokenDelta: 89,
      plainTokenDelta: 76,
      indexRegressions: 1,
      plainRegressions: 1,
    },
  });

  assert.equal(report.pairedCount, 1);
  assert.equal(report.incompleteCount, 0);
  const row = report.pairs[0];
  assert.equal(row.index.outcome, "first-try-hit");
  assert.equal(row.index.queriesUsed, 1);
  assert.equal(row.index.secondQueryNeeded, false);
  assert.equal(row.index.paraphraseTokensAdded, 0);
  assert.equal(row.index.totalTokens, 10);
  assert.equal(row.index.eventualHit, true);

  assert.equal(row.plain.outcome, "first-try-hit");
  assert.equal(row.plain.queriesUsed, 1);
  assert.equal(row.plain.secondQueryNeeded, false);
  assert.equal(row.plain.paraphraseTokensAdded, 0);
  assert.equal(row.plain.totalTokens, 12);
  assert.equal(row.plain.eventualHit, true);

  assert.equal(row.indexNeededExtraQuery, false);
  assert.equal(row.indexSpentMoreTokensSameOutcome, false);
  assert.equal(row.tokenDelta, -2);
  assert.equal(row.queryDelta, 0);

  assert.deepEqual(report.totals.index, {
    pairedCount: 1,
    firstTryHits: 1,
    recovered: 0,
    remainingMisses: 0,
    eventualHits: 1,
    queriesUsed: 1,
    secondQueriesUsed: 0,
    firstTryTokens: 10,
    paraphraseTokensAdded: 0,
    totalTokens: 10,
  });
  assert.deepEqual(report.totals.plain, {
    pairedCount: 1,
    firstTryHits: 1,
    recovered: 0,
    remainingMisses: 0,
    eventualHits: 1,
    queriesUsed: 1,
    secondQueriesUsed: 0,
    firstTryTokens: 12,
    paraphraseTokensAdded: 0,
    totalTokens: 12,
  });
});

test("sixth-place answer is a miss in top five on original and paraphrase", () => {
  const report = analyzeRewordingCost({
    pairs: [
      {
        pairId: "sixth-place-original-recovered",
        acceptableIds: ["target"],
        original: {
          // Index puts target at rank 6 (index 5) -> miss in top 5.
          // Plain puts target at rank 5 (index 4) -> hit in top 5.
          index: {
            id: "sp-o",
            ids: ["n1", "n2", "n3", "n4", "n5", "target"],
            tokens: 20,
            hit: true, // Intentionally stale/incorrect flag; analyzer must check top 5 itself.
          },
          plain: {
            id: "sp-o",
            ids: ["n1", "n2", "n3", "n4", "target"],
            tokens: 18,
            hit: true,
          },
        },
        paraphrase: {
          index: {
            id: "sp-p",
            ids: ["target", "n1"],
            tokens: 15,
            hit: true,
          },
          plain: {
            id: "sp-p",
            ids: ["n1"],
            tokens: 30,
            hit: false,
          },
        },
      },
      {
        pairId: "sixth-place-both-tries",
        acceptableIds: ["target"],
        original: {
          index: {
            id: "sp2-o",
            ids: ["n1", "n2", "n3", "n4", "n5", "target"],
            tokens: 10,
            hit: false,
          },
          plain: {
            id: "sp2-o",
            ids: ["n1", "n2", "n3", "n4", "n5", "target"],
            tokens: 10,
            hit: false,
          },
        },
        paraphrase: {
          index: {
            id: "sp2-p",
            ids: ["a1", "a2", "a3", "a4", "a5", "target"],
            tokens: 11,
            hit: true, // Intentionally stale/incorrect flag.
          },
          plain: {
            id: "sp2-p",
            ids: ["a1", "a2", "a3", "a4", "a5", "target"],
            tokens: 9,
            hit: false,
          },
        },
      },
    ],
    missingPartners: [],
    totals: {
      pairs: 2,
      missingPartners: 0,
      indexTokenDelta: -4,
      plainTokenDelta: 11,
      indexRegressions: 0,
      plainRegressions: 1,
    },
  });

  const first = report.pairs[0];
  assert.equal(first.index.outcome, "recovered");
  assert.equal(first.index.queriesUsed, 2);
  assert.equal(first.index.paraphraseTokensAdded, 15);
  assert.equal(first.index.totalTokens, 35);
  assert.equal(first.plain.outcome, "first-try-hit");
  assert.equal(first.plain.queriesUsed, 1);
  assert.equal(first.plain.totalTokens, 18);
  assert.equal(first.indexNeededExtraQuery, true);
  assert.equal(first.indexSpentMoreTokensSameOutcome, true);
  assert.equal(first.tokenDelta, 17);

  const second = report.pairs[1];
  assert.equal(second.index.outcome, "remaining-miss");
  assert.equal(second.index.eventualHit, false);
  assert.equal(second.index.totalTokens, 21);
  assert.equal(second.plain.outcome, "remaining-miss");
  assert.equal(second.plain.eventualHit, false);
  assert.equal(second.plain.totalTokens, 19);
  assert.equal(second.indexNeededExtraQuery, false);
  assert.equal(second.indexSpentMoreTokensSameOutcome, true);
  assert.equal(second.tokenDelta, 2);

  assert.deepEqual(report.indexExtraQueryPairIds, [
    "sixth-place-original-recovered",
  ]);
  assert.deepEqual(report.indexMoreTokensSameOutcomePairIds, [
    "sixth-place-original-recovered",
    "sixth-place-both-tries",
  ]);
});

test("multiple acceptable identities, empty results, and both methods failing", async () => {
  const jobs = [
    {
      id: "multi-o",
      pairId: "multi-acceptable",
      wording: "original",
      query: "format release notes",
      acceptableIds: ["skill:changelog", "skill:release-notes"],
    },
    {
      id: "multi-p",
      pairId: "multi-acceptable",
      wording: "paraphrase",
      query: "draft version summary",
      acceptableIds: ["skill:release-notes", "skill:changelog"],
    },
    {
      id: "empty-o",
      pairId: "empty-both-fail",
      wording: "original",
      query: "nonexistent original",
      acceptableIds: ["skill:missing"],
    },
    {
      id: "empty-p",
      pairId: "empty-both-fail",
      wording: "paraphrase",
      query: "nonexistent paraphrase",
      acceptableIds: ["skill:missing"],
    },
  ];

  // Labelled synthetic answers (no model outputs generated).
  const indexAnswers = new Map([
    ["format release notes", { ids: ["noise:1"], text: "noise:1 one" }],
    [
      "draft version summary",
      { ids: ["skill:release-notes"], text: "skill:release-notes ok" },
    ],
    ["nonexistent original", { ids: [], text: "" }],
    ["nonexistent paraphrase", { ids: [], text: "" }],
  ]);
  const plainAnswers = new Map([
    [
      "format release notes",
      { ids: ["skill:changelog"], text: "skill:changelog ok" },
    ],
    ["draft version summary", { ids: [], text: "" }],
    ["nonexistent original", { ids: [], text: "" }],
    ["nonexistent paraphrase", { ids: ["noise:2"], text: "noise:2 miss" }],
  ]);

  const indexSearch = async (query) => indexAnswers.get(query);
  const plainSearch = async (query) => plainAnswers.get(query);

  const existing = await comparePairedSearches(jobs, indexSearch, plainSearch);
  const viaAnalyze = analyzeRewordingCost(existing);
  const viaCompare = await compareRewordingCost(jobs, indexSearch, plainSearch);
  assert.deepEqual(viaCompare, viaAnalyze);

  const multi = viaAnalyze.pairs.find((p) => p.pairId === "multi-acceptable");
  assert.equal(multi.index.outcome, "recovered");
  assert.equal(multi.index.queriesUsed, 2);
  assert.equal(multi.index.eventualHit, true);
  assert.equal(multi.plain.outcome, "first-try-hit");
  assert.equal(multi.plain.queriesUsed, 1);
  assert.equal(multi.plain.eventualHit, true);
  assert.equal(multi.indexNeededExtraQuery, true);
  assert.equal(multi.indexSpentMoreTokensSameOutcome, true);

  const empty = viaAnalyze.pairs.find((p) => p.pairId === "empty-both-fail");
  assert.equal(empty.index.outcome, "remaining-miss");
  assert.equal(empty.index.queriesUsed, 2);
  assert.equal(empty.index.firstTryTokens, 0);
  assert.equal(empty.index.paraphraseTokensAdded, 0);
  assert.equal(empty.index.totalTokens, 0);
  assert.equal(empty.plain.outcome, "remaining-miss");
  assert.equal(empty.plain.queriesUsed, 2);
  assert.equal(empty.plain.firstTryTokens, 0);
  assert.equal(empty.plain.paraphraseTokensAdded, 3);
  assert.equal(empty.plain.totalTokens, 3);
  assert.equal(empty.indexNeededExtraQuery, false);
  assert.equal(empty.indexSpentMoreTokensSameOutcome, false);

  assert.equal(viaAnalyze.totals.index.pairedCount, 2);
  assert.equal(viaAnalyze.totals.index.firstTryHits, 0);
  assert.equal(viaAnalyze.totals.index.recovered, 1);
  assert.equal(viaAnalyze.totals.index.remainingMisses, 1);
  assert.equal(viaAnalyze.totals.index.secondQueriesUsed, 2);
  assert.equal(viaAnalyze.totals.plain.firstTryHits, 1);
  assert.equal(viaAnalyze.totals.plain.recovered, 0);
  assert.equal(viaAnalyze.totals.plain.remainingMisses, 1);
  assert.equal(viaAnalyze.totals.plain.secondQueriesUsed, 1);
});

test("keeps incomplete pairs visible and outside the paired denominator", () => {
  const report = analyzeRewordingCost({
    pairs: [
      {
        pairId: "complete-one",
        acceptableIds: ["a"],
        original: {
          index: { id: "c-o", ids: ["a"], tokens: 4, hit: true },
          plain: { id: "c-o", ids: ["a"], tokens: 4, hit: true },
        },
        paraphrase: {
          index: { id: "c-p", ids: ["b"], tokens: 99, hit: false },
          plain: { id: "c-p", ids: ["b"], tokens: 99, hit: false },
        },
      },
      {
        pairId: "missing-paraphrase",
        acceptableIds: ["a"],
        original: {
          index: { id: "mp-o", ids: ["b"], tokens: 50, hit: false },
          plain: { id: "mp-o", ids: ["b"], tokens: 50, hit: false },
        },
      },
      {
        pairId: "missing-original",
        acceptableIds: ["a"],
        paraphrase: {
          index: { id: "mo-p", ids: ["a"], tokens: 60, hit: true },
          plain: { id: "mo-p", ids: ["a"], tokens: 60, hit: true },
        },
      },
      {
        pairId: "missing-both",
        acceptableIds: ["a"],
      },
    ],
    missingPartners: [
      { pairId: "missing-paraphrase", missing: "paraphrase" },
      { pairId: "missing-original", missing: "original" },
    ],
    totals: {
      pairs: 1,
      missingPartners: 2,
      indexTokenDelta: 95,
      plainTokenDelta: 95,
      indexRegressions: 1,
      plainRegressions: 1,
    },
  });

  assert.equal(report.pairedCount, 1);
  assert.equal(report.incompleteCount, 3);
  assert.deepEqual(report.incompletePairs, [
    { pairId: "missing-paraphrase", missing: "paraphrase" },
    { pairId: "missing-original", missing: "original" },
    { pairId: "missing-both", missing: "both" },
  ]);
  assert.equal(report.totals.index.pairedCount, 1);
  assert.equal(report.totals.index.firstTryHits, 1);
  assert.equal(report.totals.index.recovered, 0);
  assert.equal(report.totals.index.remainingMisses, 0);
  assert.equal(report.totals.index.totalTokens, 4);
  assert.equal(report.totals.plain.totalTokens, 4);

  const md = rewordingCostMarkdown(report);
  assert.match(md, /HOLD pending #186, #83/);
  assert.match(md, /missing-paraphrase.*paraphrase/);
  assert.match(md, /missing-original.*original/);
  assert.match(md, /missing-both.*both/);
  assert.match(md, /Paired denominator: 1/);
});

test("markdown escapes special characters and highlights index penalties", () => {
  const report = analyzeRewordingCost({
    pairs: [
      {
        pairId: "pair|with\nbreak",
        acceptableIds: ["x"],
        original: {
          index: { id: "o", ids: [], tokens: 10, hit: false },
          plain: { id: "o", ids: ["x"], tokens: 5, hit: true },
        },
        paraphrase: {
          index: { id: "p", ids: ["x"], tokens: 8, hit: true },
          plain: { id: "p", ids: [], tokens: 1, hit: false },
        },
      },
    ],
    missingPartners: [],
    totals: {
      pairs: 1,
      missingPartners: 0,
      indexTokenDelta: -2,
      plainTokenDelta: -4,
      indexRegressions: 0,
      plainRegressions: 1,
    },
  });

  const md = rewordingCostMarkdown(report);
  assert.match(md, /pair\\\|with break/);
  assert.match(md, /extra query/);
  assert.match(md, /more tokens \(same outcome\)/);
  assert.doesNotMatch(md, /pair\|with\nbreak/);
});

test("rejects malformed reports and invalid pair records", () => {
  assert.throws(() => analyzeRewordingCost(null), TypeError);
  assert.throws(() => analyzeRewordingCost({ pairs: "nope" }), TypeError);
  assert.throws(
    () =>
      analyzeRewordingCost({
        pairs: [{ pairId: " ", acceptableIds: ["a"] }],
        missingPartners: [],
        totals: {
          pairs: 0,
          missingPartners: 0,
          indexTokenDelta: 0,
          plainTokenDelta: 0,
          indexRegressions: 0,
          plainRegressions: 0,
        },
      }),
    /blank/,
  );
  assert.throws(
    () =>
      analyzeRewordingCost({
        pairs: [
          { pairId: "dup", acceptableIds: ["a"] },
          { pairId: "dup", acceptableIds: ["a"] },
        ],
        missingPartners: [],
        totals: {
          pairs: 0,
          missingPartners: 0,
          indexTokenDelta: 0,
          plainTokenDelta: 0,
          indexRegressions: 0,
          plainRegressions: 0,
        },
      }),
    /repeated pairId/,
  );
  assert.throws(
    () =>
      analyzeRewordingCost({
        pairs: [{ pairId: "empty-ids", acceptableIds: [] }],
        missingPartners: [],
        totals: {
          pairs: 0,
          missingPartners: 0,
          indexTokenDelta: 0,
          plainTokenDelta: 0,
          indexRegressions: 0,
          plainRegressions: 0,
        },
      }),
    /empty acceptableIds/,
  );
  assert.throws(
    () =>
      analyzeRewordingCost({
        pairs: [
          {
            pairId: "bad-tokens",
            acceptableIds: ["a"],
            original: {
              index: { id: "o", ids: ["a"], tokens: -1, hit: true },
              plain: { id: "o", ids: ["a"], tokens: 1, hit: true },
            },
            paraphrase: {
              index: { id: "p", ids: ["a"], tokens: 1, hit: true },
              plain: { id: "p", ids: ["a"], tokens: 1, hit: true },
            },
          },
        ],
        missingPartners: [],
        totals: {
          pairs: 1,
          missingPartners: 0,
          indexTokenDelta: 0,
          plainTokenDelta: 0,
          indexRegressions: 0,
          plainRegressions: 0,
        },
      }),
    /non-negative/,
  );
});
