import assert from "node:assert/strict";
import test from "node:test";
import { compareSearches } from "../experiments/index-comparison.ts";
import {
  analyzeMissedJobCosts,
  missedJobCostMarkdown,
} from "../packages/core/src/search-cost-of-missed-jobs.ts";

function emptySummary() {
  return {
    jobs: 0,
    jobIds: [],
    indexTokens: 0,
    plainTokens: 0,
    tokenDelta: 0,
  };
}

function emptyGroup() {
  return {
    all: emptySummary(),
    same: emptySummary(),
    different: emptySummary(),
  };
}

function emptyMissed() {
  return {
    indexMissedJobs: 0,
    indexMissedTokens: 0,
    plainMissedJobs: 0,
    plainMissedTokens: 0,
  };
}

test("empty comparison produces empty groups and reconciled zero totals", () => {
  const report = analyzeMissedJobCosts({
    jobs: [],
    totals: {
      jobs: 0,
      indexHits: 0,
      plainHits: 0,
      indexTokens: 0,
      plainTokens: 0,
    },
  });

  assert.deepEqual(report, {
    groups: {
      bothHit: emptyGroup(),
      indexOnly: emptyGroup(),
      plainOnly: emptyGroup(),
      bothMissed: emptyGroup(),
    },
    plainWins: [],
    missedTokens: {
      all: emptyMissed(),
      same: emptyMissed(),
      different: emptyMissed(),
    },
    totals: {
      jobs: 0,
      indexHits: 0,
      plainHits: 0,
      indexTokens: 0,
      plainTokens: 0,
    },
    reconciled: true,
  });

  const md = missedJobCostMarkdown(report);
  assert.match(md, /## Jobs where plain text wins\n\nNone/);
  assert.match(md, /reconciled: yes/);
});

test("reuses first-five hit criterion from compareSearches and groups by outcome and wording", async () => {
  const jobs = [
    { id: "both-same", query: "both-same", rightIds: ["r"], wording: "same" },
    {
      id: "index-diff",
      query: "index-diff",
      rightIds: ["r"],
      wording: "different",
    },
    {
      id: "plain-same",
      query: "plain-same",
      rightIds: ["r"],
      wording: "same",
    },
    {
      id: "miss-diff",
      query: "miss-diff",
      rightIds: ["r"],
      wording: "different",
    },
  ];

  // estimateItemSize counts ceil(length / 4) for non-empty text, 0 for empty.
  const indexAnswers = {
    "both-same": { ids: ["a", "b", "c", "d", "r"], text: "x".repeat(8) }, // hit at #5, 2 tokens
    "index-diff": { ids: ["r"], text: "x".repeat(20) }, // hit at #1, 5 tokens
    "plain-same": { ids: ["a", "b", "c", "d", "e", "r"], text: "x".repeat(4) }, // miss (#6), 1 token
    "miss-diff": { ids: ["z"], text: "x".repeat(12) }, // miss, 3 tokens
  };
  const plainAnswers = {
    "both-same": { ids: ["r"], text: "x".repeat(12) }, // hit at #1, 3 tokens
    "index-diff": { ids: ["a", "b", "c", "d", "e", "r"], text: "x".repeat(4) }, // miss (#6), 1 token
    "plain-same": { ids: ["r"], text: "x".repeat(16) }, // hit at #1, 4 tokens
    "miss-diff": { ids: ["z"], text: "x".repeat(8) }, // miss, 2 tokens
  };

  const comparison = await compareSearches(
    jobs,
    async (query) => indexAnswers[query],
    async (query) => plainAnswers[query],
  );

  const report = analyzeMissedJobCosts(comparison);
  assert.equal(report.reconciled, true);
  assert.deepEqual(report.totals, comparison.totals);

  assert.deepEqual(report.groups.bothHit.same, {
    jobs: 1,
    jobIds: ["both-same"],
    indexTokens: 2,
    plainTokens: 3,
    tokenDelta: -1,
  });
  assert.deepEqual(report.groups.bothHit.different, emptySummary());

  assert.deepEqual(report.groups.indexOnly.different, {
    jobs: 1,
    jobIds: ["index-diff"],
    indexTokens: 5,
    plainTokens: 1,
    tokenDelta: 4,
  });
  assert.deepEqual(report.groups.indexOnly.same, emptySummary());

  assert.deepEqual(report.groups.plainOnly.same, {
    jobs: 1,
    jobIds: ["plain-same"],
    indexTokens: 1,
    plainTokens: 4,
    tokenDelta: -3,
  });
  assert.deepEqual(report.groups.plainOnly.different, emptySummary());

  assert.deepEqual(report.groups.bothMissed.different, {
    jobs: 1,
    jobIds: ["miss-diff"],
    indexTokens: 3,
    plainTokens: 2,
    tokenDelta: 1,
  });
  assert.deepEqual(report.groups.bothMissed.same, emptySummary());

  // Plain text win stays visible even though the index spent fewer tokens (1 < 4).
  assert.deepEqual(report.plainWins, [
    {
      id: "plain-same",
      wording: "same",
      indexTokens: 1,
      plainTokens: 4,
      tokenDelta: -3,
    },
  ]);

  assert.deepEqual(report.missedTokens, {
    all: {
      indexMissedJobs: 2,
      indexMissedTokens: 4,
      plainMissedJobs: 2,
      plainMissedTokens: 3,
    },
    same: {
      indexMissedJobs: 1,
      indexMissedTokens: 1,
      plainMissedJobs: 0,
      plainMissedTokens: 0,
    },
    different: {
      indexMissedJobs: 1,
      indexMissedTokens: 3,
      plainMissedJobs: 2,
      plainMissedTokens: 3,
    },
  });
});

test("zero-token failures remain recorded in missed groups and plain wins", () => {
  const comparison = {
    jobs: [
      {
        id: "zero-plain-win",
        wording: "different",
        index: { hit: false, tokens: 0 },
        plain: { hit: true, tokens: 6 },
        worse: true,
      },
      {
        id: "zero-both-missed",
        wording: "same",
        index: { hit: false, tokens: 0 },
        plain: { hit: false, tokens: 0 },
        worse: false,
      },
    ],
    totals: {
      jobs: 2,
      indexHits: 0,
      plainHits: 1,
      indexTokens: 0,
      plainTokens: 6,
    },
  };

  const report = analyzeMissedJobCosts(comparison);
  assert.deepEqual(report.groups.plainOnly.different, {
    jobs: 1,
    jobIds: ["zero-plain-win"],
    indexTokens: 0,
    plainTokens: 6,
    tokenDelta: -6,
  });
  assert.deepEqual(report.groups.bothMissed.same, {
    jobs: 1,
    jobIds: ["zero-both-missed"],
    indexTokens: 0,
    plainTokens: 0,
    tokenDelta: 0,
  });
  assert.deepEqual(report.plainWins, [
    {
      id: "zero-plain-win",
      wording: "different",
      indexTokens: 0,
      plainTokens: 6,
      tokenDelta: -6,
    },
  ]);
  assert.deepEqual(report.missedTokens.all, {
    indexMissedJobs: 2,
    indexMissedTokens: 0,
    plainMissedJobs: 1,
    plainMissedTokens: 0,
  });
});

test("opposite cost differences cancel in delta without hiding plain text wins", () => {
  const comparison = {
    jobs: [
      {
        id: "plain-cheaper-win",
        wording: "same",
        index: { hit: false, tokens: 10 },
        plain: { hit: true, tokens: 2 },
        worse: true,
      },
      {
        id: "index-cheaper-loss",
        wording: "same",
        index: { hit: false, tokens: 2 },
        plain: { hit: true, tokens: 10 },
        worse: true,
      },
    ],
    totals: {
      jobs: 2,
      indexHits: 0,
      plainHits: 2,
      indexTokens: 12,
      plainTokens: 12,
    },
  };

  const report = analyzeMissedJobCosts(comparison);
  assert.equal(report.groups.plainOnly.all.tokenDelta, 0);
  assert.deepEqual(report.groups.plainOnly.all.jobIds, [
    "index-cheaper-loss",
    "plain-cheaper-win",
  ]);
  assert.deepEqual(report.plainWins, [
    {
      id: "index-cheaper-loss",
      wording: "same",
      indexTokens: 2,
      plainTokens: 10,
      tokenDelta: -8,
    },
    {
      id: "plain-cheaper-win",
      wording: "same",
      indexTokens: 10,
      plainTokens: 2,
      tokenDelta: 8,
    },
  ]);

  const md = missedJobCostMarkdown(report);
  assert.match(md, /\| index-cheaper-loss \| same \| 2 \| 10 \| -8 \|/);
  assert.match(md, /\| plain-cheaper-win \| same \| 10 \| 2 \| \+8 \|/);
});

test("shuffled input produces identical report and markdown", () => {
  const jobs = [
    {
      id: "j-3",
      wording: "different",
      index: { hit: false, tokens: 7 },
      plain: { hit: true, tokens: 3 },
      worse: true,
    },
    {
      id: "j-1",
      wording: "same",
      index: { hit: true, tokens: 4 },
      plain: { hit: true, tokens: 5 },
      worse: false,
    },
    {
      id: "j-4",
      wording: "same",
      index: { hit: false, tokens: 0 },
      plain: { hit: false, tokens: 2 },
      worse: false,
    },
    {
      id: "j-2",
      wording: "different",
      index: { hit: true, tokens: 6 },
      plain: { hit: false, tokens: 1 },
      worse: false,
    },
  ];
  const totals = {
    jobs: 4,
    indexHits: 2,
    plainHits: 2,
    indexTokens: 17,
    plainTokens: 11,
  };

  const forward = analyzeMissedJobCosts({ jobs, totals });
  const shuffled = analyzeMissedJobCosts({
    jobs: [jobs[2], jobs[0], jobs[3], jobs[1]],
    totals,
  });

  assert.deepEqual(shuffled, forward);
  assert.equal(missedJobCostMarkdown(shuffled), missedJobCostMarkdown(forward));
});

test("rejects totals that do not reconcile and invalid job entries", () => {
  const validJob = {
    id: "j1",
    wording: "same",
    index: { hit: false, tokens: 2 },
    plain: { hit: true, tokens: 4 },
    worse: true,
  };

  assert.throws(
    () =>
      analyzeMissedJobCosts({
        jobs: [validJob],
        totals: {
          jobs: 1,
          indexHits: 0,
          plainHits: 1,
          indexTokens: 99,
          plainTokens: 4,
        },
      }),
    /comparison totals do not reconcile: indexTokens: computed 2 != 99/,
  );

  assert.throws(
    () =>
      analyzeMissedJobCosts({
        jobs: [validJob, validJob],
        totals: {
          jobs: 2,
          indexHits: 0,
          plainHits: 2,
          indexTokens: 4,
          plainTokens: 8,
        },
      }),
    /repeated job id: j1/,
  );

  assert.throws(
    () =>
      analyzeMissedJobCosts({
        jobs: [{ ...validJob, id: "  " }],
        totals: {
          jobs: 1,
          indexHits: 0,
          plainHits: 1,
          indexTokens: 2,
          plainTokens: 4,
        },
      }),
    /job id must not be blank/,
  );

  assert.throws(
    () =>
      analyzeMissedJobCosts({
        jobs: [{ ...validJob, index: { hit: false, tokens: -1 } }],
        totals: {
          jobs: 1,
          indexHits: 0,
          plainHits: 1,
          indexTokens: 0,
          plainTokens: 4,
        },
      }),
    /non-negative safe integer/,
  );

  assert.throws(
    () =>
      analyzeMissedJobCosts({
        jobs: [{ ...validJob, wording: "other" }],
        totals: {
          jobs: 1,
          indexHits: 0,
          plainHits: 1,
          indexTokens: 2,
          plainTokens: 4,
        },
      }),
    /invalid wording/,
  );
});

test("escapes pipe and newline characters in markdown job IDs", () => {
  const report = analyzeMissedJobCosts({
    jobs: [
      {
        id: "a|b\nc\r\nd",
        wording: "same",
        index: { hit: false, tokens: 1 },
        plain: { hit: true, tokens: 2 },
        worse: true,
      },
    ],
    totals: {
      jobs: 1,
      indexHits: 0,
      plainHits: 1,
      indexTokens: 1,
      plainTokens: 2,
    },
  });

  const md = missedJobCostMarkdown(report);
  assert.match(md, /a\\\|b c d/);
  assert.doesNotMatch(md, /a\|b\nc/);
});
