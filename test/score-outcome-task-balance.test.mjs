import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeScoreOutcomeTaskBalance,
  formatScoreOutcomeTaskBalanceMarkdown,
} from "../experiments/score-outcome-task-balance.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const easyLoad = { items: loadedTools(20, 300), totalContext: 200_000 };
const warningLoad = { items: loadedTools(20, 900), freeContext: 60_000 };
const unknownLoad = { items: loadedTools(2, 100) };

test("equal task weighting exposes a level ordering change from an overrepresented easy task", () => {
  const records = [
    ...Array.from({ length: 8 }, () => ({
      taskId: "easy",
      agentVersion: "v1",
      load: easyLoad,
      outcome: "success",
    })),
    ...Array.from({ length: 2 }, () => ({
      taskId: "easy",
      agentVersion: "v1",
      load: easyLoad,
      outcome: "failure",
    })),
    { taskId: "hard", agentVersion: "v1", load: easyLoad, outcome: "failure" },
    {
      taskId: "easy",
      agentVersion: "v1",
      load: warningLoad,
      outcome: "failure",
    },
    {
      taskId: "hard",
      agentVersion: "v1",
      load: warningLoad,
      outcome: "success",
    },
  ];

  const analysis = analyzeScoreOutcomeTaskBalance(records);
  const agent = analysis.agents[0];
  const good = agent.levels.find((level) => level.level === "good");
  const warning = agent.levels.find(
    (level) => level.level === "strong-warning",
  );
  assert.equal(good.summary.total, 11);
  assert.equal(good.distinctTasks, 2);
  assert.equal(good.summary.successRate, 8 / 11);
  assert.equal(good.equalTaskSuccessRate, 0.4);
  assert.equal(warning.summary.total, 2);
  assert.equal(warning.equalTaskSuccessRate, 0.5);
  assert.deepEqual(good.missingTaskIds, []);
  assert.deepEqual(agent.orderingChanges, [
    {
      first: "good",
      second: "strong-warning",
      pooled: "first-higher",
      equalTask: "second-higher",
      change: "reversed",
    },
  ]);
});

test("rounding noise does not report an ordering change for mathematically tied rates", () => {
  const records = [
    ...["task-a", "task-b", "task-c"].flatMap((taskId) => [
      {
        taskId,
        agentVersion: "v1",
        load: easyLoad,
        outcome: "success",
      },
      ...Array.from({ length: 9 }, () => ({
        taskId,
        agentVersion: "v1",
        load: easyLoad,
        outcome: "failure",
      })),
    ]),
    {
      taskId: "task-d",
      agentVersion: "v1",
      load: warningLoad,
      outcome: "success",
    },
    ...Array.from({ length: 9 }, () => ({
      taskId: "task-d",
      agentVersion: "v1",
      load: warningLoad,
      outcome: "failure",
    })),
  ];

  const agent = analyzeScoreOutcomeTaskBalance(records).agents[0];
  const good = agent.levels.find((level) => level.level === "good");
  const strongWarning = agent.levels.find(
    (level) => level.level === "strong-warning",
  );
  assert.equal(good.summary.successRate, 0.1);
  assert.equal(strongWarning.summary.successRate, 0.1);
  assert.equal(good.equalTaskSuccessRate, 0.10000000000000002);
  assert.equal(strongWarning.equalTaskSuccessRate, 0.1);
  assert.deepEqual(agent.orderingChanges, []);
});

test("balanced repeats preserve rates, unknown scores report coverage, and versions stay separate", () => {
  const records = [
    {
      taskId: "shared",
      agentVersion: "v1",
      load: easyLoad,
      outcome: "success",
    },
    {
      taskId: "shared",
      agentVersion: "v1",
      load: easyLoad,
      outcome: "failure",
    },
    {
      taskId: "shared",
      agentVersion: "v1",
      load: warningLoad,
      outcome: "success",
    },
    {
      taskId: "unknown-task",
      agentVersion: "v1",
      load: unknownLoad,
      outcome: "failure",
    },
    {
      taskId: "shared",
      agentVersion: "v2",
      load: easyLoad,
      outcome: "success",
    },
    {
      taskId: "shared",
      agentVersion: "v2",
      load: easyLoad,
      outcome: "success",
    },
    {
      taskId: "only-v2",
      agentVersion: "v2",
      load: warningLoad,
      outcome: "failure",
    },
  ];

  const analysis = analyzeScoreOutcomeTaskBalance(records);
  assert.deepEqual(
    analysis.agents.map((agent) => agent.agentVersion),
    ["v1", "v2"],
  );
  const [v1, v2] = analysis.agents;
  const v1Good = v1.levels.find((level) => level.level === "good");
  assert.equal(v1Good.summary.total, 2);
  assert.equal(v1Good.distinctTasks, 1);
  assert.equal(v1Good.summary.successRate, v1Good.equalTaskSuccessRate);
  assert.deepEqual(v1Good.missingTaskIds, ["unknown-task"]);
  assert.equal(v1.unknownScores.total, 1);
  assert.deepEqual(v1.unknownScoreTasks, ["unknown-task"]);
  assert.equal(
    v2.levels.find((level) => level.level === "good").equalTaskSuccessRate,
    1,
  );
  assert.deepEqual(
    v2.levels.find((level) => level.level === "good").missingTaskIds,
    ["only-v2"],
  );

  const markdown = formatScoreOutcomeTaskBalanceMarkdown(analysis);
  assert.match(
    markdown,
    /Pooled rate \| Distinct tasks \| Equal task rate \| Missing task coverage/,
  );
  assert.match(
    markdown,
    /Unknown scores kept separate: 1 trials across 1 tasks/,
  );
  assert.match(markdown, /Ordering changes after equal task weighting:/);
});
