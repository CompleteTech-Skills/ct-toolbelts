import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const MAX_RESULTS = 5;

function makeJobs(samples) {
  return samples
    .filter((sample) => sample.expectedIntent !== "no-search")
    .map((sample) => ({
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      wording: sample.wording === "literal" ? "same" : "different",
    }));
}

function makeCorpus(entries) {
  return entries.map((entry) => structuredClone(entry));
}

function localSearch(entries) {
  return async (query) => {
    const session = startLocalQuery(
      { all: () => makeCorpus(entries) },
      { text: query, limit: MAX_RESULTS },
    );
    return {
      ids: session.result.hits.map((hit) => hit.id),
      text: session.result.hits.map((hit) => hit.line).join("\n"),
    };
  };
}

function firstCorrectRank(session, rightIds) {
  const acceptable = new Set(rightIds);
  let page = session.result;
  let rank = 0;

  while (page !== undefined) {
    for (const hit of page.hits) {
      rank += 1;
      if (acceptable.has(hit.id)) return rank;
    }
    page = session.nextPage(page);
  }

  return null;
}

function controlEntry(id) {
  return {
    id,
    name: `Needle item ${id}`,
    description: "Synthetic cutoff control.",
    version: "1.0.0",
    kind: { value: "skill", origin: "stated" },
    category: { value: "testing-and-quality", origin: "stated" },
    tasks: { value: [{ verb: "find", object: "needle" }], origin: "stated" },
    useCases: { value: ["needle lookup"], origin: "worked-out" },
    private: false,
    mayBeSaved: true,
  };
}

function diagnoseControl(rightId) {
  const entries = Array.from({ length: 6 }, (_, index) =>
    controlEntry(`control:${String(index + 1).padStart(2, "0")}`),
  );
  const session = startLocalQuery(
    { all: () => entries },
    { text: "needle", limit: MAX_RESULTS },
  );
  const topFive = session.result.hits;
  return {
    firstCorrectRank: firstCorrectRank(session, [rightId]),
    topFiveHit: topFive.some((hit) => hit.id === rightId),
    originalShortListTokens: estimateItemSize(
      topFive.map((hit) => hit.line).join("\n"),
    ),
  };
}

test("diagnoses index misses past the top-five cutoff without changing comparison scoring", async (t) => {
  const jobs = makeJobs(SEARCH_CHOICE_SAMPLES);
  const indexEntries = makeCorpus(SYNTHETIC_INDEX_ENTRIES);
  const baseline = await compareSearches(
    jobs,
    localSearch(indexEntries),
    plainTextSearch(makeCorpus(SYNTHETIC_INDEX_ENTRIES)),
  );

  assert.deepEqual(baseline.totals, {
    jobs: 21,
    indexHits: 21,
    plainHits: 21,
    indexTokens: 2617,
    plainTokens: 1778,
  });

  const indexMisses = [];
  for (const job of jobs) {
    const session = startLocalQuery(
      { all: () => makeCorpus(indexEntries) },
      { text: job.query, limit: MAX_RESULTS },
    );
    const topFiveHit = session.result.hits.some((hit) =>
      job.rightIds.includes(hit.id),
    );
    if (topFiveHit) continue;

    const rank = firstCorrectRank(session, job.rightIds);
    const officialResult = baseline.jobs.find((result) => result.id === job.id);
    assert.ok(officialResult);
    indexMisses.push({
      id: job.id,
      firstCorrectRank: rank,
      diagnosis: rank === null ? "absent" : "ranked-lower",
      topFiveHit: officialResult.index.hit,
      originalShortListTokens: officialResult.index.tokens,
      regression: officialResult.plain.hit && !officialResult.index.hit,
    });
  }

  const rankFive = diagnoseControl("control:05");
  const rankSix = diagnoseControl("control:06");
  const noMatch = diagnoseControl("control:missing");
  assert.deepEqual(rankFive, {
    firstCorrectRank: 5,
    topFiveHit: true,
    originalShortListTokens: rankFive.originalShortListTokens,
  });
  assert.equal(rankSix.firstCorrectRank, 6);
  assert.equal(rankSix.topFiveHit, false);
  assert.equal(noMatch.firstCorrectRank, null);
  assert.equal(noMatch.topFiveHit, false);

  const diagnostic = {
    scope: "offline synthetic corpus; no live-source quality estimate",
    baselineTotals: baseline.totals,
    indexMisses,
    regressions: indexMisses
      .filter((miss) => miss.regression)
      .map((miss) => miss.id),
    syntheticControls: { rankFive, rankSix, noMatch },
  };
  t.diagnostic(JSON.stringify(diagnostic));
});
