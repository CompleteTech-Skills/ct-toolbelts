import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearchAnswerOverlap,
  searchAnswerOverlapMarkdown,
} from "../experiments/search-comparison-answer-overlap.ts";

function answer(ids, text = ids.join(" ")) {
  return { ids, text };
}

test("classifies shared right IDs and distinct correct alternatives in top five", async () => {
  const report = await compareSearchAnswerOverlap(
    [
      {
        id: "shared",
        query: "shared",
        rightIds: ["a", "b", "a"],
        wording: "same",
      },
      {
        id: "alternatives",
        query: "alternatives",
        rightIds: ["a", "b"],
        wording: "different",
      },
    ],
    async (query) => answer(query === "shared" ? ["x", "a", "a"] : ["b", "x"]),
    async (query) => answer(query === "shared" ? ["a", "b"] : ["a", "x"]),
  );

  assert.deepEqual(
    report.jobs.map(({ relation, sharedRightIds }) => ({
      relation,
      sharedRightIds,
    })),
    [
      { relation: "shared-right-id", sharedRightIds: ["a"] },
      { relation: "different-right-ids", sharedRightIds: [] },
    ],
  );
  assert.deepEqual(report.comparison.totals, {
    jobs: 2,
    indexHits: 2,
    plainHits: 2,
    indexTokens: 3,
    plainTokens: 2,
  });
});

test("overlap below rank five does not count, and retains one-sided wins and misses", async () => {
  const rightAtSix = ["x1", "x2", "x3", "x4", "x5", "right"];
  const report = await compareSearchAnswerOverlap(
    [
      { id: "rank-six", query: "six", rightIds: ["right"], wording: "same" },
      {
        id: "plain-win",
        query: "plain",
        rightIds: ["right"],
        wording: "different",
      },
      { id: "miss", query: "miss", rightIds: ["right"], wording: "same" },
    ],
    async (query) => answer(query === "six" ? rightAtSix : []),
    async (query) => answer(query === "plain" ? ["right"] : []),
  );

  assert.deepEqual(
    report.jobs.map(({ id, relation }) => ({ id, relation })),
    [
      { id: "rank-six", relation: "both-miss" },
      { id: "plain-win", relation: "plain-only" },
      { id: "miss", relation: "both-miss" },
    ],
  );
  assert.deepEqual(report.comparison.totals, {
    jobs: 3,
    indexHits: 0,
    plainHits: 1,
    indexTokens: 5,
    plainTokens: 2,
  });
  assert.equal(report.jobs[1].worse, true);
});

test("fixture report is deterministic and reconciles every legacy comparison field", async () => {
  const { buildSearchAnswerOverlapReport, searchAnswerOverlapMarkdown } =
    await import("../experiments/search-comparison-answer-overlap.ts");
  const report = await buildSearchAnswerOverlapReport();
  const repeated = await buildSearchAnswerOverlapReport();

  assert.equal(
    searchAnswerOverlapMarkdown(report),
    searchAnswerOverlapMarkdown(repeated),
  );
  assert.equal(report.jobs.length, 21);
  assert.deepEqual(report.totals, report.comparison.totals);
  assert.deepEqual(
    report.jobs.map(({ id, wording, index, plain, worse }) => ({
      id,
      wording,
      index,
      plain,
      worse,
    })),
    report.comparison.jobs,
  );
  assert.match(
    searchAnswerOverlapMarkdown(report),
    /Held pending #186 and #83/,
  );
  assert.match(searchAnswerOverlapMarkdown(report), /different-right-ids/);
});
