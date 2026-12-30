import {
  calculateLoadScore,
  type LoadItem,
  type LoadScoreLevel,
} from "../packages/core/src/load-score.ts";

export type TaskOutcome = "success" | "failure";

export type RecordedLoadInput = {
  readonly items: readonly LoadItem[];
  readonly totalContext?: number;
  readonly freeContext?: number;
  readonly residentTokens?: number;
  readonly residentCount?: number;
};

export type RecordedTaskOutcome = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly load: RecordedLoadInput;
  readonly outcome: TaskOutcome;
};

export type AnalyzeOptions = {
  readonly minAgents?: number;
  readonly minDistinctScores?: number;
};

export type OutcomeSummary = {
  readonly total: number;
  readonly successes: number;
  readonly failures: number;
  readonly successRate: number | null;
};

export type ScoredOutcomeRecord = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly outcome: TaskOutcome;
  readonly display: string;
  readonly level: LoadScoreLevel | null;
  readonly itemCount: number;
  readonly tokensUsed: number;
  readonly contextCapacity: number | null;
  readonly percentUsed: number | null;
  readonly rawScore: number | null;
};

export type ScoreGroup = {
  readonly display: string;
  readonly level: LoadScoreLevel;
  readonly summary: OutcomeSummary;
  readonly taskIds: readonly string[];
};

export type LevelGroup = {
  readonly level: LoadScoreLevel;
  readonly summary: OutcomeSummary;
  readonly taskIds: readonly string[];
};

export type UnknownContextGroup = {
  readonly display: "unknown";
  readonly level: null;
  readonly summary: OutcomeSummary;
  readonly taskIds: readonly string[];
  readonly records: readonly ScoredOutcomeRecord[];
};

export type RepeatedTaskLevelSummary = {
  readonly level: LoadScoreLevel;
  readonly summary: OutcomeSummary;
};

export type RepeatedTaskComparison = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly total: number;
  readonly knownLevels: readonly LoadScoreLevel[];
  readonly byLevel: readonly RepeatedTaskLevelSummary[];
  readonly unknownContext: OutcomeSummary;
  readonly contrastingOutcomes: boolean;
};

export type AgentCoverage = {
  readonly distinctKnownScores: number;
  readonly distinctKnownLevels: number;
  readonly unknownContextCount: number;
  readonly sufficientScores: boolean;
};

export type AgentOutcomeAnalysis = {
  readonly agentVersion: string;
  readonly summary: OutcomeSummary;
  readonly byScore: readonly ScoreGroup[];
  readonly byLevel: readonly LevelGroup[];
  readonly unknownContext: UnknownContextGroup;
  readonly repeatedTasks: readonly RepeatedTaskComparison[];
  readonly coverage: AgentCoverage;
};

export type CoverageStatus = {
  readonly sufficient: boolean;
  readonly agentCount: number;
  readonly minAgents: number;
  readonly minDistinctScores: number;
  readonly agentsWithTooFewScores: readonly string[];
  readonly reasons: readonly string[];
};

export type OutcomeAnalysis = {
  readonly multiplier: 5;
  readonly totalRecords: number;
  readonly records: readonly ScoredOutcomeRecord[];
  readonly agents: readonly AgentOutcomeAnalysis[];
  readonly repeatedTasks: readonly RepeatedTaskComparison[];
  readonly unknownContext: UnknownContextGroup;
  readonly coverage: CoverageStatus;
};

const DEFAULT_MULTIPLIER = 5;
const DEFAULT_MIN_AGENTS = 2;
const DEFAULT_MIN_DISTINCT_SCORES = 2;

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

function levelRank(level: LoadScoreLevel): number {
  return LEVEL_ORDER.indexOf(level);
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function positiveInteger(name: string, value: number): number {
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

function summarize(records: readonly ScoredOutcomeRecord[]): OutcomeSummary {
  let successes = 0;
  let failures = 0;
  for (const record of records) {
    if (record.outcome === "success") {
      successes += 1;
    } else {
      failures += 1;
    }
  }
  const total = successes + failures;
  return {
    total,
    successes,
    failures,
    successRate: total === 0 ? null : successes / total,
  };
}

function uniqueSortedTaskIds(
  records: readonly ScoredOutcomeRecord[],
): string[] {
  return Array.from(new Set(records.map((record) => record.taskId))).sort(
    compareText,
  );
}

function buildUnknownContextGroup(
  records: readonly ScoredOutcomeRecord[],
): UnknownContextGroup {
  const unknownRecords = records.filter((record) => record.level === null);
  return {
    display: "unknown",
    level: null,
    summary: summarize(unknownRecords),
    taskIds: uniqueSortedTaskIds(unknownRecords),
    records: unknownRecords,
  };
}

function buildScoreGroups(
  knownRecords: readonly ScoredOutcomeRecord[],
): ScoreGroup[] {
  const grouped = new Map<
    string,
    { level: LoadScoreLevel; records: ScoredOutcomeRecord[] }
  >();
  for (const record of knownRecords) {
    if (record.level === null) continue;
    let bucket = grouped.get(record.display);
    if (!bucket) {
      bucket = { level: record.level, records: [] };
      grouped.set(record.display, bucket);
    }
    bucket.records.push(record);
  }

  return Array.from(grouped.entries())
    .sort(([displayA], [displayB]) => Number(displayA) - Number(displayB))
    .map(([display, bucket]) => ({
      display,
      level: bucket.level,
      summary: summarize(bucket.records),
      taskIds: uniqueSortedTaskIds(bucket.records),
    }));
}

function buildLevelGroups(
  knownRecords: readonly ScoredOutcomeRecord[],
): LevelGroup[] {
  const grouped = new Map<LoadScoreLevel, ScoredOutcomeRecord[]>();
  for (const record of knownRecords) {
    if (record.level === null) continue;
    let bucket = grouped.get(record.level);
    if (!bucket) {
      bucket = [];
      grouped.set(record.level, bucket);
    }
    bucket.push(record);
  }

  return Array.from(grouped.entries())
    .sort(([levelA], [levelB]) => levelRank(levelA) - levelRank(levelB))
    .map(([level, records]) => ({
      level,
      summary: summarize(records),
      taskIds: uniqueSortedTaskIds(records),
    }));
}

function buildRepeatedTasks(
  records: readonly ScoredOutcomeRecord[],
): RepeatedTaskComparison[] {
  const byTask = new Map<string, ScoredOutcomeRecord[]>();
  for (const record of records) {
    const key = JSON.stringify([record.agentVersion, record.taskId]);
    let bucket = byTask.get(key);
    if (!bucket) {
      bucket = [];
      byTask.set(key, bucket);
    }
    bucket.push(record);
  }

  const comparisons: RepeatedTaskComparison[] = [];
  for (const taskRecords of byTask.values()) {
    if (taskRecords.length < 2) continue;

    const { taskId, agentVersion } = taskRecords[0];

    const knownRecords = taskRecords.filter((record) => record.level !== null);
    const unknownRecords = taskRecords.filter(
      (record) => record.level === null,
    );
    const levelBuckets = new Map<LoadScoreLevel, ScoredOutcomeRecord[]>();
    for (const record of knownRecords) {
      if (record.level === null) continue;
      let bucket = levelBuckets.get(record.level);
      if (!bucket) {
        bucket = [];
        levelBuckets.set(record.level, bucket);
      }
      bucket.push(record);
    }

    const byLevel = Array.from(levelBuckets.entries())
      .sort(([levelA], [levelB]) => levelRank(levelA) - levelRank(levelB))
      .map(([level, bucket]) => ({
        level,
        summary: summarize(bucket),
      }));

    const knownSummary = summarize(knownRecords);
    comparisons.push({
      taskId,
      agentVersion,
      total: taskRecords.length,
      knownLevels: byLevel.map((entry) => entry.level),
      byLevel,
      unknownContext: summarize(unknownRecords),
      contrastingOutcomes:
        knownSummary.successes > 0 && knownSummary.failures > 0,
    });
  }

  comparisons.sort(
    (a, b) =>
      compareText(a.agentVersion, b.agentVersion) ||
      compareText(a.taskId, b.taskId),
  );
  return comparisons;
}

function scoreRecord(
  record: RecordedTaskOutcome,
  index: number,
): ScoredOutcomeRecord {
  if (typeof record.taskId !== "string" || record.taskId.trim().length === 0) {
    throw new RangeError(`record ${index}: taskId must not be blank`);
  }
  if (
    typeof record.agentVersion !== "string" ||
    record.agentVersion.trim().length === 0
  ) {
    throw new RangeError(`record ${index}: agentVersion must not be blank`);
  }
  if (record.outcome !== "success" && record.outcome !== "failure") {
    throw new RangeError(
      `record ${index}: outcome must be "success" or "failure"`,
    );
  }
  if (record.load === null || typeof record.load !== "object") {
    throw new RangeError(`record ${index}: load must be an object`);
  }

  // Explicitly omit any multiplier override so calculateLoadScore uses its default of 5.
  const score = calculateLoadScore({
    items: record.load.items,
    totalContext: record.load.totalContext,
    freeContext: record.load.freeContext,
    residentTokens: record.load.residentTokens,
    residentCount: record.load.residentCount,
  });

  return {
    taskId: record.taskId,
    agentVersion: record.agentVersion,
    outcome: record.outcome,
    display: score.display,
    level: score.level,
    itemCount: score.itemCount,
    tokensUsed: score.tokensUsed,
    contextCapacity: score.contextCapacity,
    percentUsed: score.percentUsed,
    rawScore: score.rawScore,
  };
}

export function analyzeScoreOutcomes(
  records: readonly RecordedTaskOutcome[],
  options: AnalyzeOptions = {},
): OutcomeAnalysis {
  const minAgents = positiveInteger(
    "minAgents",
    options.minAgents ?? DEFAULT_MIN_AGENTS,
  );
  const minDistinctScores = positiveInteger(
    "minDistinctScores",
    options.minDistinctScores ?? DEFAULT_MIN_DISTINCT_SCORES,
  );

  const scoredRecords = records.map((record, index) =>
    scoreRecord(record, index),
  );

  const recordsByAgent = new Map<string, ScoredOutcomeRecord[]>();
  for (const record of scoredRecords) {
    let bucket = recordsByAgent.get(record.agentVersion);
    if (!bucket) {
      bucket = [];
      recordsByAgent.set(record.agentVersion, bucket);
    }
    bucket.push(record);
  }

  const agents: AgentOutcomeAnalysis[] = Array.from(recordsByAgent.entries())
    .sort(([versionA], [versionB]) => compareText(versionA, versionB))
    .map(([agentVersion, agentRecords]) => {
      const knownRecords = agentRecords.filter(
        (record) => record.level !== null,
      );
      const byScore = buildScoreGroups(knownRecords);
      const byLevel = buildLevelGroups(knownRecords);
      const unknownContext = buildUnknownContextGroup(agentRecords);
      const repeatedTasks = buildRepeatedTasks(agentRecords);

      return {
        agentVersion,
        summary: summarize(knownRecords),
        byScore,
        byLevel,
        unknownContext,
        repeatedTasks,
        coverage: {
          distinctKnownScores: byScore.length,
          distinctKnownLevels: byLevel.length,
          unknownContextCount: unknownContext.summary.total,
          sufficientScores: byScore.length >= minDistinctScores,
        },
      };
    });

  const agentsWithTooFewScores = agents
    .filter((agent) => !agent.coverage.sufficientScores)
    .map((agent) => agent.agentVersion);

  const reasons: string[] = [];
  if (agents.length < minAgents) {
    reasons.push(
      `fewer than ${minAgents} agent versions represented (${agents.length})`,
    );
  }
  if (agentsWithTooFewScores.length > 0) {
    reasons.push(
      `too few distinct known scores (minimum ${minDistinctScores}) for: ${agentsWithTooFewScores.join(", ")}`,
    );
  }

  return {
    multiplier: DEFAULT_MULTIPLIER,
    totalRecords: scoredRecords.length,
    records: scoredRecords,
    agents,
    repeatedTasks: buildRepeatedTasks(scoredRecords),
    unknownContext: buildUnknownContextGroup(scoredRecords),
    coverage: {
      sufficient: reasons.length === 0,
      agentCount: agents.length,
      minAgents,
      minDistinctScores,
      agentsWithTooFewScores,
      reasons,
    },
  };
}

function formatRate(rate: number | null): string {
  if (rate === null) return "n/a";
  return `${(rate * 100).toFixed(1)}%`;
}

export function formatOutcomeAnalysisMarkdown(
  analysis: OutcomeAnalysis,
): string {
  const lines: string[] = [
    "# Load score outcome analysis",
    "",
    `Multiplier: ${analysis.multiplier} (default)`,
    `Recorded outcomes: ${analysis.totalRecords}`,
    `Coverage sufficient: ${analysis.coverage.sufficient ? "yes" : "no"}`,
  ];

  if (!analysis.coverage.sufficient) {
    lines.push("", "## Coverage gaps", "");
    for (const reason of analysis.coverage.reasons) {
      lines.push(`- ${reason}`);
    }
  }

  for (const agent of analysis.agents) {
    lines.push("", `## Agent: ${escapeCell(agent.agentVersion)}`, "");
    if (agent.byScore.length === 0) {
      lines.push("No outcomes with known context.");
    } else {
      lines.push(
        "### By displayed score",
        "",
        "| Score | Level | Samples | Successes | Failures | Success rate | Tasks |",
        "| --- | --- | --- | --- | --- | --- | --- |",
      );
      for (const group of agent.byScore) {
        lines.push(
          `| ${group.display} | ${group.level} | ${group.summary.total} | ${group.summary.successes} | ${group.summary.failures} | ${formatRate(group.summary.successRate)} | ${group.taskIds.map(escapeCell).join(", ")} |`,
        );
      }

      lines.push(
        "",
        "### By warning level",
        "",
        "| Level | Samples | Successes | Failures | Success rate | Tasks |",
        "| --- | --- | --- | --- | --- | --- |",
      );
      for (const group of agent.byLevel) {
        lines.push(
          `| ${group.level} | ${group.summary.total} | ${group.summary.successes} | ${group.summary.failures} | ${formatRate(group.summary.successRate)} | ${group.taskIds.map(escapeCell).join(", ")} |`,
        );
      }
    }

    if (agent.unknownContext.summary.total > 0) {
      lines.push(
        "",
        `### Unknown context (separate)`,
        "",
        `Samples: ${agent.unknownContext.summary.total} (${agent.unknownContext.summary.successes} succeeded, ${agent.unknownContext.summary.failures} failed, rate ${formatRate(agent.unknownContext.summary.successRate)})`,
      );
    }
  }

  lines.push("", "## Repeated tasks across levels", "");
  if (analysis.repeatedTasks.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Agent | Task | Level | Samples | Successes | Failures | Success rate | Contrasting |",
      "| --- | --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const task of analysis.repeatedTasks) {
      for (const levelEntry of task.byLevel) {
        lines.push(
          `| ${escapeCell(task.agentVersion)} | ${escapeCell(task.taskId)} | ${levelEntry.level} | ${levelEntry.summary.total} | ${levelEntry.summary.successes} | ${levelEntry.summary.failures} | ${formatRate(levelEntry.summary.successRate)} | ${task.contrastingOutcomes ? "yes" : "no"} |`,
        );
      }
      if (task.unknownContext.total > 0) {
        lines.push(
          `| ${escapeCell(task.agentVersion)} | ${escapeCell(task.taskId)} | unknown (separate) | ${task.unknownContext.total} | ${task.unknownContext.successes} | ${task.unknownContext.failures} | ${formatRate(task.unknownContext.successRate)} | n/a |`,
        );
      }
    }
  }

  lines.push("", "## Unknown context totals", "");
  if (analysis.unknownContext.summary.total === 0) {
    lines.push("None");
  } else {
    lines.push(
      `Samples: ${analysis.unknownContext.summary.total} (${analysis.unknownContext.summary.successes} succeeded, ${analysis.unknownContext.summary.failures} failed, rate ${formatRate(analysis.unknownContext.summary.successRate)})`,
    );
  }

  return `${lines.join("\n")}\n`;
}
