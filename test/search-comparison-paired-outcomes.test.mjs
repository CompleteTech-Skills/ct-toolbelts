import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearches,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import {
  pairedSearchOutcomes,
  pairedOutcomesMarkdown,
} from "../experiments/search-comparison-paired-outcomes.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const zero = { jobs: 0, hitDelta: 0, estimatedTokenDelta: 0 };

test("empty results have no omissions", () => {
  const empty = { baseline: zero, omissions: [] };
  assert.deepEqual(pairedSearchOutcomes([]), {
    all: empty,
    same: empty,
    different: empty,
  });
});

const loss = {
  id: "miss",
  wording: "same",
  index: { hit: false, tokens: 1 },
  plain: { hit: true, tokens: 4 },
  worse: true,
};

test("omitting the only job leaves no evidence for a tie", () => {
  const report = pairedSearchOutcomes([loss]);
  assert.deepEqual(report.all, report.same);
  assert.deepEqual(report.different, { baseline: zero, omissions: [] });
  assert.deepEqual(report.all.baseline, {
    jobs: 1,
    hitDelta: -1,
    estimatedTokenDelta: -3,
  });
  assert.deepEqual(report.all.omissions, [
    {
      omitted: loss,
      remaining: zero,
      hitChange: "no jobs",
      tokenChange: "no jobs",
    },
  ]);
});

test("both hits and both misses preserve existing ties", () => {
  const jobs = [true, false].map((hit) => ({
    id: hit ? "both" : "neither",
    wording: "same",
    index: { hit, tokens: 2 },
    plain: { hit, tokens: 2 },
    worse: false,
  }));
  const { all } = pairedSearchOutcomes(jobs);
  assert.deepEqual(all.baseline, { ...zero, jobs: 2 });
  assert.deepEqual(
    all.omissions,
    jobs.map((omitted) => ({
      omitted,
      remaining: { ...zero, jobs: 1 },
      hitChange: "unchanged",
      tokenChange: "unchanged",
    })),
  );
});

test("a decisive hit costs more tokens, and omitting it reverses the token difference", async () => {
  const jobs = ["decisive", "savings"].map((id) => ({
    id,
    query: id,
    rightIds: ["right"],
    wording: "different",
  }));
  const fifth = ["a", "b", "c", "d", "right"];
  const { jobs: results } = await compareSearches(
    jobs,
    async (query) =>
      query === "decisive"
        ? { ids: fifth, text: "x".repeat(20) }
        : { ids: [], text: "" },
    async (query) =>
      query === "decisive"
        ? { ids: ["other", ...fifth], text: "x" }
        : { ids: ["other"], text: "xxxxx" },
  );
  const report = pairedSearchOutcomes(results);
  assert.deepEqual(report.all, report.different);
  assert.deepEqual(report.all.baseline, {
    jobs: 2,
    hitDelta: 1,
    estimatedTokenDelta: 2,
  });
  assert.deepEqual(report.all.omissions, [
    {
      omitted: results[0],
      remaining: { jobs: 1, hitDelta: 0, estimatedTokenDelta: -2 },
      hitChange: "became tied",
      tokenChange: "reversed",
    },
    {
      omitted: results[1],
      remaining: { jobs: 1, hitDelta: 1, estimatedTokenDelta: 4 },
      hitChange: "unchanged",
      tokenChange: "unchanged",
    },
  ]);
});

test("cancelling results retain hit and cost regressions and separate wording effects", () => {
  const win = {
    id: "win",
    wording: "different",
    index: loss.plain,
    plain: loss.index,
    worse: false,
  };
  const cost = {
    id: "cost|more\r\nhere",
    wording: "same",
    index: { hit: true, tokens: 7 },
    plain: loss.plain,
    worse: true,
  };
  const jobs = [loss, win, cost];
  const before = structuredClone(jobs);
  const report = pairedSearchOutcomes(jobs);
  assert.deepEqual(jobs, before);
  assert.deepEqual(
    report.all.omissions.map((row) => row.omitted),
    before,
  );
  assert.deepEqual(report.all.baseline, {
    jobs: 3,
    hitDelta: 0,
    estimatedTokenDelta: 3,
  });
  assert.deepEqual(
    report.all.omissions.map((row) => [row.hitChange, row.tokenChange]),
    [
      ["untied", "unchanged"],
      ["untied", "became tied"],
      ["unchanged", "became tied"],
    ],
  );
  assert.deepEqual(report.same.baseline, {
    jobs: 2,
    hitDelta: -1,
    estimatedTokenDelta: 0,
  });
  assert.deepEqual(
    report.same.omissions.map((row) => [
      row.omitted.id,
      row.hitChange,
      row.tokenChange,
    ]),
    [
      ["miss", "became tied", "untied"],
      [cost.id, "unchanged", "untied"],
    ],
  );
  assert.equal(report.different.omissions[0].hitChange, "no jobs");
  const markdown = pairedOutcomesMarkdown(report);
  assert.match(markdown, /index minus plain/i);
  assert.ok(
    markdown.includes(
      "| miss | same | plain hit, index missed | 2 | +1 | untied | +6 | unchanged |",
    ),
  );
  assert.ok(
    markdown.includes(
      "| cost\\|more here | same | more tokens | 2 | 0 | unchanged | 0 | became tied |",
    ),
  );
});

const samples = SEARCH_CHOICE_SAMPLES.filter(
  (sample) => sample.expectedIntent !== "no-search",
).map((sample) => ({
  id: sample.id,
  query: sample.query.text,
  rightIds: sample.acceptableResultIds,
  wording: sample.wording === "literal" ? "same" : "different",
}));

const plain = plainTextSearch(SYNTHETIC_INDEX_ENTRIES);
async function index(text) {
  const { result } = startLocalQuery(
    { all: () => SYNTHETIC_INDEX_ENTRIES },
    { text, limit: 5 },
  );
  return {
    ids: result.hits.map((hit) => hit.id),
    text: result.hits.map((hit) => hit.line).join("\n"),
  };
}

test("no single shared sample changes the hit tie or the extra cost of the index", async () => {
  const comparison = await compareSearches(samples, index, plain);
  const report = pairedSearchOutcomes(comparison.jobs);
  for (const [group, jobs, estimatedTokenDelta, min, max] of [
    [report.all, 21, 839, 764, 825],
    [report.same, 14, 477, 404, 463],
    [report.different, 7, 362, 287, 348],
  ]) {
    assert.deepEqual(group.baseline, {
      jobs,
      hitDelta: 0,
      estimatedTokenDelta,
    });
    assert.equal(group.omissions.length, jobs);
    const costs = group.omissions.map(({ omitted, remaining }) => {
      assert.equal(omitted.worse, true);
      assert.equal(remaining.hitDelta, 0);
      return remaining.estimatedTokenDelta;
    });
    assert.equal(Math.min(...costs), min);
    assert.equal(Math.max(...costs), max);
  }
});

test("each omission matches a fresh comparison on the remaining fixture jobs", async () => {
  const jobs = [
    ...samples.slice(0, 4),
    {
      id: "conventions",
      wording: "different",
      query: "conventions",
      rightIds: ["skill:team-commit-format", "skill:team-pr-checklist"],
    },
  ];
  const comparison = await compareSearches(jobs, index, plain);
  const report = pairedSearchOutcomes(comparison.jobs);
  assert.equal(report.all.baseline.hitDelta, 1);
  for (const [group, { baseline, omissions }] of Object.entries(report)) {
    const subset = jobs.filter(
      (job) => group === "all" || job.wording === group,
    );
    assert.deepEqual(
      omissions.map((row) => row.omitted.id),
      subset.map((job) => job.id),
    );
    for (const { omitted, remaining } of [
      { omitted: null, remaining: baseline },
      ...omissions,
    ]) {
      const kept = subset.filter((job) => job.id !== omitted?.id);
      const { totals } = await compareSearches(kept, index, plain);
      assert.deepEqual(remaining, {
        jobs: totals.jobs,
        hitDelta: totals.indexHits - totals.plainHits,
        estimatedTokenDelta: totals.indexTokens - totals.plainTokens,
      });
    }
  }
});
