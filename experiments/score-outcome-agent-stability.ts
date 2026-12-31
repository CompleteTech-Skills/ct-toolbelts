import type { LoadScoreLevel } from "../packages/core/src/load-score.ts";
import {
  analyzeScoreOutcomes,
  type AnalyzeOptions,
  type OutcomeAnalysis,
  type RecordedTaskOutcome,
} from "./score-outcomes.ts";

export type StabilityLevelSummary = {
  readonly level: LoadScoreLevel;
  readonly total: number;
  readonly successes: number;
  readonly failures: number;
  readonly successRate: number | null;
};

export type LevelTrend =
  "decreasing" | "increasing" | "flat" | "mixed" | "insufficient";
export type TrendEffect =
  "baseline" | "persists" | "disappears" | "reverses" | "not-assessable";

export type StabilityScenario = {
  readonly excludedAgentVersion: string | null;
  readonly totalRecords: number;
  readonly knownContextRecords: number;
  readonly analysis: OutcomeAnalysis;
  readonly byLevel: readonly StabilityLevelSummary[];
  readonly trend: LevelTrend;
  readonly effect: TrendEffect;
};

export type ScoreOutcomeAgentStability = {
  readonly baseline: StabilityScenario;
  readonly leaveOneAgentOut: readonly StabilityScenario[];
};

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function levelSummaries(analysis: OutcomeAnalysis): StabilityLevelSummary[] {
  const counts = new Map<
    LoadScoreLevel,
    { total: number; successes: number }
  >();
  for (const record of analysis.records) {
    if (record.level === null) continue;
    const count = counts.get(record.level) ?? { total: 0, successes: 0 };
    count.total += 1;
    if (record.outcome === "success") count.successes += 1;
    counts.set(record.level, count);
  }
  return LEVEL_ORDER.flatMap((level) => {
    const count = counts.get(level);
    if (!count) return [];
    return [
      {
        level,
        total: count.total,
        successes: count.successes,
        failures: count.total - count.successes,
        successRate: count.successes / count.total,
      },
    ];
  });
}

function classifyTrend(levels: readonly StabilityLevelSummary[]): LevelTrend {
  if (levels.length < 2) return "insufficient";
  const rates = levels.map((level) => level.successRate as number);
  const nonIncreasing = rates.every(
    (rate, index) => index === 0 || rate <= rates[index - 1],
  );
  const nonDecreasing = rates.every(
    (rate, index) => index === 0 || rate >= rates[index - 1],
  );
  if (nonIncreasing && nonDecreasing) return "flat";
  if (nonIncreasing) return "decreasing";
  if (nonDecreasing) return "increasing";
  return "mixed";
}

function scenario(
  records: readonly RecordedTaskOutcome[],
  excludedAgentVersion: string | null,
  options: AnalyzeOptions,
  baselineTrend?: LevelTrend,
): StabilityScenario {
  const analysis = analyzeScoreOutcomes(records, options);
  const byLevel = levelSummaries(analysis);
  const trend = classifyTrend(byLevel);
  let effect: TrendEffect = "baseline";
  if (baselineTrend !== undefined) {
    if (baselineTrend !== "decreasing" && baselineTrend !== "increasing") {
      effect = "not-assessable";
    } else if (trend === "insufficient") {
      effect = "not-assessable";
    } else if (trend === baselineTrend) {
      effect = "persists";
    } else if (trend === "decreasing" || trend === "increasing") {
      effect = "reverses";
    } else {
      effect = "disappears";
    }
  }
  return {
    excludedAgentVersion,
    totalRecords: analysis.totalRecords,
    knownContextRecords: analysis.records.filter(
      (record) => record.level !== null,
    ).length,
    analysis,
    byLevel,
    trend,
    effect,
  };
}

export function analyzeScoreOutcomeAgentStability(
  records: readonly RecordedTaskOutcome[],
  options: AnalyzeOptions = {},
): ScoreOutcomeAgentStability {
  const baseline = scenario(records, null, options);
  const agentVersions = [
    ...new Set(records.map((record) => record.agentVersion)),
  ].sort(compareText);
  const leaveOneAgentOut = agentVersions.map((excludedAgentVersion) =>
    scenario(
      records.filter((record) => record.agentVersion !== excludedAgentVersion),
      excludedAgentVersion,
      options,
      baseline.trend,
    ),
  );
  return { baseline, leaveOneAgentOut };
}

function formatRate(rate: number | null): string {
  return rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;
}

export function formatScoreOutcomeAgentStabilityMarkdown(
  report: ScoreOutcomeAgentStability,
): string {
  const lines = [
    "# Score outcome agent stability",
    "",
    "Recorded outcomes only; this analysis does not recommend changing defaults.",
  ];
  const scenarios = [report.baseline, ...report.leaveOneAgentOut];
  for (const current of scenarios) {
    const title =
      current.excludedAgentVersion === null
        ? "All recorded agents"
        : `Leaving out ${current.excludedAgentVersion}`;
    lines.push(
      "",
      `## ${title}`,
      "",
      `Records: ${current.totalRecords}; known-context records: ${current.knownContextRecords}; represented agents: ${current.analysis.coverage.agentCount}; trend: ${current.trend}; result: ${current.effect}`,
      `Coverage sufficient: ${current.analysis.coverage.sufficient ? "yes" : "no"}`,
      "",
      "| Level | Samples | Successes | Failures | Success rate |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const group of current.byLevel) {
      lines.push(
        `| ${group.level} | ${group.total} | ${group.successes} | ${group.failures} | ${formatRate(group.successRate)} |`,
      );
    }
    if (current.byLevel.length === 0) lines.push("| none | 0 | 0 | 0 | n/a |");
    if (!current.analysis.coverage.sufficient) {
      lines.push(
        "",
        "Coverage gaps:",
        ...current.analysis.coverage.reasons.map((reason) => `- ${reason}`),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
