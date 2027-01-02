import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MULTIPLIER,
  analyzeScoreOutcomeWithinLevelOrder,
  formatScoreOutcomeWithinLevelOrderMarkdown,
} from "../experiments/score-outcome-within-level-order.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTool = (tokens) => ({
  kind: "tool",
  tokens,
  loaded: true,
});

const loadWith = (count, tokens, totalContext = 1000) => ({
  items:
    count === 0
      ? []
      : [
          loadedTool(tokens),
          ...Array.from({ length: count - 1 }, () => loadedTool(0)),
        ],
  totalContext,
});

const unknownLoad = { items: [loadedTool(50)] };

test("default multiplier is 5 and alternative multipliers evaluate the exact same runs", () => {
  const loadA = loadWith(1, 50, 1000); // 5% used: m=5 -> (1+25)/2=13 (good), m=10 -> (1+50)/2=25.5 (warning)
  const loadB = loadWith(1, 100, 1000); // 10% used: m=5 -> (1+50)/2=25.5 (warning), m=10 -> (1+100)/2=50.5 (slow-down)

  assert.equal(calculateLoadScore({ ...loadA, multiplier: 5 }).level, "good");
  assert.equal(
    calculateLoadScore({ ...loadB, multiplier: 5 }).level,
    "warning",
  );
  assert.equal(
    calculateLoadScore({ ...loadA, multiplier: 10 }).level,
    "warning",
  );
  assert.equal(
    calculateLoadScore({ ...loadB, multiplier: 10 }).level,
    "slow-down",
  );
  assert.equal(calculateLoadScore({ ...loadA, multiplier: 2 }).level, "good");
  assert.equal(calculateLoadScore({ ...loadB, multiplier: 2 }).level, "good");

  const records = [
    { taskId: "t1", agentVersion: "v1", load: loadA, outcome: "success" },
    { taskId: "t1", agentVersion: "v1", load: loadB, outcome: "failure" },
  ];

  const analysis = analyzeScoreOutcomeWithinLevelOrder(records, {
    alternativeMultipliers: [2, 5, 10, 2],
  });

  assert.equal(analysis.status, "hold-pending-99");
  assert.equal(analysis.recommendation, "pending-genuine-measurements");
  assert.equal(analysis.defaultMultiplier, DEFAULT_MULTIPLIER);
  assert.deepEqual(analysis.evaluatedMultipliers, [5, 2, 10]);
  assert.equal(analysis.totalRecords, 2);

  const [m5, m2, m10] = analysis.multipliers;
  assert.equal(m5.isDefault, true);
  assert.equal(m2.isDefault, false);
  assert.equal(m10.isDefault, false);

  // Under m=5: good vs warning -> cross-level
  assert.equal(m5.totalRecords, 2);
  assert.equal(m5.crossLevel.pairs, 1);
  assert.equal(m5.crossLevel.failureHigher, 1);
  assert.equal(m5.withinLevel.pairs, 0);

  // Under m=2: good vs good -> within-level
  assert.equal(m2.totalRecords, 2);
  assert.equal(m2.withinLevel.pairs, 1);
  assert.equal(m2.withinLevel.failureHigher, 1);
  assert.equal(m2.crossLevel.pairs, 0);
  assert.equal(m2.withinLevelByBand[0].level, "good");

  // Under m=10: warning vs slow-down -> cross-level
  assert.equal(m10.totalRecords, 2);
  assert.equal(m10.crossLevel.pairs, 1);
  assert.equal(m10.crossLevel.failureHigher, 1);
  assert.equal(m10.withinLevel.pairs, 0);
});

test("separates within-level pairs from threshold crossings", () => {
  // Warning band is [25.0, 50.0).
  const lowWarning = loadWith(1, 100, 1000); // score 25.5 (warning)
  const highWarning = loadWith(1, 150, 1000); // score 38.0 (warning)
  const slowDown = loadWith(1, 200, 1000); // score 50.5 (slow-down)

  assert.equal(calculateLoadScore(lowWarning).level, "warning");
  assert.equal(calculateLoadScore(highWarning).level, "warning");
  assert.equal(calculateLoadScore(slowDown).level, "slow-down");

  const records = [
    { taskId: "t1", agentVersion: "v1", load: lowWarning, outcome: "success" },
    { taskId: "t1", agentVersion: "v1", load: highWarning, outcome: "failure" },
    { taskId: "t1", agentVersion: "v1", load: slowDown, outcome: "failure" },
  ];

  const analysis = analyzeScoreOutcomeWithinLevelOrder(records);
  const agent = analysis.multipliers[0].agents[0];
  assert.equal(agent.all.pairs, 2);
  assert.equal(agent.withinLevel.pairs, 1);
  assert.equal(agent.withinLevel.failureHigher, 1);
  assert.equal(agent.withinLevel.failureLower, 0);
  assert.equal(agent.crossLevel.pairs, 1);
  assert.equal(agent.crossLevel.failureHigher, 1);
  assert.equal(agent.crossLevel.failureLower, 0);
  assert.deepEqual(
    agent.withinLevelByBand.map((band) => [band.level, band.counts.pairs]),
    [["warning", 1]],
  );
});

test("reports where rounding alone creates a tie separately from exact ties", () => {
  // With multiplier=5, count=1, totalContext=10000:
  // tokens=1000 -> 10% -> raw = (1 + 50)/2 = 25.5
  // tokens=1001 -> 10.01% -> raw = (1 + 50.05)/2 = 25.525 -> displays "25.5"
  const lower = loadWith(1, 1000, 10000);
  const higher = loadWith(1, 1001, 10000);

  const lowerScore = calculateLoadScore(lower);
  const higherScore = calculateLoadScore(higher);
  assert.equal(lowerScore.display, "25.5");
  assert.equal(higherScore.display, "25.5");
  assert.ok(higherScore.rawScore > lowerScore.rawScore);

  const records = [
    // Exact raw failure > success, rounded tie
    { taskId: "t-higher", agentVersion: "v1", load: lower, outcome: "success" },
    {
      taskId: "t-higher",
      agentVersion: "v1",
      load: higher,
      outcome: "failure",
    },
    // Exact raw failure < success, rounded tie
    { taskId: "t-lower", agentVersion: "v1", load: higher, outcome: "success" },
    { taskId: "t-lower", agentVersion: "v1", load: lower, outcome: "failure" },
    // Exact tie
    { taskId: "t-exact", agentVersion: "v1", load: lower, outcome: "success" },
    { taskId: "t-exact", agentVersion: "v1", load: lower, outcome: "failure" },
  ];

  const agent =
    analyzeScoreOutcomeWithinLevelOrder(records).multipliers[0].agents[0];
  assert.equal(agent.all.pairs, 3);
  assert.equal(agent.all.failureHigher, 1);
  assert.equal(agent.all.failureLower, 1);
  assert.equal(agent.all.tied, 1);
  assert.equal(agent.all.displayFailureHigher, 0);
  assert.equal(agent.all.displayFailureLower, 0);
  assert.equal(agent.all.displayTied, 3);
  assert.equal(agent.all.roundingOnlyTies, 2);
  assert.equal(agent.all.roundingOnlyTieFailureHigher, 1);
  assert.equal(agent.all.roundingOnlyTieFailureLower, 1);
  assert.equal(agent.withinLevel.roundingOnlyTies, 2);
  assert.equal(agent.crossLevel.pairs, 0);
});

test("handles repeated tasks, unequal sample counts, all-success groups, and unknown context", () => {
  const lowWarning = loadWith(1, 100, 1000); // 25.5 (warning)
  const highWarning = loadWith(1, 150, 1000); // 38.0 (warning)

  const records = [
    // Heavy repeated task: 4 successes at lowWarning, 2 failures at highWarning -> 8 pairs, all failureHigher
    ...Array.from({ length: 4 }, () => ({
      taskId: "heavy",
      agentVersion: "v1",
      load: lowWarning,
      outcome: "success",
    })),
    ...Array.from({ length: 2 }, () => ({
      taskId: "heavy",
      agentVersion: "v1",
      load: highWarning,
      outcome: "failure",
    })),
    // Light task: 1 success at highWarning, 1 failure at lowWarning -> 1 pair, failureLower
    {
      taskId: "light",
      agentVersion: "v1",
      load: highWarning,
      outcome: "success",
    },
    {
      taskId: "light",
      agentVersion: "v1",
      load: lowWarning,
      outcome: "failure",
    },
    // All-success task: not comparable
    {
      taskId: "only-pass",
      agentVersion: "v1",
      load: lowWarning,
      outcome: "success",
    },
    {
      taskId: "only-pass",
      agentVersion: "v1",
      load: highWarning,
      outcome: "success",
    },
    // All-failure task: not comparable
    {
      taskId: "only-fail",
      agentVersion: "v1",
      load: lowWarning,
      outcome: "failure",
    },
    // Unknown context runs: kept separate
    {
      taskId: "unknown-only",
      agentVersion: "v1",
      load: unknownLoad,
      outcome: "success",
    },
    {
      taskId: "heavy",
      agentVersion: "v1",
      load: unknownLoad,
      outcome: "failure",
    },
  ];

  const analysis = analyzeScoreOutcomeWithinLevelOrder(records);
  const agent = analysis.multipliers[0].agents[0];

  assert.equal(analysis.unknownContext.total, 2);
  assert.equal(analysis.unknownContext.successes, 1);
  assert.equal(analysis.unknownContext.failures, 1);

  assert.equal(agent.distinctTasks, 5);
  assert.equal(agent.repeatedTasks, 3);
  assert.equal(agent.comparableTasks, 2);
  assert.equal(agent.allSuccessTasks, 1);
  assert.equal(agent.allFailureTasks, 1);
  assert.equal(agent.noKnownContextTasks, 1);

  // Pair-weighted: 8 failureHigher vs 1 failureLower = 8/9
  assert.equal(agent.all.pairs, 9);
  assert.equal(agent.all.failureHigher, 8);
  assert.equal(agent.all.failureLower, 1);
  assert.equal(agent.all.failureHigherRate, 8 / 9);
  assert.equal(agent.all.concordanceRate, 8 / 9);

  // Task-equal macro average: (1.0 + 0.0) / 2 = 0.5
  assert.equal(agent.taskMacro.comparableTasks, 2);
  assert.equal(agent.taskMacro.allFailureHigherRate, 0.5);
  assert.equal(agent.taskMacro.withinLevelConcordanceRate, 0.5);
  assert.equal(agent.taskMacro.crossLevelConcordanceRate, null);

  const onlyPass = agent.tasks.find((task) => task.taskId === "only-pass");
  assert.equal(onlyPass.status, "all-success");
  assert.equal(onlyPass.comparable, false);
  assert.equal(onlyPass.all.pairs, 0);
  assert.equal(onlyPass.all.concordanceRate, null);

  const heavy = agent.tasks.find((task) => task.taskId === "heavy");
  assert.equal(heavy.unknownContext.total, 1);
  assert.equal(heavy.unknownContext.failures, 1);
});

test("keeps two synthetic agents with opposing trends separate", () => {
  const lowWarning = loadWith(1, 100, 1000); // 25.5 (warning)
  const highWarning = loadWith(1, 150, 1000); // 38.0 (warning)
  const slowDown = loadWith(1, 200, 1000); // 50.5 (slow-down)

  const records = [
    // Agent A: higher score predicts failure (within-level and cross-level)
    {
      taskId: "t1",
      agentVersion: "agent-a",
      load: lowWarning,
      outcome: "success",
    },
    {
      taskId: "t1",
      agentVersion: "agent-a",
      load: highWarning,
      outcome: "failure",
    },
    {
      taskId: "t1",
      agentVersion: "agent-a",
      load: slowDown,
      outcome: "failure",
    },
    // Agent B: opposite trend — higher score succeeded, lower score failed
    {
      taskId: "t1",
      agentVersion: "agent-b",
      load: lowWarning,
      outcome: "failure",
    },
    {
      taskId: "t1",
      agentVersion: "agent-b",
      load: highWarning,
      outcome: "success",
    },
    {
      taskId: "t1",
      agentVersion: "agent-b",
      load: slowDown,
      outcome: "success",
    },
  ];

  const analysis = analyzeScoreOutcomeWithinLevelOrder(records);
  const m5 = analysis.multipliers[0];
  const [agentA, agentB] = m5.agents;

  assert.equal(agentA.agentVersion, "agent-a");
  assert.equal(agentA.withinLevel.concordanceRate, 1);
  assert.equal(agentA.crossLevel.concordanceRate, 1);

  assert.equal(agentB.agentVersion, "agent-b");
  assert.equal(agentB.withinLevel.concordanceRate, 0);
  assert.equal(agentB.crossLevel.concordanceRate, 0);

  // Pooled across both opposing agents cancels out to 0.5, showing why per-agent reporting matters
  assert.equal(m5.all.concordanceRate, 0.5);

  const markdown = formatScoreOutcomeWithinLevelOrderMarkdown(analysis);
  assert.match(markdown, /HOLD pending #99/);
  assert.match(markdown, /pending genuine measurements/);
  assert.match(markdown, /### Agent: agent-a/);
  assert.match(markdown, /### Agent: agent-b/);
  assert.match(markdown, /Unknown context \(separate\): 0/);
});

test("rejects invalid records and invalid alternative multipliers", () => {
  const validLoad = loadWith(1, 100, 1000);
  assert.throws(
    () =>
      analyzeScoreOutcomeWithinLevelOrder([
        {
          taskId: " ",
          agentVersion: "v1",
          load: validLoad,
          outcome: "success",
        },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeScoreOutcomeWithinLevelOrder([
        { taskId: "t1", agentVersion: "", load: validLoad, outcome: "success" },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeScoreOutcomeWithinLevelOrder([
        { taskId: "t1", agentVersion: "v1", load: validLoad, outcome: "maybe" },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeScoreOutcomeWithinLevelOrder(
        [
          {
            taskId: "t1",
            agentVersion: "v1",
            load: validLoad,
            outcome: "success",
          },
        ],
        { alternativeMultipliers: [-1] },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeScoreOutcomeWithinLevelOrder(
        [
          {
            taskId: "t1",
            agentVersion: "v1",
            load: validLoad,
            outcome: "success",
          },
        ],
        { alternativeMultipliers: [Number.NaN] },
      ),
    RangeError,
  );
});
