import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeScoreOutcomeAgentStability,
  formatScoreOutcomeAgentStabilityMarkdown,
} from "../experiments/score-outcome-agent-stability.ts";

const scoreLoad = (level) => {
  const percent = {
    good: 5,
    warning: 10,
    "slow-down": 20,
    "strong-warning": 40,
  }[level];
  return {
    items: [{ kind: "tool", tokens: percent * 1_000, loaded: true }],
    totalContext: 100_000,
  };
};

const record = (agentVersion, level, outcome, suffix = "") => ({
  taskId: `${agentVersion}-${level}-${outcome}${suffix}`,
  agentVersion,
  load: scoreLoad(level),
  outcome,
});

test("balanced synthetic records report level samples and preserve a flat trend", () => {
  const records = [
    record("agent-a", "good", "success"),
    record("agent-a", "warning", "failure"),
    record("agent-b", "good", "failure"),
    record("agent-b", "warning", "success"),
  ];
  const report = analyzeScoreOutcomeAgentStability(records);
  assert.equal(report.baseline.totalRecords, 4);
  assert.equal(report.baseline.trend, "flat");
  assert.deepEqual(
    report.baseline.byLevel.map(({ level, total, successRate }) => [
      level,
      total,
      successRate,
    ]),
    [
      ["good", 2, 0.5],
      ["warning", 2, 0.5],
    ],
  );
  assert.deepEqual(
    report.leaveOneAgentOut.map((entry) => entry.effect),
    ["not-assessable", "not-assessable"],
  );
});

test("conflicting agent results expose a trend reversal when one agent is removed", () => {
  const records = [
    record("agent-a", "good", "success"),
    record("agent-a", "warning", "failure"),
    ...Array.from({ length: 10 }, (_, index) => [
      record("agent-b", "good", "failure", String(index)),
      record("agent-b", "warning", "success", String(index)),
    ]).flat(),
  ];
  const report = analyzeScoreOutcomeAgentStability(records);
  assert.equal(report.baseline.trend, "increasing");
  const withoutB = report.leaveOneAgentOut.find(
    (entry) => entry.excludedAgentVersion === "agent-b",
  );
  assert.equal(withoutB.trend, "decreasing");
  assert.equal(withoutB.effect, "reverses");
  assert.equal(withoutB.totalRecords, 2);
});

test("incomplete subsets retain one-agent, one-score and unknown-context coverage gaps", () => {
  const records = [
    record("agent-a", "good", "success"),
    {
      taskId: "unknown-a",
      agentVersion: "agent-a",
      load: { items: [] },
      outcome: "failure",
    },
    record("agent-b", "warning", "failure"),
  ];
  const report = analyzeScoreOutcomeAgentStability(records);
  const withoutB = report.leaveOneAgentOut.find(
    (entry) => entry.excludedAgentVersion === "agent-b",
  );
  assert.equal(withoutB.analysis.coverage.agentCount, 1);
  assert.equal(withoutB.analysis.coverage.sufficient, false);
  assert.equal(withoutB.trend, "insufficient");
  assert.equal(withoutB.effect, "not-assessable");
  assert.ok(
    withoutB.analysis.coverage.reasons.some((reason) =>
      reason.includes("fewer than 2 agent versions"),
    ),
  );
  assert.ok(
    withoutB.analysis.coverage.reasons.some((reason) =>
      reason.includes("too few distinct known scores"),
    ),
  );
  assert.match(
    formatScoreOutcomeAgentStabilityMarkdown(report),
    /Coverage gaps:/,
  );
});

test("report output is invariant to input row order", () => {
  const records = [
    record("agent-a", "good", "success"),
    record("agent-a", "warning", "failure"),
    record("agent-b", "good", "failure"),
    record("agent-b", "warning", "success"),
  ];
  const forward = analyzeScoreOutcomeAgentStability(records);
  const reversed = analyzeScoreOutcomeAgentStability([...records].reverse());
  assert.equal(
    formatScoreOutcomeAgentStabilityMarkdown(forward),
    formatScoreOutcomeAgentStabilityMarkdown(reversed),
  );
});
