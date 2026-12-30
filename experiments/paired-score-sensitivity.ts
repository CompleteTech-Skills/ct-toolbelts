import {
  calculateLoadScore,
  type LoadScoreLevel,
} from "../packages/core/src/load-score.ts";
import {
  analyzeScoreOutcomes,
  type AnalyzeOptions,
  type OutcomeAnalysis,
  type OutcomeSummary,
  type RecordedTaskOutcome,
  type TaskOutcome,
} from "./score-outcomes.ts";

export type PairedScoreSensitivityOptions = AnalyzeOptions & {
  readonly alternativeMultipliers: readonly number[];
};

export type ScoreSnapshot = {
  readonly display: string;
  readonly level: LoadScoreLevel | null;
  readonly itemCount: number;
  readonly tokensUsed: number;
  readonly contextCapacity: number | null;
  readonly percentUsed: number | null;
  readonly rawScore: number | null;
};

export type PairedRecordComparison = {
  readonly recordIndex: number;
  readonly taskId: string;
  readonly agentVersion: string;
  readonly outcome: TaskOutcome;
  readonly baseline: ScoreSnapshot;
  readonly alternative: ScoreSnapshot;
  readonly movedDisplay: boolean;
  readonly movedLevel: boolean;
};

export type MovedCounts = {
  readonly total: number;
  readonly successes: number;
  readonly failures: number;
};

export type LevelTransition = {
  readonly from: LoadScoreLevel;
  readonly to: LoadScoreLevel;
  readonly total: number;
  readonly successes: number;
  readonly failures: number;
};

export type OrderingRelation = "harder-failed" | "easier-failed" | "tied";

export type OrderingChange =
  "unchanged" | "reversed" | "became-tied" | "untied";

export type OrderingChangeCounts = {
  readonly unchanged: number;
  readonly reversed: number;
  readonly becameTied: number;
  readonly untied: number;
};

export type ContrastingPairComparison = {
  readonly successRecordIndex: number;
  readonly failureRecordIndex: number;
  readonly baselineSuccessDisplay: string;
  readonly baselineFailureDisplay: string;
  readonly alternativeSuccessDisplay: string;
  readonly alternativeFailureDisplay: string;
  readonly baselineSuccessLevel: LoadScoreLevel;
  readonly baselineFailureLevel: LoadScoreLevel;
  readonly alternativeSuccessLevel: LoadScoreLevel;
  readonly alternativeFailureLevel: LoadScoreLevel;
  readonly scoreRelation: {
    readonly baseline: OrderingRelation;
    readonly alternative: OrderingRelation;
    readonly change: OrderingChange;
  };
  readonly levelRelation: {
    readonly baseline: OrderingRelation;
    readonly alternative: OrderingRelation;
    readonly change: OrderingChange;
  };
};

export type OrderingSummary = {
  readonly comparablePairs: number;
  readonly score: OrderingChangeCounts;
  readonly level: OrderingChangeCounts;
};

export type RepeatedTaskPairedComparison = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly total: number;
  readonly knownCount: number;
  readonly unknownContext: OutcomeSummary;
  readonly movedCounts: MovedCounts;
  readonly levelMoves: readonly PairedRecordComparison[];
  readonly levelTransitions: readonly LevelTransition[];
  readonly comparisonStatus: "comparable" | "insufficient";
  readonly insufficientReason: string | null;
  readonly pairs: readonly ContrastingPairComparison[];
  readonly orderingSummary: OrderingSummary;
};

export type UnknownPairedGroup = {
  readonly display: "unknown";
  readonly level: null;
  readonly summary: OutcomeSummary;
  readonly taskIds: readonly string[];
  readonly recordIndices: readonly number[];
};

export type AgentPairedComparison = {
  readonly agentVersion: string;
  readonly totalRecords: number;
  readonly knownCount: number;
  readonly distinctBaselineScores: number;
  readonly distinctAlternativeScores: number;
  readonly movedCounts: MovedCounts;
  readonly levelTransitions: readonly LevelTransition[];
  readonly unknownContext: UnknownPairedGroup;
  readonly repeatedTasks: readonly RepeatedTaskPairedComparison[];
  readonly orderingSummary: OrderingSummary;
  readonly sufficientBaselineScores: boolean;
  readonly sufficientAlternativeScores: boolean;
  readonly insufficientReasons: readonly string[];
};

export type PairedCoverageStatus = {
  readonly sufficient: boolean;
  readonly agentCount: number;
  readonly minAgents: number;
  readonly minDistinctScores: number;
  readonly agentsWithTooFewBaselineScores: readonly string[];
  readonly agentsWithTooFewAlternativeScores: readonly string[];
  readonly agentsWithoutComparableRepeatedTasks: readonly string[];
  readonly comparableRepeatedTaskCount: number;
  readonly insufficientRepeatedTaskCount: number;
  readonly unknownContextCount: number;
  readonly reasons: readonly string[];
};

export type PairedMultiplierComparison = {
  readonly baselineMultiplier: 5;
  readonly alternativeMultiplier: number;
  readonly records: readonly PairedRecordComparison[];
  readonly agents: readonly AgentPairedComparison[];
  readonly repeatedTasks: readonly RepeatedTaskPairedComparison[];
  readonly levelTransitions: readonly LevelTransition[];
  readonly movedCounts: MovedCounts;
  readonly orderingSummary: OrderingSummary;
  readonly unknownContext: UnknownPairedGroup;
  readonly coverage: PairedCoverageStatus;
};

export type PairedScoreSensitivityReport = {
  readonly baselineMultiplier: 5;
  readonly alternativeMultipliers: readonly number[];
  readonly totalRecords: number;
  readonly baseline: OutcomeAnalysis;
  readonly comparisons: readonly PairedMultiplierComparison[];
};

const BASELINE_MULTIPLIER = 5;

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

function validateAlternativeMultipliers(
  multipliers: readonly number[],
): number[] {
  if (!Array.isArray(multipliers) || multipliers.length === 0) {
    throw new RangeError(
      "alternativeMultipliers must be a non-empty array of finite non-negative numbers",
    );
  }
  const validated: number[] = [];
  for (let i = 0; i < multipliers.length; i += 1) {
    const value = multipliers[i];
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new RangeError(
        `alternativeMultipliers[${i}] must be a finite non-negative number`,
      );
    }
    validated.push(value === 0 ? 0 : value);
  }
  return validated;
}

function parseDisplayTenths(display: string): bigint {
  const [whole, frac = ""] = display.split(".");
  return BigInt(whole) * 10n + BigInt(frac.padEnd(1, "0"));
}

function compareRelation(
  failureRank: bigint,
  successRank: bigint,
): OrderingRelation {
  if (failureRank > successRank) return "harder-failed";
  if (failureRank < successRank) return "easier-failed";
  return "tied";
}

function classifyOrderingChange(
  baseline: OrderingRelation,
  alternative: OrderingRelation,
): OrderingChange {
  if (baseline === alternative) return "unchanged";
  if (baseline === "tied") return "untied";
  if (alternative === "tied") return "became-tied";
  return "reversed";
}

function summarizeOutcomes(
  records: readonly { readonly outcome: TaskOutcome }[],
): OutcomeSummary {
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

function countMoved(records: readonly PairedRecordComparison[]): MovedCounts {
  let successes = 0;
  let failures = 0;
  for (const record of records) {
    if (!record.movedLevel) continue;
    if (record.outcome === "success") {
      successes += 1;
    } else {
      failures += 1;
    }
  }
  return {
    total: successes + failures,
    successes,
    failures,
  };
}

function buildLevelTransitions(
  records: readonly PairedRecordComparison[],
): LevelTransition[] {
  const buckets = new Map<
    string,
    {
      from: LoadScoreLevel;
      to: LoadScoreLevel;
      successes: number;
      failures: number;
    }
  >();

  for (const record of records) {
    if (!record.movedLevel) continue;
    const from = record.baseline.level;
    const to = record.alternative.level;
    if (from === null || to === null) continue;
    const key = `${from}->${to}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { from, to, successes: 0, failures: 0 };
      buckets.set(key, bucket);
    }
    if (record.outcome === "success") {
      bucket.successes += 1;
    } else {
      bucket.failures += 1;
    }
  }

  return Array.from(buckets.values())
    .sort(
      (a, b) =>
        levelRank(a.from) - levelRank(b.from) ||
        levelRank(a.to) - levelRank(b.to),
    )
    .map((bucket) => ({
      from: bucket.from,
      to: bucket.to,
      total: bucket.successes + bucket.failures,
      successes: bucket.successes,
      failures: bucket.failures,
    }));
}

function buildUnknownPairedGroup(
  records: readonly PairedRecordComparison[],
): UnknownPairedGroup {
  const unknown = records.filter(
    (record) =>
      record.baseline.level === null || record.alternative.level === null,
  );
  const taskIds = Array.from(new Set(unknown.map((r) => r.taskId))).sort(
    compareText,
  );
  return {
    display: "unknown",
    level: null,
    summary: summarizeOutcomes(unknown),
    taskIds,
    recordIndices: unknown.map((r) => r.recordIndex),
  };
}

function emptyChangeCounts(): {
  unchanged: number;
  reversed: number;
  becameTied: number;
  untied: number;
} {
  return {
    unchanged: 0,
    reversed: 0,
    becameTied: 0,
    untied: 0,
  };
}

function incrementChangeCount(
  target: {
    unchanged: number;
    reversed: number;
    becameTied: number;
    untied: number;
  },
  change: OrderingChange,
): void {
  if (change === "unchanged") {
    target.unchanged += 1;
  } else if (change === "reversed") {
    target.reversed += 1;
  } else if (change === "became-tied") {
    target.becameTied += 1;
  } else {
    target.untied += 1;
  }
}

function summarizeOrdering(
  pairs: readonly ContrastingPairComparison[],
): OrderingSummary {
  const score = emptyChangeCounts();
  const level = emptyChangeCounts();
  for (const pair of pairs) {
    incrementChangeCount(score, pair.scoreRelation.change);
    incrementChangeCount(level, pair.levelRelation.change);
  }
  return {
    comparablePairs: pairs.length,
    score,
    level,
  };
}

function aggregateOrderingSummaries(
  summaries: readonly OrderingSummary[],
): OrderingSummary {
  let comparablePairs = 0;
  const score = emptyChangeCounts();
  const level = emptyChangeCounts();
  for (const summary of summaries) {
    comparablePairs += summary.comparablePairs;
    score.unchanged += summary.score.unchanged;
    score.reversed += summary.score.reversed;
    score.becameTied += summary.score.becameTied;
    score.untied += summary.score.untied;
    level.unchanged += summary.level.unchanged;
    level.reversed += summary.level.reversed;
    level.becameTied += summary.level.becameTied;
    level.untied += summary.level.untied;
  }
  return {
    comparablePairs,
    score,
    level,
  };
}

function buildContrastingPairs(
  knownRecords: readonly PairedRecordComparison[],
): ContrastingPairComparison[] {
  const successes = knownRecords.filter((r) => r.outcome === "success");
  const failures = knownRecords.filter((r) => r.outcome === "failure");
  const pairs: ContrastingPairComparison[] = [];

  for (const success of successes) {
    const bSuccessLevel = success.baseline.level;
    const aSuccessLevel = success.alternative.level;
    if (bSuccessLevel === null || aSuccessLevel === null) continue;

    for (const failure of failures) {
      const bFailureLevel = failure.baseline.level;
      const aFailureLevel = failure.alternative.level;
      if (bFailureLevel === null || aFailureLevel === null) continue;

      const baseScoreRel = compareRelation(
        parseDisplayTenths(failure.baseline.display),
        parseDisplayTenths(success.baseline.display),
      );
      const altScoreRel = compareRelation(
        parseDisplayTenths(failure.alternative.display),
        parseDisplayTenths(success.alternative.display),
      );

      const baseLevelRel = compareRelation(
        BigInt(levelRank(bFailureLevel)),
        BigInt(levelRank(bSuccessLevel)),
      );
      const altLevelRel = compareRelation(
        BigInt(levelRank(aFailureLevel)),
        BigInt(levelRank(aSuccessLevel)),
      );

      pairs.push({
        successRecordIndex: success.recordIndex,
        failureRecordIndex: failure.recordIndex,
        baselineSuccessDisplay: success.baseline.display,
        baselineFailureDisplay: failure.baseline.display,
        alternativeSuccessDisplay: success.alternative.display,
        alternativeFailureDisplay: failure.alternative.display,
        baselineSuccessLevel: bSuccessLevel,
        baselineFailureLevel: bFailureLevel,
        alternativeSuccessLevel: aSuccessLevel,
        alternativeFailureLevel: aFailureLevel,
        scoreRelation: {
          baseline: baseScoreRel,
          alternative: altScoreRel,
          change: classifyOrderingChange(baseScoreRel, altScoreRel),
        },
        levelRelation: {
          baseline: baseLevelRel,
          alternative: altLevelRel,
          change: classifyOrderingChange(baseLevelRel, altLevelRel),
        },
      });
    }
  }

  return pairs;
}

function buildRepeatedTaskComparisons(
  records: readonly PairedRecordComparison[],
): RepeatedTaskPairedComparison[] {
  const byTask = new Map<string, PairedRecordComparison[]>();
  for (const record of records) {
    const key = JSON.stringify([record.agentVersion, record.taskId]);
    let bucket = byTask.get(key);
    if (!bucket) {
      bucket = [];
      byTask.set(key, bucket);
    }
    bucket.push(record);
  }

  const comparisons: RepeatedTaskPairedComparison[] = [];
  for (const taskRecords of byTask.values()) {
    if (taskRecords.length < 2) continue;
    const { taskId, agentVersion } = taskRecords[0];
    const knownRecords = taskRecords.filter(
      (r) => r.baseline.level !== null && r.alternative.level !== null,
    );
    const unknownRecords = taskRecords.filter(
      (r) => r.baseline.level === null || r.alternative.level === null,
    );
    const levelMoves = taskRecords.filter((r) => r.movedLevel);
    const pairs = buildContrastingPairs(knownRecords);

    let comparisonStatus: "comparable" | "insufficient" = "comparable";
    let insufficientReason: string | null = null;
    if (knownRecords.length < 2) {
      comparisonStatus = "insufficient";
      insufficientReason = "fewer than 2 known-context records";
    } else if (pairs.length === 0) {
      comparisonStatus = "insufficient";
      insufficientReason = "no contrasting outcomes with known context";
    }

    comparisons.push({
      taskId,
      agentVersion,
      total: taskRecords.length,
      knownCount: knownRecords.length,
      unknownContext: summarizeOutcomes(unknownRecords),
      movedCounts: countMoved(taskRecords),
      levelMoves,
      levelTransitions: buildLevelTransitions(taskRecords),
      comparisonStatus,
      insufficientReason,
      pairs,
      orderingSummary: summarizeOrdering(pairs),
    });
  }

  comparisons.sort(
    (a, b) =>
      compareText(a.agentVersion, b.agentVersion) ||
      compareText(a.taskId, b.taskId),
  );
  return comparisons;
}

function compareWithMultiplier(
  records: readonly RecordedTaskOutcome[],
  baseline: OutcomeAnalysis,
  alternativeMultiplier: number,
): PairedMultiplierComparison {
  const pairedRecords: PairedRecordComparison[] = records.map(
    (record, index) => {
      const baseRecord = baseline.records[index];
      // Explicitly pass the caller-supplied alternative multiplier, ignoring any load.multiplier field.
      const altScore = calculateLoadScore({
        items: record.load.items,
        totalContext: record.load.totalContext,
        freeContext: record.load.freeContext,
        residentTokens: record.load.residentTokens,
        residentCount: record.load.residentCount,
        multiplier: alternativeMultiplier,
      });

      const baseSnapshot: ScoreSnapshot = {
        display: baseRecord.display,
        level: baseRecord.level,
        itemCount: baseRecord.itemCount,
        tokensUsed: baseRecord.tokensUsed,
        contextCapacity: baseRecord.contextCapacity,
        percentUsed: baseRecord.percentUsed,
        rawScore: baseRecord.rawScore,
      };
      const altSnapshot: ScoreSnapshot = {
        display: altScore.display,
        level: altScore.level,
        itemCount: altScore.itemCount,
        tokensUsed: altScore.tokensUsed,
        contextCapacity: altScore.contextCapacity,
        percentUsed: altScore.percentUsed,
        rawScore: altScore.rawScore,
      };

      return {
        recordIndex: index,
        taskId: record.taskId,
        agentVersion: record.agentVersion,
        outcome: record.outcome,
        baseline: baseSnapshot,
        alternative: altSnapshot,
        movedDisplay: baseSnapshot.display !== altSnapshot.display,
        movedLevel: baseSnapshot.level !== altSnapshot.level,
      };
    },
  );

  const byAgent = new Map<string, PairedRecordComparison[]>();
  for (const record of pairedRecords) {
    let bucket = byAgent.get(record.agentVersion);
    if (!bucket) {
      bucket = [];
      byAgent.set(record.agentVersion, bucket);
    }
    bucket.push(record);
  }

  const { minAgents, minDistinctScores } = baseline.coverage;

  const agents: AgentPairedComparison[] = Array.from(byAgent.entries())
    .sort(([a], [b]) => compareText(a, b))
    .map(([agentVersion, agentRecords]) => {
      const known = agentRecords.filter(
        (r) => r.baseline.level !== null && r.alternative.level !== null,
      );
      const distinctBaselineScores = new Set(
        known.map((r) => r.baseline.display),
      ).size;
      const distinctAlternativeScores = new Set(
        known.map((r) => r.alternative.display),
      ).size;
      const repeatedTasks = buildRepeatedTaskComparisons(agentRecords);
      const sufficientBaselineScores =
        distinctBaselineScores >= minDistinctScores;
      const sufficientAlternativeScores =
        distinctAlternativeScores >= minDistinctScores;

      const insufficientReasons: string[] = [];
      if (!sufficientBaselineScores) {
        insufficientReasons.push(
          `too few distinct baseline scores (minimum ${minDistinctScores}, got ${distinctBaselineScores})`,
        );
      }
      if (!sufficientAlternativeScores) {
        insufficientReasons.push(
          `too few distinct alternative scores (minimum ${minDistinctScores}, got ${distinctAlternativeScores})`,
        );
      }
      if (!repeatedTasks.some((t) => t.comparisonStatus === "comparable")) {
        insufficientReasons.push(
          "no comparable repeated tasks with contrasting known-context outcomes",
        );
      }

      return {
        agentVersion,
        totalRecords: agentRecords.length,
        knownCount: known.length,
        distinctBaselineScores,
        distinctAlternativeScores,
        movedCounts: countMoved(agentRecords),
        levelTransitions: buildLevelTransitions(agentRecords),
        unknownContext: buildUnknownPairedGroup(agentRecords),
        repeatedTasks,
        orderingSummary: aggregateOrderingSummaries(
          repeatedTasks.map((t) => t.orderingSummary),
        ),
        sufficientBaselineScores,
        sufficientAlternativeScores,
        insufficientReasons,
      };
    });

  const repeatedTasks = buildRepeatedTaskComparisons(pairedRecords);
  const comparableRepeatedTaskCount = repeatedTasks.filter(
    (t) => t.comparisonStatus === "comparable",
  ).length;
  const insufficientRepeatedTaskCount =
    repeatedTasks.length - comparableRepeatedTaskCount;
  const unknownContext = buildUnknownPairedGroup(pairedRecords);

  const agentsWithTooFewBaselineScores = agents
    .filter((a) => !a.sufficientBaselineScores)
    .map((a) => a.agentVersion);
  const agentsWithTooFewAlternativeScores = agents
    .filter((a) => !a.sufficientAlternativeScores)
    .map((a) => a.agentVersion);
  const agentsWithoutComparableRepeatedTasks = agents
    .filter(
      (a) => !a.repeatedTasks.some((t) => t.comparisonStatus === "comparable"),
    )
    .map((a) => a.agentVersion);

  const reasons: string[] = [];
  if (agents.length < minAgents) {
    reasons.push(
      `fewer than ${minAgents} agent versions represented (${agents.length})`,
    );
  }
  if (agentsWithTooFewBaselineScores.length > 0) {
    reasons.push(
      `too few distinct baseline scores (minimum ${minDistinctScores}) for: ${agentsWithTooFewBaselineScores.join(", ")}`,
    );
  }
  if (agentsWithTooFewAlternativeScores.length > 0) {
    reasons.push(
      `too few distinct alternative scores (minimum ${minDistinctScores}) for: ${agentsWithTooFewAlternativeScores.join(", ")}`,
    );
  }
  if (agentsWithoutComparableRepeatedTasks.length > 0) {
    reasons.push(
      `no comparable repeated tasks with contrasting known-context outcomes for: ${agentsWithoutComparableRepeatedTasks.join(", ")}`,
    );
  }

  return {
    baselineMultiplier: BASELINE_MULTIPLIER,
    alternativeMultiplier,
    records: pairedRecords,
    agents,
    repeatedTasks,
    levelTransitions: buildLevelTransitions(pairedRecords),
    movedCounts: countMoved(pairedRecords),
    orderingSummary: aggregateOrderingSummaries(
      repeatedTasks.map((t) => t.orderingSummary),
    ),
    unknownContext,
    coverage: {
      sufficient: reasons.length === 0,
      agentCount: agents.length,
      minAgents,
      minDistinctScores,
      agentsWithTooFewBaselineScores,
      agentsWithTooFewAlternativeScores,
      agentsWithoutComparableRepeatedTasks,
      comparableRepeatedTaskCount,
      insufficientRepeatedTaskCount,
      unknownContextCount: unknownContext.summary.total,
      reasons,
    },
  };
}

export function analyzePairedScoreSensitivity(
  records: readonly RecordedTaskOutcome[],
  options: PairedScoreSensitivityOptions,
): PairedScoreSensitivityReport {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  const alternativeMultipliers = validateAlternativeMultipliers(
    options.alternativeMultipliers,
  );
  const baseline = analyzeScoreOutcomes(records, {
    minAgents: options.minAgents,
    minDistinctScores: options.minDistinctScores,
  });

  const comparisons = alternativeMultipliers.map((multiplier) =>
    compareWithMultiplier(records, baseline, multiplier),
  );

  return {
    baselineMultiplier: BASELINE_MULTIPLIER,
    alternativeMultipliers,
    totalRecords: baseline.totalRecords,
    baseline,
    comparisons,
  };
}

function formatRate(rate: number | null): string {
  if (rate === null) return "n/a";
  return `${(rate * 100).toFixed(1)}%`;
}

export function formatPairedScoreSensitivityMarkdown(
  report: PairedScoreSensitivityReport,
): string {
  const lines: string[] = [
    "# Paired load score sensitivity analysis",
    "",
    `Baseline multiplier: ${report.baselineMultiplier} (default)`,
    `Alternative multipliers: ${report.alternativeMultipliers.join(", ")}`,
    `Recorded outcomes: ${report.totalRecords}`,
  ];

  for (const comparison of report.comparisons) {
    lines.push(
      "",
      `## Comparison: ${comparison.baselineMultiplier} vs ${comparison.alternativeMultiplier}`,
      "",
      `Coverage sufficient: ${comparison.coverage.sufficient ? "yes" : "no"}`,
      `Level moves: ${comparison.movedCounts.total} (${comparison.movedCounts.successes} successes, ${comparison.movedCounts.failures} failures)`,
      `Comparable repeated tasks: ${comparison.coverage.comparableRepeatedTaskCount}`,
      `Insufficient repeated tasks: ${comparison.coverage.insufficientRepeatedTaskCount}`,
      `Unknown context records (separate): ${comparison.coverage.unknownContextCount}`,
    );

    if (comparison.coverage.reasons.length > 0) {
      lines.push("", "### Coverage gaps", "");
      for (const reason of comparison.coverage.reasons) {
        lines.push(`- ${reason}`);
      }
    }

    lines.push("", "### Level transitions", "");
    if (comparison.levelTransitions.length === 0) {
      lines.push("None");
    } else {
      lines.push(
        "| From | To | Total | Successes | Failures |",
        "| --- | --- | --- | --- | --- |",
      );
      for (const transition of comparison.levelTransitions) {
        lines.push(
          `| ${transition.from} | ${transition.to} | ${transition.total} | ${transition.successes} | ${transition.failures} |`,
        );
      }
    }

    lines.push(
      "",
      "### Ordering changes (contrasting repeated-task pairs)",
      "",
    );
    const { score, level, comparablePairs } = comparison.orderingSummary;
    lines.push(
      `Comparable pairs: ${comparablePairs}`,
      `- By displayed score: ${score.unchanged} unchanged, ${score.reversed} reversed, ${score.becameTied} became tied, ${score.untied} untied`,
      `- By displayed level: ${level.unchanged} unchanged, ${level.reversed} reversed, ${level.becameTied} became tied, ${level.untied} untied`,
    );

    for (const agent of comparison.agents) {
      lines.push(
        "",
        `### Agent: ${escapeCell(agent.agentVersion)}`,
        "",
        `Records: ${agent.totalRecords} (${agent.knownCount} known, ${agent.unknownContext.summary.total} unknown)`,
        `Level moves: ${agent.movedCounts.total} (${agent.movedCounts.successes} successes, ${agent.movedCounts.failures} failures)`,
        `Distinct known scores: ${agent.distinctBaselineScores} baseline, ${agent.distinctAlternativeScores} alternative`,
      );

      if (agent.insufficientReasons.length > 0) {
        lines.push("", "Insufficient comparison reasons:");
        for (const reason of agent.insufficientReasons) {
          lines.push(`- ${reason}`);
        }
      }

      if (agent.unknownContext.summary.total > 0) {
        lines.push(
          "",
          `Unknown context (separate): ${agent.unknownContext.summary.total} (${agent.unknownContext.summary.successes} succeeded, ${agent.unknownContext.summary.failures} failed, rate ${formatRate(agent.unknownContext.summary.successRate)})`,
        );
      }
    }

    lines.push("", "### Repeated tasks", "");
    if (comparison.repeatedTasks.length === 0) {
      lines.push("None");
    } else {
      lines.push(
        "| Agent | Task | Total | Known | Unknown | Moved S/F | Status | Score changes (U/R/T+/T-) | Level changes (U/R/T+/T-) |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      );
      for (const task of comparison.repeatedTasks) {
        const s = task.orderingSummary.score;
        const l = task.orderingSummary.level;
        const status =
          task.comparisonStatus === "comparable"
            ? "comparable"
            : `insufficient (${escapeCell(task.insufficientReason ?? "unknown")})`;
        lines.push(
          `| ${escapeCell(task.agentVersion)} | ${escapeCell(task.taskId)} | ${task.total} | ${task.knownCount} | ${task.unknownContext.total} | ${task.movedCounts.successes}/${task.movedCounts.failures} | ${status} | ${s.unchanged}/${s.reversed}/${s.becameTied}/${s.untied} | ${l.unchanged}/${l.reversed}/${l.becameTied}/${l.untied} |`,
        );
      }
    }

    lines.push("", "### Unknown context totals", "");
    if (comparison.unknownContext.summary.total === 0) {
      lines.push("None");
    } else {
      lines.push(
        `Samples: ${comparison.unknownContext.summary.total} (${comparison.unknownContext.summary.successes} succeeded, ${comparison.unknownContext.summary.failures} failed, rate ${formatRate(comparison.unknownContext.summary.successRate)})`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
