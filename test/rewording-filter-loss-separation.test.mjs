import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  comparePairedSearches,
  pairedSearchReportMarkdown,
} from "../packages/core/src/paired-search-report.ts";
import { compareFilterPenalty } from "../packages/core/src/search-comparison-filter-penalty.ts";
import {
  analyzeRewordingCost,
  rewordingCostMarkdown,
} from "../packages/core/src/search-comparison-rewording-cost.ts";

function makeEntry({ id, name, description, kind = "skill", category }) {
  return {
    id,
    name,
    description,
    kind: { value: kind, origin: "stated" },
    ...(category === undefined
      ? {}
      : { category: { value: category, origin: "stated" } }),
    sources: { value: [`https://example.test/${id}`], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function buildCorpus() {
  return [
    makeEntry({
      id: "skill:ledger-reconcile",
      name: "Ledger Reconcile",
      description: "Match bank ledger rows and balance totals before close.",
    }),
    makeEntry({
      id: "skill:finance-audit-1",
      name: "Finance Audit One",
      description: "Review invoice budget forecast and close monthly books.",
    }),
    makeEntry({
      id: "skill:finance-audit-2",
      name: "Finance Audit Two",
      description: "Review invoice budget forecast and close monthly books.",
    }),
    makeEntry({
      id: "skill:finance-audit-3",
      name: "Finance Audit Three",
      description: "Review invoice budget forecast and close monthly books.",
    }),
    makeEntry({
      id: "skill:finance-audit-4",
      name: "Finance Audit Four",
      description: "Review invoice budget forecast and close monthly books.",
    }),
    makeEntry({
      id: "skill:finance-audit-5",
      name: "Finance Audit Five",
      description: "Review invoice budget forecast and close monthly books.",
    }),
    makeEntry({
      id: "skill:release-guide",
      name: "Release Guide",
      description:
        "Write clear article prose for software release announcements.",
    }),
    makeEntry({
      id: "belt:site-check",
      name: "Site Check",
      description: "Check website links and images before launch.",
      kind: "belt",
      category: "testing-and-quality",
    }),
  ];
}

function makeIndexSearch(entries, { filters, limit = 5 } = {}) {
  return async (query) => {
    const session = startLocalQuery(
      { all: () => structuredClone(entries) },
      {
        text: query,
        ...(filters === undefined ? {} : { filters }),
        limit,
      },
    );
    const hits = session.result.hits;
    return {
      ids: hits.map((hit) => hit.id),
      text: hits
        .slice(0, 5)
        .map((hit) => hit.line)
        .join("\n"),
    };
  };
}

test("separates wording-only rank drop from inferred-category filter loss across matched pairs", async () => {
  const entries = buildCorpus();
  const plain = plainTextSearch(entries);
  const indexUnfilteredTop5 = makeIndexSearch(entries, { limit: 5 });
  const indexUnfilteredAll = makeIndexSearch(entries, { limit: 50 });

  // Verify the inferred category on skill:release-guide is worked out, not stated.
  const inferredSession = startLocalQuery(
    { all: () => structuredClone(entries) },
    { text: "software release guide" },
  );
  assert.deepEqual(inferredSession.details("skill:release-guide")?.category, {
    value: "writing-and-content",
    origin: "worked-out",
  });

  // Confirm skill:ledger-reconcile is present at rank 6 under the paraphrase query.
  const paraphraseRanks = await indexUnfilteredAll(
    "audit finance invoice budget close",
  );
  assert.equal(paraphraseRanks.ids.indexOf("skill:ledger-reconcile"), 5);

  const pairedJobs = [
    {
      id: "wording-below-fifth-o",
      pairId: "wording-below-fifth",
      wording: "original",
      query: "reconcile ledger balance",
      acceptableIds: ["skill:ledger-reconcile"],
    },
    {
      id: "wording-below-fifth-p",
      pairId: "wording-below-fifth",
      wording: "paraphrase",
      query: "audit finance invoice budget close",
      acceptableIds: ["skill:ledger-reconcile"],
    },
    {
      id: "wording-recovery-o",
      pairId: "wording-recovery",
      wording: "original",
      query: "audit finance invoice budget close",
      acceptableIds: ["skill:ledger-reconcile"],
    },
    {
      id: "wording-recovery-p",
      pairId: "wording-recovery",
      wording: "paraphrase",
      query: "reconcile ledger balance",
      acceptableIds: ["skill:ledger-reconcile"],
    },
    {
      id: "inferred-category-o",
      pairId: "inferred-category",
      wording: "original",
      query: "release guide announcements",
      acceptableIds: ["skill:release-guide"],
    },
    {
      id: "inferred-category-p",
      pairId: "inferred-category",
      wording: "paraphrase",
      query: "software release guide",
      acceptableIds: ["skill:release-guide"],
    },
    {
      id: "control-o",
      pairId: "control",
      wording: "original",
      query: "check website links",
      acceptableIds: ["belt:site-check"],
    },
    {
      id: "control-p",
      pairId: "control",
      wording: "paraphrase",
      query: "inspect links before launch",
      acceptableIds: ["belt:site-check"],
    },
  ];

  // 1. Measure wording-only effects with comparePairedSearches + analyzeRewordingCost.
  const pairedReport = await comparePairedSearches(
    pairedJobs,
    indexUnfilteredTop5,
    plain,
  );
  const rewordingReport = analyzeRewordingCost(pairedReport);

  assert.equal(pairedReport.totals.pairs, 4);
  assert.equal(pairedReport.totals.missingPartners, 0);
  // wording-below-fifth drops from top 5 on paraphrase in both index and plain.
  assert.equal(pairedReport.totals.indexRegressions, 1);
  assert.equal(pairedReport.totals.plainRegressions, 1);

  const byPair = new Map(
    rewordingReport.pairs.map((pair) => [pair.pairId, pair]),
  );

  // Hand-checked wording-below-fifth: original hits rank 1 in both searches; paraphrase pushes to rank 6.
  const wordingDrop = byPair.get("wording-below-fifth");
  assert.ok(wordingDrop);
  assert.equal(wordingDrop.index.outcome, "first-try-hit");
  assert.equal(wordingDrop.plain.outcome, "first-try-hit");
  const pairedDrop = pairedReport.pairs.find(
    (p) => p.pairId === "wording-below-fifth",
  );
  assert.deepEqual(pairedDrop?.original?.index.ids, ["skill:ledger-reconcile"]);
  assert.equal(pairedDrop?.original?.index.hit, true);
  assert.equal(
    pairedDrop?.paraphrase?.index.ids.includes("skill:ledger-reconcile"),
    false,
  );
  assert.equal(pairedDrop?.paraphrase?.index.hit, false);
  assert.equal(
    pairedDrop?.paraphrase?.plain.ids.includes("skill:ledger-reconcile"),
    false,
  );
  assert.equal(pairedDrop?.paraphrase?.plain.hit, false);

  // Hand-checked wording-recovery: first try misses (rank 6), second try recovers (rank 1).
  const wordingRecovery = byPair.get("wording-recovery");
  assert.ok(wordingRecovery);
  assert.equal(wordingRecovery.index.outcome, "recovered");
  assert.equal(wordingRecovery.index.queriesUsed, 2);
  assert.equal(wordingRecovery.index.secondQueryNeeded, true);
  assert.equal(wordingRecovery.plain.outcome, "recovered");
  assert.equal(wordingRecovery.plain.queriesUsed, 2);
  assert.equal(wordingRecovery.plain.secondQueryNeeded, true);

  // Hand-checked inferred-category (unfiltered): wording alone does NOT lose it.
  const inferredUnfiltered = byPair.get("inferred-category");
  assert.ok(inferredUnfiltered);
  assert.equal(inferredUnfiltered.index.outcome, "first-try-hit");
  assert.equal(inferredUnfiltered.plain.outcome, "first-try-hit");

  // Hand-checked control: both searches hit on both wordings.
  const controlPair = byPair.get("control");
  assert.ok(controlPair);
  assert.equal(controlPair.index.outcome, "first-try-hit");
  assert.equal(controlPair.index.queriesUsed, 1);
  assert.equal(controlPair.plain.outcome, "first-try-hit");
  assert.equal(controlPair.plain.queriesUsed, 1);

  // Verify paired totals match the sum of hand-checked per-pair token estimates.
  const expectedIndexTokens = await (async () => {
    const oDrop = await indexUnfilteredTop5("reconcile ledger balance");
    const oRec = await indexUnfilteredTop5(
      "audit finance invoice budget close",
    );
    const pRec = await indexUnfilteredTop5("reconcile ledger balance");
    const oInf = await indexUnfilteredTop5("release guide announcements");
    const oCtrl = await indexUnfilteredTop5("check website links");
    return (
      estimateItemSize(oDrop.text) +
      estimateItemSize(oRec.text) +
      estimateItemSize(pRec.text) +
      estimateItemSize(oInf.text) +
      estimateItemSize(oCtrl.text)
    );
  })();
  const expectedPlainTokens = await (async () => {
    const oDrop = await plain("reconcile ledger balance");
    const oRec = await plain("audit finance invoice budget close");
    const pRec = await plain("reconcile ledger balance");
    const oInf = await plain("release guide announcements");
    const oCtrl = await plain("check website links");
    return (
      estimateItemSize(oDrop.text) +
      estimateItemSize(oRec.text) +
      estimateItemSize(pRec.text) +
      estimateItemSize(oInf.text) +
      estimateItemSize(oCtrl.text)
    );
  })();

  assert.deepEqual(rewordingReport.totals.index, {
    pairedCount: 4,
    firstTryHits: 3,
    recovered: 1,
    remainingMisses: 0,
    eventualHits: 4,
    queriesUsed: 5,
    secondQueriesUsed: 1,
    firstTryTokens:
      expectedIndexTokens - wordingRecovery.index.paraphraseTokensAdded,
    paraphraseTokensAdded: wordingRecovery.index.paraphraseTokensAdded,
    totalTokens: expectedIndexTokens,
  });
  assert.deepEqual(rewordingReport.totals.plain, {
    pairedCount: 4,
    firstTryHits: 3,
    recovered: 1,
    remainingMisses: 0,
    eventualHits: 4,
    queriesUsed: 5,
    secondQueriesUsed: 1,
    firstTryTokens:
      expectedPlainTokens - wordingRecovery.plain.paraphraseTokensAdded,
    paraphraseTokensAdded: wordingRecovery.plain.paraphraseTokensAdded,
    totalTokens: expectedPlainTokens,
  });

  // 2. Measure filter-only effects with compareFilterPenalty on the same matched jobs.
  const filterJobs = [
    {
      id: "wording-below-fifth-o",
      query: "reconcile ledger balance",
      rightIds: ["skill:ledger-reconcile"],
    },
    {
      id: "wording-below-fifth-p",
      query: "audit finance invoice budget close",
      rightIds: ["skill:ledger-reconcile"],
    },
    {
      id: "inferred-category-o",
      query: "release guide announcements",
      rightIds: ["skill:release-guide"],
    },
    {
      id: "inferred-category-p",
      query: "software release guide",
      rightIds: ["skill:release-guide"],
      filter: { category: "software-development" },
    },
    {
      id: "control-o",
      query: "check website links",
      rightIds: ["belt:site-check"],
      filter: { category: "testing-and-quality" },
    },
    {
      id: "control-p",
      query: "inspect links before launch",
      rightIds: ["belt:site-check"],
      filter: { category: "testing-and-quality" },
    },
  ];

  const filterReport = await compareFilterPenalty(
    filterJobs,
    async (job) => plain(job.query),
    async (job) => indexUnfilteredTop5(job.query),
    async (job) =>
      makeIndexSearch(entries, { filters: job.filter, limit: 50 })(job.query),
  );

  const filterById = new Map(filterReport.jobs.map((job) => [job.id, job]));

  // Wording-only jobs carry no filter penalty.
  assert.equal(filterById.get("wording-below-fifth-o")?.outcome, "no-filter");
  assert.equal(filterById.get("wording-below-fifth-p")?.outcome, "no-filter");
  assert.equal(filterById.get("wording-below-fifth-p")?.unfiltered.hit, false);

  // Inferred category hides skill:release-guide only after rewording.
  assert.equal(filterById.get("inferred-category-o")?.outcome, "no-filter");
  assert.equal(filterById.get("inferred-category-o")?.unfiltered.hit, true);
  assert.equal(filterById.get("inferred-category-p")?.unfiltered.hit, true);
  assert.equal(filterById.get("inferred-category-p")?.filtered.hit, false);
  assert.equal(filterById.get("inferred-category-p")?.outcome, "complete-loss");
  assert.deepEqual(filterReport.affectedJobIds, ["inferred-category-p"]);

  // Confirm hidden metadata explicitly records the category filter.
  const filteredSession = startLocalQuery(
    { all: () => structuredClone(entries) },
    {
      text: "software release guide",
      filters: { category: "software-development" },
    },
  );
  assert.ok(
    filteredSession.result.hidden.best.some(
      (item) =>
        item.id === "skill:release-guide" && item.hiddenBy.includes("category"),
    ),
  );

  // Control succeeds across baseline, unfiltered, and filtered on both wordings.
  for (const id of ["control-o", "control-p"]) {
    const row = filterById.get(id);
    assert.equal(row?.outcome, "unchanged");
    assert.equal(row?.baseline.hit, true);
    assert.equal(row?.unfiltered.hit, true);
    assert.equal(row?.filtered.hit, true);
  }

  assert.equal(filterReport.totals.jobs, 6);
  assert.equal(filterReport.totals["no-filter"], 3);
  assert.equal(filterReport.totals["complete-loss"], 1);
  assert.equal(filterReport.totals["below-fifth"], 0);
  assert.equal(filterReport.totals.unchanged, 2);

  // 3. Reports preserve regressions and the HOLD marker.
  const pairedMd = pairedSearchReportMarkdown(pairedReport);
  assert.match(pairedMd, /Individual index hit regressions: 1/);
  assert.match(pairedMd, /Individual plain hit regressions: 1/);
  assert.match(pairedMd, /wording-below-fifth \| index \|.*\| lost \|/);

  const rewordingMd = rewordingCostMarkdown(rewordingReport);
  assert.match(rewordingMd, /HOLD pending #186, #83/);
  assert.match(rewordingMd, /wording-recovery.*\| recovered \| 2 \|/);
  assert.match(rewordingMd, /Paired denominator: 4/);
});
