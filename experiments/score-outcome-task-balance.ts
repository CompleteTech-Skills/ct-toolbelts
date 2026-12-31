import {
  analyzeScoreOutcomes,
  type OutcomeSummary,
  type RecordedTaskOutcome,
} from "./score-outcomes.ts";
import type { LoadScoreLevel } from "../packages/core/src/load-score.ts";

export type TaskBalancedLevel = {
  readonly level: LoadScoreLevel;
  readonly summary: OutcomeSummary;
  readonly distinctTasks: number;
  readonly equalTaskSuccessRate: number | null;
  readonly missingTaskIds: readonly string[];
};

export type LevelOrderingChange = {
  readonly first: LoadScoreLevel;
  readonly second: LoadScoreLevel;
  readonly pooled: "first-higher" | "second-higher" | "tied";
  readonly equalTask: "first-higher" | "second-higher" | "tied";
  readonly change: "unchanged" | "reversed" | "became-tied" | "untied";
};

export type AgentTaskBalance = {
  readonly agentVersion: string;
  readonly distinctTasks: number;
  readonly levels: readonly TaskBalancedLevel[];
  readonly orderingChanges: readonly LevelOrderingChange[];
  readonly unknownScores: OutcomeSummary;
  readonly unknownScoreTasks: readonly string[];
};

export type ScoreOutcomeTaskBalance = {
  readonly totalRecords: number;
  readonly agents: readonly AgentTaskBalance[];
};

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];
const RATE_TOLERANCE = 1e-9;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function summarize(
  records: readonly { outcome: "success" | "failure" }[],
): OutcomeSummary {
  const successes = records.filter(
    (record) => record.outcome === "success",
  ).length;
  const failures = records.length - successes;
  return {
    total: records.length,
    successes,
    failures,
    successRate: records.length === 0 ? null : successes / records.length,
  };
}

function relation(
  first: number,
  second: number,
): LevelOrderingChange["pooled"] {
  if (Math.abs(first - second) <= RATE_TOLERANCE) return "tied";
  return first > second
    ? "first-higher"
    : first < second
      ? "second-higher"
      : "tied";
}

function orderingChange(
  pooled: LevelOrderingChange["pooled"],
  equalTask: LevelOrderingChange["equalTask"],
): LevelOrderingChange["change"] {
  if (pooled === equalTask) return "unchanged";
  if (pooled === "tied") return "untied";
  if (equalTask === "tied") return "became-tied";
  return "reversed";
}

export function analyzeScoreOutcomeTaskBalance(
  records: readonly RecordedTaskOutcome[],
): ScoreOutcomeTaskBalance {
  const scored = analyzeScoreOutcomes(records);
  const agents = scored.agents.map((agent): AgentTaskBalance => {
    const agentRecords = scored.records.filter(
      (record) => record.agentVersion === agent.agentVersion,
    );
    const taskIds = Array.from(
      new Set(agentRecords.map((record) => record.taskId)),
    ).sort(compareText);
    const levels = agent.byLevel.map((group): TaskBalancedLevel => {
      const levelRecords = agentRecords.filter(
        (record) => record.level === group.level,
      );
      const byTask = new Map<string, typeof levelRecords>();
      for (const record of levelRecords) {
        const bucket = byTask.get(record.taskId) ?? [];
        bucket.push(record);
        byTask.set(record.taskId, bucket);
      }
      const taskRates = Array.from(
        byTask.values(),
        (taskRecords) => summarize(taskRecords).successRate ?? 0,
      );
      return {
        level: group.level,
        summary: group.summary,
        distinctTasks: byTask.size,
        equalTaskSuccessRate:
          taskRates.length === 0
            ? null
            : taskRates.reduce((sum, rate) => sum + rate, 0) / taskRates.length,
        missingTaskIds: taskIds.filter((taskId) => !byTask.has(taskId)),
      };
    });

    const orderingChanges: LevelOrderingChange[] = [];
    for (let firstIndex = 0; firstIndex < levels.length; firstIndex += 1) {
      for (
        let secondIndex = firstIndex + 1;
        secondIndex < levels.length;
        secondIndex += 1
      ) {
        const first = levels[firstIndex];
        const second = levels[secondIndex];
        const pooled = relation(
          first.summary.successRate ?? 0,
          second.summary.successRate ?? 0,
        );
        const equalTask = relation(
          first.equalTaskSuccessRate ?? 0,
          second.equalTaskSuccessRate ?? 0,
        );
        const change = orderingChange(pooled, equalTask);
        if (change !== "unchanged") {
          orderingChanges.push({
            first: first.level,
            second: second.level,
            pooled,
            equalTask,
            change,
          });
        }
      }
    }

    const unknownRecords = agentRecords.filter(
      (record) => record.level === null,
    );
    return {
      agentVersion: agent.agentVersion,
      distinctTasks: taskIds.length,
      levels: [...levels].sort(
        (a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level),
      ),
      orderingChanges,
      unknownScores: summarize(unknownRecords),
      unknownScoreTasks: Array.from(
        new Set(unknownRecords.map((record) => record.taskId)),
      ).sort(compareText),
    };
  });

  return { totalRecords: scored.totalRecords, agents };
}

function formatRate(rate: number | null): string {
  return rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;
}

export function formatScoreOutcomeTaskBalanceMarkdown(
  analysis: ScoreOutcomeTaskBalance,
): string {
  const lines = [
    "# Score outcome task balance",
    "",
    `Recorded outcomes: ${analysis.totalRecords}`,
    "Equal task weighting averages each represented task's success rate within each agent version and level.",
  ];
  for (const agent of analysis.agents) {
    lines.push(
      "",
      `## Agent: ${agent.agentVersion}`,
      "",
      `Distinct tasks: ${agent.distinctTasks}`,
      "",
    );
    lines.push(
      "| Level | Trials | Successes | Failures | Pooled rate | Distinct tasks | Equal task rate | Missing task coverage |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    );
    for (const level of agent.levels) {
      lines.push(
        `| ${level.level} | ${level.summary.total} | ${level.summary.successes} | ${level.summary.failures} | ${formatRate(level.summary.successRate)} | ${level.distinctTasks} | ${formatRate(level.equalTaskSuccessRate)} | ${level.missingTaskIds.length} |`,
      );
    }
    lines.push("", "Missing task IDs by level:");
    for (const level of agent.levels) {
      lines.push(
        `- ${level.level}: ${level.missingTaskIds.length ? level.missingTaskIds.join(", ") : "none"}`,
      );
    }
    lines.push("", "Ordering changes after equal task weighting:");
    if (agent.orderingChanges.length === 0) {
      lines.push("- None");
    } else {
      for (const change of agent.orderingChanges) {
        lines.push(
          `- ${change.first} vs ${change.second}: ${change.change} (${change.pooled} pooled, ${change.equalTask} equal task)`,
        );
      }
    }
    lines.push(
      "",
      `Unknown scores kept separate: ${agent.unknownScores.total} trials across ${agent.unknownScoreTasks.length} tasks (${agent.unknownScoreTasks.length ? agent.unknownScoreTasks.join(", ") : "none"}).`,
    );
  }
  return `${lines.join("\n")}\n`;
}
