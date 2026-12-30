import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  analyzeScoreOutcomes,
  formatOutcomeAnalysisMarkdown,
} from "../experiments/score-outcomes.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("groups outcomes for two simulated agents by displayed score and warning level", () => {
  const records = [
    {
      taskId: "task-alpha",
      agentVersion: "agent-b@2.0",
      load: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      outcome: "success",
    },
    {
      taskId: "task-alpha",
      agentVersion: "agent-b@2.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
    {
      taskId: "task-beta",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-alpha",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-beta",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), freeContext: 32_000 },
      outcome: "failure",
    },
  ];

  const analysis = analyzeScoreOutcomes(records);
  assert.equal(analysis.multiplier, 5);
  assert.equal(analysis.totalRecords, 5);
  assert.equal(analysis.coverage.sufficient, true);
  assert.deepEqual(analysis.coverage.reasons, []);
  assert.deepEqual(
    analysis.agents.map((agent) => agent.agentVersion),
    ["agent-a@1.0", "agent-b@2.0"],
  );

  const agentA = analysis.agents[0];
  assert.equal(agentA.summary.total, 3);
  assert.equal(agentA.summary.successes, 2);
  assert.equal(agentA.summary.failures, 1);
  assert.equal(agentA.summary.successRate, 2 / 3);
  assert.deepEqual(
    agentA.byScore.map((group) => ({
      display: group.display,
      level: group.level,
      total: group.summary.total,
      rate: group.summary.successRate,
    })),
    [
      { display: "17.5", level: "good", total: 1, rate: 1 },
      { display: "32.5", level: "warning", total: 1, rate: 1 },
      { display: "56.9", level: "slow-down", total: 1, rate: 0 },
    ],
  );
  assert.deepEqual(
    agentA.byLevel.map((group) => group.level),
    ["good", "warning", "slow-down"],
  );

  const agentB = analysis.agents[1];
  assert.deepEqual(
    agentB.byScore.map((group) => ({
      display: group.display,
      level: group.level,
      total: group.summary.total,
      rate: group.summary.successRate,
    })),
    [
      { display: "14.5", level: "good", total: 1, rate: 1 },
      { display: "85", level: "strong-warning", total: 1, rate: 0 },
    ],
  );
});

test("reuses default multiplier of 5 even when a record includes a multiplier field", () => {
  const load = {
    items: loadedTools(20, 900),
    totalContext: 200_000,
    multiplier: 100,
  };
  const expected = calculateLoadScore({
    items: loadedTools(20, 900),
    totalContext: 200_000,
  });

  const analysis = analyzeScoreOutcomes([
    {
      taskId: "task-default-mult",
      agentVersion: "agent-a@1.0",
      load,
      outcome: "success",
    },
  ]);

  assert.equal(analysis.multiplier, 5);
  assert.equal(analysis.records[0].display, expected.display);
  assert.equal(analysis.records[0].level, expected.level);
  assert.equal(analysis.records[0].display, "32.5");
  assert.equal(analysis.records[0].level, "warning");
});

test("groups a score that rounds onto a warning boundary under the displayed level", () => {
  // raw = (0? no, 1 item) + 5 * percent / 2 = 24.96 => percent = (49.92 - 1) / 5 = 9.784%
  const load = {
    items: [{ kind: "tool", tokens: 9784, loaded: true }],
    totalContext: 100_000,
  };
  const expected = calculateLoadScore(load);
  assert.ok(expected.rawScore !== null && expected.rawScore < 25);
  assert.equal(expected.display, "25");
  assert.equal(expected.level, "warning");

  const analysis = analyzeScoreOutcomes([
    {
      taskId: "task-boundary",
      agentVersion: "agent-a@1.0",
      load,
      outcome: "failure",
    },
  ]);

  assert.equal(analysis.records[0].rawScore, expected.rawScore);
  assert.equal(analysis.records[0].display, "25");
  assert.equal(analysis.records[0].level, "warning");
  assert.equal(analysis.agents[0].byScore[0].display, "25");
  assert.equal(analysis.agents[0].byScore[0].level, "warning");
  assert.equal(analysis.agents[0].byLevel.length, 1);
  assert.equal(analysis.agents[0].byLevel[0].level, "warning");
});

test("accounts for mid-session resident items via inline flags and unlisted totals", () => {
  const inlineResidentLoad = {
    items: [
      ...loadedTools(10, 800).map((item) => ({ ...item, resident: true })),
      ...loadedTools(20, 300),
    ],
    freeContext: 32_000,
  };
  const unlistedResidentLoad = {
    items: loadedTools(20, 300),
    freeContext: 32_000,
    residentTokens: 8_000,
    residentCount: 10,
  };

  const expectedInline = calculateLoadScore(inlineResidentLoad);
  const expectedUnlisted = calculateLoadScore(unlistedResidentLoad);
  assert.equal(expectedInline.display, expectedUnlisted.display);
  assert.equal(expectedInline.contextCapacity, 40_000);

  const analysis = analyzeScoreOutcomes([
    {
      taskId: "task-resident",
      agentVersion: "agent-a@1.0",
      load: inlineResidentLoad,
      outcome: "success",
    },
    {
      taskId: "task-resident",
      agentVersion: "agent-b@1.0",
      load: unlistedResidentLoad,
      outcome: "failure",
    },
  ]);

  for (const record of analysis.records) {
    assert.equal(record.itemCount, 30);
    assert.equal(record.tokensUsed, 14_000);
    assert.equal(record.contextCapacity, 40_000);
    assert.equal(record.display, expectedInline.display);
    assert.equal(record.level, expectedInline.level);
  }
});

test("keeps missing and zero context separate from scored groups and coverage", () => {
  const analysis = analyzeScoreOutcomes([
    {
      taskId: "task-known",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-no-context",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(5, 300) },
      outcome: "failure",
    },
    {
      taskId: "task-zero-context",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(5, 300), freeContext: 0 },
      outcome: "success",
    },
  ]);

  assert.equal(analysis.unknownContext.display, "unknown");
  assert.equal(analysis.unknownContext.level, null);
  assert.equal(analysis.unknownContext.summary.total, 2);
  assert.equal(analysis.unknownContext.summary.successes, 1);
  assert.equal(analysis.unknownContext.summary.failures, 1);
  assert.equal(analysis.unknownContext.summary.successRate, 0.5);
  assert.deepEqual(analysis.unknownContext.taskIds, [
    "task-no-context",
    "task-zero-context",
  ]);

  const agentA = analysis.agents[0];
  assert.equal(agentA.summary.total, 1);
  assert.equal(agentA.byScore.length, 1);
  assert.equal(agentA.unknownContext.summary.total, 1);
  assert.equal(agentA.coverage.distinctKnownScores, 1);
  assert.equal(agentA.coverage.unknownContextCount, 1);
  assert.equal(agentA.coverage.sufficientScores, false);

  assert.equal(analysis.coverage.sufficient, false);
  assert.deepEqual(analysis.coverage.agentsWithTooFewScores, [
    "agent-a@1.0",
    "agent-b@1.0",
  ]);
});

test("compares repeated tasks across levels and highlights contrasting outcomes", () => {
  const analysis = analyzeScoreOutcomes([
    {
      taskId: "shared-task",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "shared-task",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
    {
      taskId: "shared-task",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "shared-task",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "success",
    },
    {
      taskId: "shared-task",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(1, 100) },
      outcome: "failure",
    },
    {
      taskId: "unique-good-task",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
  ]);

  assert.equal(analysis.repeatedTasks.length, 2);
  const shared = analysis.repeatedTasks[0];
  assert.equal(shared.taskId, "shared-task");
  assert.equal(shared.agentVersion, "agent-a@1.0");
  assert.equal(shared.total, 2);
  assert.deepEqual(shared.knownLevels, ["good", "strong-warning"]);
  assert.equal(shared.contrastingOutcomes, true);
  assert.deepEqual(shared.byLevel, [
    {
      level: "good",
      summary: { total: 1, successes: 1, failures: 0, successRate: 1 },
    },
    {
      level: "strong-warning",
      summary: { total: 1, successes: 0, failures: 1, successRate: 0 },
    },
  ]);
  assert.deepEqual(shared.unknownContext, {
    total: 0,
    successes: 0,
    failures: 0,
    successRate: null,
  });

  const agentBShared = analysis.agents[1].repeatedTasks[0];
  assert.equal(agentBShared.taskId, "shared-task");
  assert.equal(agentBShared.total, 3);
  assert.deepEqual(agentBShared.byLevel, [
    {
      level: "good",
      summary: { total: 1, successes: 1, failures: 0, successRate: 1 },
    },
    {
      level: "strong-warning",
      summary: { total: 1, successes: 1, failures: 0, successRate: 1 },
    },
  ]);
  assert.deepEqual(agentBShared.unknownContext, {
    total: 1,
    successes: 0,
    failures: 1,
    successRate: 0,
  });
  // Unknown context failure stays separate from known-level contrast.
  assert.equal(agentBShared.contrastingOutcomes, false);
});

test("flags insufficient coverage for empty input, one agent, or too few distinct scores", () => {
  const empty = analyzeScoreOutcomes([]);
  assert.equal(empty.totalRecords, 0);
  assert.equal(empty.coverage.sufficient, false);
  assert.match(empty.coverage.reasons[0], /fewer than 2 agent versions/);

  const singleAgent = analyzeScoreOutcomes([
    {
      taskId: "t1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "t2",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
  ]);
  assert.equal(singleAgent.coverage.sufficient, false);
  assert.equal(singleAgent.agents[0].coverage.sufficientScores, true);
  assert.equal(singleAgent.coverage.agentsWithTooFewScores.length, 0);

  const oneAgentNarrow = analyzeScoreOutcomes([
    {
      taskId: "t1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "t2",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
    {
      taskId: "t3",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
  ]);
  assert.equal(oneAgentNarrow.coverage.sufficient, false);
  assert.deepEqual(oneAgentNarrow.coverage.agentsWithTooFewScores, [
    "agent-b@1.0",
  ]);
});

test("rejects invalid records and options without mutating inputs", () => {
  const validLoad = { items: loadedTools(1, 100), totalContext: 10_000 };
  const snapshot = JSON.stringify(validLoad);

  assert.throws(
    () =>
      analyzeScoreOutcomes([
        {
          taskId: "   ",
          agentVersion: "agent-a",
          load: validLoad,
          outcome: "success",
        },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeScoreOutcomes([
        {
          taskId: "t1",
          agentVersion: "",
          load: validLoad,
          outcome: "success",
        },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeScoreOutcomes([
        {
          taskId: "t1",
          agentVersion: "agent-a",
          load: validLoad,
          outcome: "maybe",
        },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeScoreOutcomes([
        {
          taskId: "t1",
          agentVersion: "agent-a",
          load: { items: [], totalContext: 10_000, residentTokens: 100 },
          outcome: "success",
        },
      ]),
    RangeError,
  );
  assert.throws(() => analyzeScoreOutcomes([], { minAgents: 0 }), RangeError);
  assert.throws(
    () => analyzeScoreOutcomes([], { minDistinctScores: 1.5 }),
    RangeError,
  );

  assert.equal(JSON.stringify(validLoad), snapshot);
});

test("formats markdown report with separate unknown context and coverage gaps", () => {
  const analysis = analyzeScoreOutcomes([
    {
      taskId: "task-1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "task-1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 900), freeContext: 60_000 },
      outcome: "failure",
    },
    {
      taskId: "task-1",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(2, 100) },
      outcome: "failure",
    },
  ]);

  const markdown = formatOutcomeAnalysisMarkdown(analysis);
  assert.match(markdown, /Multiplier: 5 \(default\)/);
  assert.match(markdown, /Coverage sufficient: no/);
  assert.match(markdown, /## Coverage gaps/);
  assert.match(markdown, /### Unknown context \(separate\)/);
  assert.match(markdown, /## Repeated tasks across levels/);
  assert.match(markdown, /\| Agent \| Task \| Level \| Samples \|/);
  assert.match(markdown, /\| agent-a@1\.0 \| task-1 \| good \|/);
  assert.match(markdown, /## Unknown context totals/);
});

test("does not pool same task outcomes across agent versions", () => {
  const analysis = analyzeScoreOutcomes([
    {
      taskId: "same-task",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "same-task",
      agentVersion: "agent-a@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "failure",
    },
    {
      taskId: "same-task",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
    {
      taskId: "same-task",
      agentVersion: "agent-b@1.0",
      load: { items: loadedTools(20, 300), totalContext: 200_000 },
      outcome: "success",
    },
  ]);

  assert.deepEqual(
    analysis.repeatedTasks.map((task) => ({
      agentVersion: task.agentVersion,
      total: task.total,
      contrastingOutcomes: task.contrastingOutcomes,
      byLevel: task.byLevel,
    })),
    [
      {
        agentVersion: "agent-a@1.0",
        total: 2,
        contrastingOutcomes: true,
        byLevel: [
          {
            level: "good",
            summary: {
              total: 2,
              successes: 1,
              failures: 1,
              successRate: 0.5,
            },
          },
        ],
      },
      {
        agentVersion: "agent-b@1.0",
        total: 2,
        contrastingOutcomes: false,
        byLevel: [
          {
            level: "good",
            summary: { total: 2, successes: 2, failures: 0, successRate: 1 },
          },
        ],
      },
    ],
  );
  const markdown = formatOutcomeAnalysisMarkdown(analysis);
  assert.match(
    markdown,
    /\| agent-a@1\.0 \| same-task \| good \| 2 \| 1 \| 1 \| 50\.0% \| yes \|/,
  );
  assert.match(
    markdown,
    /\| agent-b@1\.0 \| same-task \| good \| 2 \| 2 \| 0 \| 100\.0% \| no \|/,
  );
});
