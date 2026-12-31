import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeScoreOutcomeContextStrata,
  formatScoreOutcomeContextStrataMarkdown,
} from "../experiments/score-outcome-context-strata.ts";

const loadAt = (level, context = "total", resident = false) => {
  const tokens = {
    good: 1_000,
    warning: 10_000,
    "slow-down": 20_000,
    "strong-warning": 40_000,
  }[level];
  const items = [{ kind: "tool", tokens, loaded: true }];
  if (resident)
    items.push({ kind: "tool", tokens: 2_000, loaded: true, resident: true });
  if (context === "free") return { items, freeContext: 100_000 };
  if (context === "free-resident")
    return {
      items,
      freeContext: 100_000,
      residentTokens: 2_000,
      residentCount: 1,
    };
  return { items, totalContext: 100_000 };
};

const row = (
  agentVersion,
  taskId,
  level,
  outcome,
  context = "total",
  resident = false,
) => ({
  agentVersion,
  taskId,
  outcome,
  load: loadAt(level, context, resident),
});

test("stratifies context and exposes a pooled trend reversal with sparse groups", () => {
  const records = [
    row("agent-a@1", "paired", "good", "success"),
    row("agent-a@1", "paired", "warning", "failure"),
    row("agent-a@1", "paired", "good", "failure", "free"),
    row("agent-a@1", "paired", "warning", "success", "free"),
    row("agent-b@2", "total-extra-1", "good", "success"),
    row("agent-b@2", "total-extra-2", "good", "success"),
    row("agent-b@2", "total-extra-3", "warning", "failure"),
    row("agent-b@2", "free-extra", "warning", "success", "free"),
    row("agent-b@2", "resident-only", "good", "failure", "free-resident", true),
    {
      agentVersion: "agent-a@1",
      taskId: "unknown",
      outcome: "success",
      load: { items: [] },
    },
  ];
  const result = analyzeScoreOutcomeContextStrata(records);
  const total = result.strata.find(
    (entry) => entry.stratum === "total-context",
  );
  const free = result.strata.find(
    (entry) => entry.stratum === "free-space-no-residents",
  );
  const resident = result.strata.find(
    (entry) => entry.stratum === "free-space-with-residents",
  );
  const unknown = result.strata.find(
    (entry) => entry.stratum === "unknown-context",
  );

  assert.equal(result.totalRecords, 10);
  assert.equal(result.pooledTotalContextTrend, "decreasing");
  assert.equal(total.trend, "decreasing");
  assert.equal(free.trend, "increasing");
  assert.equal(free.effect, "reverses");
  assert.equal(resident.trend, "insufficient");
  assert.equal(resident.effect, "not-assessable");
  assert.equal(resident.total, 1);
  assert.equal(unknown.total, 1);
  assert.equal(unknown.unknownContext.total, 1);
  assert.deepEqual(
    total.repeatedTasks.map(({ taskId, agentVersion }) => [
      taskId,
      agentVersion,
    ]),
    [["paired", "agent-a@1"]],
  );
  assert.deepEqual(
    total.repeatedTasks[0].byLevel.map(({ level }) => level),
    ["good", "warning"],
  );
  const markdown = formatScoreOutcomeContextStrataMarkdown(result);
  assert.match(
    markdown,
    /free-space-no-residents[\s\S]*pooled comparison: reverses/,
  );
  assert.match(markdown, /unknown-context[\s\S]*Samples: 1/);
});

test("free-space measurement takes precedence over total context and resident flags", () => {
  const result = analyzeScoreOutcomeContextStrata([
    {
      agentVersion: "agent-a@1",
      taskId: "free-wins",
      outcome: "success",
      load: {
        items: [{ kind: "tool", tokens: 1_000, loaded: true, resident: true }],
        totalContext: 100_000,
        freeContext: 100_000,
      },
    },
  ]);
  assert.equal(
    result.strata.find((entry) => entry.stratum === "total-context").total,
    0,
  );
  assert.equal(
    result.strata.find((entry) => entry.stratum === "free-space-with-residents")
      .total,
    1,
  );
});
