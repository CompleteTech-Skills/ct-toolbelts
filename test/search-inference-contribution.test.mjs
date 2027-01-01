import assert from "node:assert/strict";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const FIRST_FIVE = 5;
const INFERENCE_FIELDS = ["tasks", "category", "useCases"];

function eligibleJobs() {
  return SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample) => ({
    id: sample.id,
    query: sample.query.text,
    acceptableIds: [...sample.acceptableResultIds],
  }));
}

function stripWorkedOutFields(entries) {
  return entries.map((entry) => {
    const copy = structuredClone(entry);
    for (const field of INFERENCE_FIELDS) {
      if (copy[field]?.origin === "worked-out") delete copy[field];
    }
    return copy;
  });
}

function search(entries, query) {
  const result = searchIndex(entries, { text: query, limit: FIRST_FIVE });
  return {
    ids: result.hits.map((hit) => hit.id),
    text: result.hits.map((hit) => hit.line).join("\n"),
  };
}

function hasAnswer(answer, acceptableIds) {
  const accepted = new Set(acceptableIds);
  return answer.ids.slice(0, FIRST_FIVE).some((id) => accepted.has(id));
}

function compareQuality(full, stripped) {
  if (full.hit !== stripped.hit) return full.hit ? "gain" : "loss";
  if (full.tokens === stripped.tokens) return "tie";
  return full.tokens < stripped.tokens ? "gain" : "loss";
}

function compareFirstFive(full, stripped) {
  if (full.hit === stripped.hit) return "tie";
  return full.hit ? "gain" : "loss";
}

async function runComparison(jobs, corpus, plainBaseline) {
  const strippedCorpus = stripWorkedOutFields(corpus);
  return Promise.all(
    jobs.map(async (job) => {
      const fullAnswer = search(corpus, job.query);
      const strippedAnswer = search(strippedCorpus, job.query);
      const plainAnswer = await plainBaseline(job.query);
      const full = {
        hit: hasAnswer(fullAnswer, job.acceptableIds),
        tokens: estimateItemSize(fullAnswer.text),
      };
      const stripped = {
        hit: hasAnswer(strippedAnswer, job.acceptableIds),
        tokens: estimateItemSize(strippedAnswer.text),
      };
      return {
        id: job.id,
        full,
        stripped,
        tokenDelta: full.tokens - stripped.tokens,
        plain: {
          hit: hasAnswer(plainAnswer, job.acceptableIds),
          tokens: estimateItemSize(plainAnswer.text),
        },
        firstFiveOutcome: compareFirstFive(full, stripped),
        outcome: compareQuality(full, stripped),
      };
    }),
  );
}

function summarize(rows) {
  return Object.fromEntries(
    ["gain", "loss", "tie"].map((outcome) => [
      outcome,
      rows.filter((row) => row.outcome === outcome).length,
    ]),
  );
}

test("worked-out fields' offline first-five contribution is isolated from the fixed plain-text baseline", async () => {
  const jobs = eligibleJobs();
  const corpus = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const plainCorpus = structuredClone(corpus);
  const plainSearch = plainTextSearch(plainCorpus);

  const firstRun = await runComparison(jobs, corpus, plainSearch);
  const secondRun = await runComparison(eligibleJobs(), corpus, plainSearch);

  assert.equal(jobs.length, 21);
  assert.deepEqual(
    jobs.map((job) => job.id),
    eligibleJobs().map((job) => job.id),
    "eligible known-answer jobs stay identical across runs",
  );
  assert.deepEqual(
    firstRun.map((row) => row.plain),
    secondRun.map((row) => row.plain),
    "the fixed plain-text baseline stays stable across runs",
  );
  assert.deepEqual(
    firstRun,
    secondRun,
    "offline diagnostics are deterministic",
  );
  assert.deepEqual(
    corpus,
    SYNTHETIC_INDEX_ENTRIES,
    "source corpus is unchanged",
  );

  const diagnostic = {
    scope:
      "offline synthetic diagnostics; estimated tokens, not measured usage",
    jobs: firstRun.map((row) => ({
      id: row.id,
      outcome: row.outcome,
      fullFirstFiveHit: row.full.hit,
      strippedFirstFiveHit: row.stripped.hit,
      fullEstimatedTokens: row.full.tokens,
      strippedEstimatedTokens: row.stripped.tokens,
      fullMinusStrippedEstimatedTokens: row.tokenDelta,
      firstFiveChange: row.firstFiveOutcome,
      fixedPlainFirstFiveHit: row.plain.hit,
      fixedPlainEstimatedTokens: row.plain.tokens,
    })),
    totals: {
      jobs: firstRun.length,
      overallOutcomes: summarize(firstRun),
      firstFiveOutcomes: Object.fromEntries(
        ["gain", "loss", "tie"].map((outcome) => [
          outcome,
          firstRun.filter((row) => row.firstFiveOutcome === outcome).length,
        ]),
      ),
      fullFirstFiveHits: firstRun.filter((row) => row.full.hit).length,
      strippedFirstFiveHits: firstRun.filter((row) => row.stripped.hit).length,
      fixedPlainFirstFiveHits: firstRun.filter((row) => row.plain.hit).length,
      fullEstimatedTokens: firstRun.reduce(
        (sum, row) => sum + row.full.tokens,
        0,
      ),
      strippedEstimatedTokens: firstRun.reduce(
        (sum, row) => sum + row.stripped.tokens,
        0,
      ),
      fixedPlainEstimatedTokens: firstRun.reduce(
        (sum, row) => sum + row.plain.tokens,
        0,
      ),
    },
  };
  console.log(`search inference contribution ${JSON.stringify(diagnostic)}`);
});
