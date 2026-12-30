import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  analyzePairedScoreSensitivity,
  formatPairedScoreSensitivityMarkdown,
} from "../experiments/paired-score-sensitivity.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("compares two synthetic agents with unequal repetition counts and opposing trends", () => {
  // Agent A has 5 repetitions of task-shared (harder loads tend to fail).
  // Agent B has 2 repetitions of task-shared (opposing trend: harder load succeeds, easier fails).
  const records = [
    // Agent A: 5 repetitions
    {
      taskId: "task-shared",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-shared",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-shared",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-shared",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
    {
      taskId: "task-shared",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), freeContext: 32_000 },
      outcome: "failure",
    },
    // Agent B: 2 repetitions with opposing trend
    {
      taskId: "task-shared",
      agentVersion: "agent-b@2.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "failure",
    },
    {
      taskId: "task-shared",
      agentVersion: "agent-b@2.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "success",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [3, 8],
  });

  assert.equal(report.baselineMultiplier, 5);
  assert.deepEqual(report.alternativeMultipliers, [3, 8]);
  assert.equal(report.totalRecords, 7);
  assert.equal(report.baseline.totalRecords, 7);
  assert.equal(report.comparisons.length, 2);

  // Check multiplier 3 comparison
  const cmp3 = report.comparisons[0];
  assert.equal(cmp3.alternativeMultiplier, 3);
  assert.equal(cmp3.coverage.sufficient, true);
  assert.deepEqual(cmp3.coverage.reasons, []);
  assert.equal(cmp3.coverage.comparableRepeatedTaskCount, 2);
  assert.equal(cmp3.coverage.insufficientRepeatedTaskCount, 0);

  const agentA = cmp3.agents[0];
  assert.equal(agentA.agentVersion, "agent-a@1.0");
  assert.equal(agentA.totalRecords, 5);
  assert.equal(agentA.repeatedTasks.length, 1);
  assert.equal(agentA.repeatedTasks[0].total, 5);
  assert.equal(agentA.repeatedTasks[0].knownCount, 5);
  // 3 successes * 2 failures = 6 contrasting pairs in agent A
  assert.equal(agentA.repeatedTasks[0].orderingSummary.comparablePairs, 6);
  for (const pair of agentA.repeatedTasks[0].pairs) {
    assert.equal(pair.scoreRelation.baseline, "harder-failed");
  }

  const agentB = cmp3.agents[1];
  assert.equal(agentB.agentVersion, "agent-b@2.0");
  assert.equal(agentB.totalRecords, 2);
  assert.equal(agentB.repeatedTasks.length, 1);
  assert.equal(agentB.repeatedTasks[0].total, 2);
  // 1 success * 1 failure = 1 contrasting pair with opposing trend
  assert.equal(agentB.repeatedTasks[0].orderingSummary.comparablePairs, 1);
  assert.equal(
    agentB.repeatedTasks[0].pairs[0].scoreRelation.baseline,
    "easier-failed",
  );
  assert.equal(
    agentB.repeatedTasks[0].pairs[0].levelRelation.baseline,
    "easier-failed",
  );
});

test("reports invariant results when comparing default multiplier against itself", () => {
  const records = [
    {
      taskId: "t1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "t1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
    {
      taskId: "t1",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "t1",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [5],
  });
  const cmp = report.comparisons[0];

  assert.deepEqual(cmp.movedCounts, { total: 0, successes: 0, failures: 0 });
  assert.deepEqual(cmp.levelTransitions, []);
  assert.deepEqual(cmp.orderingSummary, {
    comparablePairs: 2,
    score: { unchanged: 2, reversed: 0, becameTied: 0, untied: 0 },
    level: { unchanged: 2, reversed: 0, becameTied: 0, untied: 0 },
  });
  for (const record of cmp.records) {
    assert.equal(record.movedDisplay, false);
    assert.equal(record.movedLevel, false);
  }
});

test("overall coverage includes agents without contrasting repeated-task outcomes", () => {
  const records = [
    {
      taskId: "t1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "t1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), totalContext: 200_000 },
      outcome: "failure",
    },
    {
      taskId: "t1",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "t1",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 900), totalContext: 200_000 },
      outcome: "success",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [3],
  });
  const comparison = report.comparisons[0];

  assert.equal(
    comparison.agents[0].repeatedTasks[0].comparisonStatus,
    "comparable",
  );
  assert.match(
    comparison.agents[1].insufficientReasons[0],
    /no comparable repeated tasks/,
  );
  assert.equal(comparison.coverage.sufficient, false);
  assert.deepEqual(comparison.coverage.agentsWithoutComparableRepeatedTasks, [
    "agent-b@1.0",
  ]);
  assert.match(comparison.coverage.reasons[0], /agent-b@1\.0/);
  assert.match(
    formatPairedScoreSensitivityMarkdown(report),
    /Coverage sufficient: no/,
  );
});

test("tracks successes and failures moving between displayed levels and ordering reversals and ties", () => {
  // Record 0 (success): 20 items, 5% used => score(m) = (20 + 5m) / 2
  // Record 1 (failure): 10 items, 7% used => score(m) = (10 + 7m) / 2
  // At m = 2: success = 15 (good), failure = 12 (good) -> easier-failed by score, tied by level
  // At m = 5: success = 22.5 (good), failure = 22.5 (good) -> tied by score, tied by level
  // At m = 6: success = 25 (warning), failure = 26 (warning) -> harder-failed by score, tied by level
  // At m = 10: success = 35 (warning), failure = 40 (warning) -> harder-failed by score
  const manySmallLoad = {
    items: loadedTools(20, 500), // 10_000 / 200_000 = 5%
    totalContext: 200_000,
  };
  const fewLargeLoad = {
    items: loadedTools(10, 1400), // 14_000 / 200_000 = 7%
    totalContext: 200_000,
  };

  // Sanity check with production calculateLoadScore
  assert.equal(calculateLoadScore(manySmallLoad).display, "22.5");
  assert.equal(calculateLoadScore(fewLargeLoad).display, "22.5");

  const records = [
    {
      taskId: "crossover",
      agentVersion: "agent-a@1.0",
      load: manySmallLoad,
      outcome: "success",
    },
    {
      taskId: "crossover",
      agentVersion: "agent-a@1.0",
      load: fewLargeLoad,
      outcome: "failure",
    },
    // Record 2 (success) and 3 (failure): baseline m=5 has success > failure (easier-failed),
    // m=10 ties/reverses.
    // Record 2: 30 items, 2% used => score(m) = (30 + 2m) / 2 -> m=5: 20 (good), m=10: 25 (warning)
    // Record 3: 10 items, 6% used => score(m) = (10 + 6m) / 2 -> m=5: 20 (good), m=10: 35 (warning)
    {
      taskId: "tie-at-default",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(30, 100), totalContext: 150_000 }, // 2%
      outcome: "success",
    },
    {
      taskId: "tie-at-default",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(10, 900), totalContext: 150_000 }, // 6%
      outcome: "failure",
    },
    // Direct reversal from baseline m=5:
    // Record 4 (success): 25 items, 1% used => score(m) = (25 + m)/2 -> m=5: 15 (good), m=10: 17.5 (good)
    // Record 5 (failure): 10 items, 3% used => score(m) = (10 + 3m)/2 -> m=5: 12.5 (good), m=10: 20 (good)
    {
      taskId: "reverse-across-m",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(25, 40), totalContext: 100_000 }, // 1%
      outcome: "success",
    },
    {
      taskId: "reverse-across-m",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(10, 300), totalContext: 100_000 }, // 3%
      outcome: "failure",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [10],
  });
  const cmp = report.comparisons[0];

  // Level moves: crossover (S+F good->warning), tie-at-default (S+F good->warning)
  assert.deepEqual(cmp.movedCounts, { total: 4, successes: 2, failures: 2 });
  assert.deepEqual(cmp.levelTransitions, [
    { from: "good", to: "warning", total: 4, successes: 2, failures: 2 },
  ]);

  // Verify ordering transitions per repeated task
  const byTask = new Map(
    cmp.repeatedTasks.map((t) => [`${t.agentVersion}:${t.taskId}`, t]),
  );

  const crossover = byTask.get("agent-a@1.0:crossover");
  assert.equal(crossover.pairs[0].scoreRelation.baseline, "tied");
  assert.equal(crossover.pairs[0].scoreRelation.alternative, "harder-failed");
  assert.equal(crossover.pairs[0].scoreRelation.change, "untied");

  const reverseTask = byTask.get("agent-b@1.0:reverse-across-m");
  assert.equal(reverseTask.pairs[0].scoreRelation.baseline, "easier-failed");
  assert.equal(reverseTask.pairs[0].scoreRelation.alternative, "harder-failed");
  assert.equal(reverseTask.pairs[0].scoreRelation.change, "reversed");

  // Aggregate ordering counts across all 3 repeated tasks
  assert.deepEqual(cmp.orderingSummary.score, {
    unchanged: 0,
    reversed: 1,
    becameTied: 0,
    untied: 2,
  });
});

test("detects became-tied transitions when alternative multiplier brings two records together", () => {
  // Record 0 (success): 25 items, 1% used => score(m) = (25 + m)/2 -> m=5: 15, m=7.5: 16.25 (16.3)
  // Record 1 (failure): 10 items, 3% used => score(m) = (10 + 3m)/2 -> m=5: 12.5, m=7.5: 16.25 (16.3)
  const records = [
    {
      taskId: "become-tied",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(25, 40), totalContext: 100_000 },
      outcome: "success",
    },
    {
      taskId: "become-tied",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(10, 300), totalContext: 100_000 },
      outcome: "failure",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [7.5],
  });
  const pair = report.comparisons[0].repeatedTasks[0].pairs[0];
  assert.equal(pair.baselineSuccessDisplay, "15");
  assert.equal(pair.baselineFailureDisplay, "12.5");
  assert.equal(pair.alternativeSuccessDisplay, "16.3");
  assert.equal(pair.alternativeFailureDisplay, "16.3");
  assert.equal(pair.scoreRelation.baseline, "easier-failed");
  assert.equal(pair.scoreRelation.alternative, "tied");
  assert.equal(pair.scoreRelation.change, "became-tied");
});

test("ignores any multiplier field on recorded load input", () => {
  const records = [
    {
      taskId: "override-attempt",
      agentVersion: "agent-a@1.0",
      load: {
        items: loadedTools(20, 900),
        totalContext: 200_000,
        multiplier: 100,
      },
      outcome: "success",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [2],
  });
  const rec = report.comparisons[0].records[0];
  assert.equal(rec.baseline.display, "32.5");
  assert.equal(rec.baseline.level, "warning");
  assert.equal(rec.alternative.display, "19");
  assert.equal(rec.alternative.level, "good");
  assert.equal(rec.movedLevel, true);
});

test("keeps unknown windows and insufficient comparisons visible", () => {
  const records = [
    {
      taskId: "mixed",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "mixed",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(5, 200) },
      outcome: "failure",
    },
    {
      taskId: "all-success",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "all-success",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "zero-cap",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(5, 300), freeContext: 0 },
      outcome: "failure",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [8],
  });
  const cmp = report.comparisons[0];

  assert.equal(cmp.coverage.sufficient, false);
  assert.equal(cmp.coverage.unknownContextCount, 2);
  assert.deepEqual(cmp.unknownContext.recordIndices, [1, 4]);
  assert.deepEqual(cmp.unknownContext.taskIds, ["mixed", "zero-cap"]);
  assert.equal(cmp.coverage.comparableRepeatedTaskCount, 0);
  assert.equal(cmp.coverage.insufficientRepeatedTaskCount, 2);

  const mixed = cmp.repeatedTasks.find((t) => t.taskId === "mixed");
  assert.equal(mixed.comparisonStatus, "insufficient");
  assert.match(mixed.insufficientReason, /fewer than 2 known-context/);
  assert.equal(mixed.unknownContext.total, 1);

  const allSuccess = cmp.repeatedTasks.find((t) => t.taskId === "all-success");
  assert.equal(allSuccess.comparisonStatus, "insufficient");
  assert.match(allSuccess.insufficientReason, /no contrasting outcomes/);

  const md = formatPairedScoreSensitivityMarkdown(report);
  assert.match(md, /Coverage sufficient: no/);
  assert.match(md, /### Coverage gaps/);
  assert.match(md, /Unknown context records \(separate\): 2/);
  assert.match(md, /insufficient \(fewer than 2 known-context records\)/);
  assert.match(
    md,
    /insufficient \(no contrasting outcomes with known context\)/,
  );
  assert.match(md, /### Unknown context totals/);
});

test("handles empty input and rejects invalid options without mutating records", () => {
  const empty = analyzePairedScoreSensitivity([], {
    alternativeMultipliers: [3],
  });
  assert.equal(empty.totalRecords, 0);
  assert.equal(empty.comparisons[0].coverage.sufficient, false);

  const valid = [
    {
      taskId: "t1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(1, 100), totalContext: 10_000 },
      outcome: "success",
    },
  ];
  const snapshot = JSON.stringify(valid);

  assert.throws(
    () => analyzePairedScoreSensitivity(valid, { alternativeMultipliers: [] }),
    RangeError,
  );
  assert.throws(
    () =>
      analyzePairedScoreSensitivity(valid, { alternativeMultipliers: [-1] }),
    RangeError,
  );
  assert.throws(
    () =>
      analyzePairedScoreSensitivity(valid, {
        alternativeMultipliers: [Number.NaN],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      analyzePairedScoreSensitivity(valid, {
        alternativeMultipliers: [Number.POSITIVE_INFINITY],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      analyzePairedScoreSensitivity(
        [
          {
            taskId: "",
            agentVersion: "agent-a@1.0",
            load: valid[0].load,
            outcome: "success",
          },
        ],
        { alternativeMultipliers: [3] },
      ),
    RangeError,
  );

  assert.equal(JSON.stringify(valid), snapshot);
});

test("formats markdown report with paired summaries and without product recommendations", () => {
  const records = [
    {
      taskId: "task-1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), totalContext: 200_000 },
      outcome: "failure",
    },
  ];

  const report = analyzePairedScoreSensitivity(records, {
    alternativeMultipliers: [2, 10],
  });
  const md = formatPairedScoreSensitivityMarkdown(report);

  assert.match(md, /# Paired load score sensitivity analysis/);
  assert.match(md, /Baseline multiplier: 5 \(default\)/);
  assert.match(md, /Alternative multipliers: 2, 10/);
  assert.match(md, /## Comparison: 5 vs 2/);
  assert.match(md, /## Comparison: 5 vs 10/);
  assert.match(md, /### Level transitions/);
  assert.match(md, /### Ordering changes/);
  assert.match(md, /### Repeated tasks/);
  assert.doesNotMatch(md, /recommend/i);
});
