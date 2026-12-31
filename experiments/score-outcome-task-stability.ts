import {
  analyzePairedScoreSensitivity,
  type OrderingChange,
  type OrderingRelation,
  type PairedCoverageStatus,
  type PairedMultiplierComparison,
  type PairedScoreSensitivityOptions,
} from "./paired-score-sensitivity.ts";
import type { RecordedTaskOutcome } from "./score-outcomes.ts";

type Direction = "baseline" | "alternative" | "tied" | "insufficient";

export type TaskStabilityOrdering = {
  readonly baselineNet: number;
  readonly alternativeNet: number;
  readonly direction: Direction;
  readonly effect: OrderingChange | "reference" | "insufficient";
};

export type TaskStabilityComparison = {
  readonly alternativeMultiplier: number;
  readonly contributingAgents: number;
  readonly contributingTasks: number;
  readonly comparablePairs: number;
  readonly coverage: PairedCoverageStatus;
  readonly score: TaskStabilityOrdering;
  readonly level: TaskStabilityOrdering;
};

export type TaskStabilityScenario = {
  readonly excludedTaskId: string | null;
  readonly totalRecords: number;
  readonly comparisons: readonly TaskStabilityComparison[];
};

export type ScoreOutcomeTaskStability = {
  readonly baselineMultiplier: 5;
  readonly baseline: TaskStabilityScenario;
  readonly leaveOneTaskOut: readonly TaskStabilityScenario[];
};

const weight: Record<OrderingRelation, number> = {
  "harder-failed": 1,
  "easier-failed": -1,
  tied: 0,
};

function effect(
  direction: Direction,
  reference?: Direction,
): TaskStabilityOrdering["effect"] {
  if (direction === "insufficient" || reference === "insufficient")
    return "insufficient";
  if (reference === undefined) return "reference";
  if (direction === reference) return "unchanged";
  if (direction === "tied") return "became-tied";
  if (reference === "tied") return "untied";
  return "reversed";
}

function ordering(
  comparison: PairedMultiplierComparison,
  field: "scoreRelation" | "levelRelation",
  reference?: Direction,
): TaskStabilityOrdering {
  let baselineNet = 0;
  let alternativeNet = 0;
  for (const task of comparison.repeatedTasks) {
    for (const pair of task.pairs) {
      baselineNet += weight[pair[field].baseline];
      alternativeNet += weight[pair[field].alternative];
    }
  }
  let direction: Direction = "insufficient";
  if (comparison.coverage.sufficient) {
    if (baselineNet === alternativeNet) direction = "tied";
    else direction = baselineNet > alternativeNet ? "baseline" : "alternative";
  }
  return {
    baselineNet,
    alternativeNet,
    direction,
    effect: effect(direction, reference),
  };
}

function summarize(
  comparison: PairedMultiplierComparison,
  reference?: TaskStabilityComparison,
): TaskStabilityComparison {
  const contributors = comparison.repeatedTasks.filter(
    (task) => task.pairs.length > 0,
  );
  return {
    alternativeMultiplier: comparison.alternativeMultiplier,
    contributingAgents: new Set(contributors.map((task) => task.agentVersion))
      .size,
    contributingTasks: new Set(contributors.map((task) => task.taskId)).size,
    comparablePairs: comparison.orderingSummary.comparablePairs,
    coverage: comparison.coverage,
    score: ordering(comparison, "scoreRelation", reference?.score.direction),
    level: ordering(comparison, "levelRelation", reference?.level.direction),
  };
}

/** Each omission removes a task across all versions, including its unknown scores. */
export function analyzeScoreOutcomeTaskStability(
  records: readonly RecordedTaskOutcome[],
  options: PairedScoreSensitivityOptions,
): ScoreOutcomeTaskStability {
  const full = analyzePairedScoreSensitivity(records, options);
  const baseline = {
    excludedTaskId: null,
    totalRecords: full.totalRecords,
    comparisons: full.comparisons.map((comparison) => summarize(comparison)),
  };
  const taskIds = [...new Set(records.map((record) => record.taskId))].sort();
  const leaveOneTaskOut = taskIds.map((excludedTaskId) => {
    const subset = analyzePairedScoreSensitivity(
      records.filter((record) => record.taskId !== excludedTaskId),
      options,
    );
    return {
      excludedTaskId,
      totalRecords: subset.totalRecords,
      comparisons: subset.comparisons.map((comparison, index) =>
        summarize(comparison, baseline.comparisons[index]),
      ),
    };
  });
  return {
    baselineMultiplier: full.baselineMultiplier,
    baseline,
    leaveOneTaskOut,
  };
}

function describe(ordering: TaskStabilityOrdering): string {
  const { baselineNet, alternativeNet, direction, effect } = ordering;
  const nets = `${baselineNet} vs ${alternativeNet}`;
  if (direction === "insufficient") return `${nets} (insufficient coverage)`;
  if (effect === "insufficient")
    return `${nets} (${direction}, insufficient reference)`;
  return `${nets} (${direction}, ${effect})`;
}

function formatOmittedTask(taskId: string | null): string {
  if (taskId === null) return "None";

  // Keep the JSON string intact inside a Markdown code span and table cell.
  // Escape extra spaces and line separators that renderers may collapse.
  const quoted = JSON.stringify(taskId).replace(
    /[`|\u0085\u2028\u2029]| (?= )/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `\`${quoted}\``;
}

export function formatScoreOutcomeTaskStabilityMarkdown(
  report: ScoreOutcomeTaskStability,
): string {
  const lines = [
    "# Score outcome task stability",
    "",
    "Offline analysis of supplied trials only. The multiplier experiment is on hold pending #99.",
    "Each net counts pairs where the failure ranks higher minus pairs where it ranks lower. Ties add zero.",
    `The baseline multiplier is ${report.baselineMultiplier}. The higher net determines direction. Each omission is compared with all tasks.`,
    "Agents and tasks count distinct contributors to known success–failure pairs within the same agent version and task.",
  ];
  for (const [index, reference] of report.baseline.comparisons.entries()) {
    lines.push(
      "",
      `## ${report.baselineMultiplier} vs ${reference.alternativeMultiplier}`,
      "",
      "| Omitted task | Trials | Unknown | Agents | Tasks | Pairs | Score nets | Level nets |",
      "| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |",
    );
    for (const scenario of [report.baseline, ...report.leaveOneTaskOut]) {
      const task = formatOmittedTask(scenario.excludedTaskId);
      const c = scenario.comparisons[index];
      lines.push(
        `| ${task} | ${scenario.totalRecords} | ${c.coverage.unknownContextCount} | ${c.contributingAgents} | ${c.contributingTasks} | ${c.comparablePairs} | ${describe(c.score)} | ${describe(c.level)} |`,
      );
    }
  }
  return `${lines.join("\n")}\n`;
}
