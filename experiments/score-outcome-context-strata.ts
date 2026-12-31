import type { LoadScoreLevel } from "../packages/core/src/load-score.ts";
import {
  analyzeScoreOutcomes,
  type OutcomeSummary,
  type RecordedTaskOutcome,
} from "./score-outcomes.ts";

export type ContextStratum =
  | "total-context"
  | "free-space-no-residents"
  | "free-space-with-residents"
  | "unknown-context";
export type ContextTrend =
  "decreasing" | "increasing" | "flat" | "mixed" | "insufficient";
export type TrendEffect =
  "baseline" | "persists" | "disappears" | "reverses" | "not-assessable";

export type ContextLevelSummary = {
  readonly level: LoadScoreLevel;
  readonly summary: OutcomeSummary;
};
export type ContextTaskComparison = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly byLevel: readonly ContextLevelSummary[];
};
export type ContextStratumAnalysis = {
  readonly stratum: ContextStratum;
  readonly total: number;
  readonly byLevel: readonly ContextLevelSummary[];
  readonly trend: ContextTrend;
  readonly effect: TrendEffect;
  readonly unknownContext: OutcomeSummary;
  readonly repeatedTasks: readonly ContextTaskComparison[];
};
export type ScoreOutcomeContextStrata = {
  readonly totalRecords: number;
  readonly pooledTotalContextTrend: ContextTrend;
  readonly strata: readonly ContextStratumAnalysis[];
};

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];
const STRATA: readonly ContextStratum[] = [
  "total-context",
  "free-space-no-residents",
  "free-space-with-residents",
  "unknown-context",
];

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

function trend(levels: readonly ContextLevelSummary[]): ContextTrend {
  if (levels.length < 2) return "insufficient";
  const rates = [...levels]
    .sort((a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level))
    .map((entry) => entry.summary.successRate as number);
  const down = rates.every(
    (rate, index) => index === 0 || rate <= rates[index - 1],
  );
  const up = rates.every(
    (rate, index) => index === 0 || rate >= rates[index - 1],
  );
  if (down && up) return "flat";
  if (down) return "decreasing";
  if (up) return "increasing";
  return "mixed";
}

function contextOf(record: RecordedTaskOutcome): ContextStratum {
  if (record.load.freeContext !== undefined) {
    const hasResidents =
      (record.load.residentCount ?? 0) > 0 ||
      record.load.items.some((item) => item.resident === true);
    return hasResidents
      ? "free-space-with-residents"
      : "free-space-no-residents";
  }
  if (record.load.totalContext !== undefined) return "total-context";
  return "unknown-context";
}

function effect(baseline: ContextTrend, current: ContextTrend): TrendEffect {
  if (baseline !== "decreasing" && baseline !== "increasing")
    return "not-assessable";
  if (current === "insufficient") return "not-assessable";
  if (current === baseline) return "persists";
  if (current === "decreasing" || current === "increasing") return "reverses";
  return "disappears";
}

export function analyzeScoreOutcomeContextStrata(
  records: readonly RecordedTaskOutcome[],
): ScoreOutcomeContextStrata {
  const scored = analyzeScoreOutcomes(records);
  const strata = STRATA.map((stratum): ContextStratumAnalysis => {
    const selected = scored.records.filter(
      (_, index) => contextOf(records[index]) === stratum,
    );
    const byLevelMap = new Map<LoadScoreLevel, typeof selected>();
    for (const record of selected) {
      if (record.level === null) continue;
      const bucket = byLevelMap.get(record.level) ?? [];
      bucket.push(record);
      byLevelMap.set(record.level, bucket);
    }
    const byLevel = LEVEL_ORDER.flatMap((level) => {
      const bucket = byLevelMap.get(level);
      return bucket ? [{ level, summary: summarize(bucket) }] : [];
    });
    const tasks = new Map<string, typeof selected>();
    for (const record of selected) {
      const key = JSON.stringify([record.agentVersion, record.taskId]);
      const bucket = tasks.get(key) ?? [];
      bucket.push(record);
      tasks.set(key, bucket);
    }
    const repeatedTasks = Array.from(tasks.values())
      .filter(
        (bucket) => new Set(bucket.map((record) => record.level)).size > 1,
      )
      .map((bucket): ContextTaskComparison => ({
        taskId: bucket[0].taskId,
        agentVersion: bucket[0].agentVersion,
        byLevel: LEVEL_ORDER.flatMap((level) => {
          const atLevel = bucket.filter((record) => record.level === level);
          return atLevel.length ? [{ level, summary: summarize(atLevel) }] : [];
        }),
      }))
      .sort(
        (a, b) =>
          compareText(a.agentVersion, b.agentVersion) ||
          compareText(a.taskId, b.taskId),
      );
    const unknownRecords = selected.filter((record) => record.level === null);
    return {
      stratum,
      total: selected.length,
      byLevel,
      trend: trend(byLevel),
      effect: "baseline",
      unknownContext: summarize(unknownRecords),
      repeatedTasks,
    };
  });
  const pooledTotalContextTrend = strata[0].trend;
  return {
    totalRecords: records.length,
    pooledTotalContextTrend,
    strata: strata.map((entry, index) => ({
      ...entry,
      effect:
        index === 0 ? "baseline" : effect(pooledTotalContextTrend, entry.trend),
    })),
  };
}

function formatRate(rate: number | null): string {
  return rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;
}

export function formatScoreOutcomeContextStrataMarkdown(
  analysis: ScoreOutcomeContextStrata,
): string {
  const lines = [
    "# Score outcome context strata",
    "",
    `Recorded outcomes: ${analysis.totalRecords}`,
    `Pooled total-context trend: ${analysis.pooledTotalContextTrend}`,
  ];
  for (const stratum of analysis.strata) {
    lines.push(
      "",
      `## ${stratum.stratum}`,
      "",
      `Samples: ${stratum.total}; trend: ${stratum.trend}; pooled comparison: ${stratum.effect}`,
      "",
      "| Level | Samples | Successes | Failures | Success rate |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const group of stratum.byLevel) {
      lines.push(
        `| ${group.level} | ${group.summary.total} | ${group.summary.successes} | ${group.summary.failures} | ${formatRate(group.summary.successRate)} |`,
      );
    }
    if (stratum.byLevel.length === 0) lines.push("| none | 0 | 0 | 0 | n/a |");
    lines.push(`Unknown context records: ${stratum.unknownContext.total}.`);
    lines.push("", "Same task and agent version across levels:");
    if (stratum.repeatedTasks.length === 0)
      lines.push("- No repeated comparisons");
    for (const task of stratum.repeatedTasks) {
      lines.push(
        `- ${task.agentVersion}, ${task.taskId}: ${task.byLevel.map((item) => `${item.level} ${formatRate(item.summary.successRate)} (n=${item.summary.total})`).join("; ")}`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
