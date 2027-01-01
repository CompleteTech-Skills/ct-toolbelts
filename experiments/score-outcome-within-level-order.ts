import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type ExactLoadScoreRaw,
  type LoadScoreLevel,
} from "../packages/core/src/load-score.ts";
import type { OutcomeSummary, RecordedTaskOutcome } from "./score-outcomes.ts";

export const DEFAULT_MULTIPLIER = 5;

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

export type WithinLevelOrderOptions = {
  /** Alternative multipliers to evaluate alongside the default of 5 on the exact same runs. */
  readonly alternativeMultipliers?: readonly number[];
};

export type ScoredOrderRecord = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly outcome: "success" | "failure";
  readonly multiplier: number;
  readonly display: string;
  readonly level: LoadScoreLevel | null;
  readonly itemCount: number;
  readonly tokensUsed: number;
  readonly contextCapacity: number | null;
  readonly percentUsed: number | null;
  readonly rawScore: number | null;
  readonly exactRaw: ExactLoadScoreRaw | null;
};

export type PairOrderCounts = {
  readonly pairs: number;
  readonly failureHigher: number;
  readonly failureLower: number;
  readonly tied: number;
  readonly displayFailureHigher: number;
  readonly displayFailureLower: number;
  readonly displayTied: number;
  readonly roundingOnlyTies: number;
  readonly roundingOnlyTieFailureHigher: number;
  readonly roundingOnlyTieFailureLower: number;
  readonly failureHigherRate: number | null;
  readonly concordanceRate: number | null;
};

export type LevelWithinOrderCounts = {
  readonly level: LoadScoreLevel;
  readonly counts: PairOrderCounts;
};

export type PairGroupStatus =
  "comparable" | "all-success" | "all-failure" | "no-known-context";

export type TaskWithinLevelOrder = {
  readonly agentVersion: string;
  readonly taskId: string;
  readonly totalRecords: number;
  readonly knownSummary: OutcomeSummary;
  readonly unknownContext: OutcomeSummary;
  readonly repeated: boolean;
  readonly status: PairGroupStatus;
  readonly comparable: boolean;
  readonly all: PairOrderCounts;
  readonly withinLevel: PairOrderCounts;
  readonly crossLevel: PairOrderCounts;
  readonly withinLevelByBand: readonly LevelWithinOrderCounts[];
};

export type TaskMacroRates = {
  readonly comparableTasks: number;
  readonly allFailureHigherRate: number | null;
  readonly allConcordanceRate: number | null;
  readonly withinLevelFailureHigherRate: number | null;
  readonly withinLevelConcordanceRate: number | null;
  readonly crossLevelFailureHigherRate: number | null;
  readonly crossLevelConcordanceRate: number | null;
};

export type AgentWithinLevelOrder = {
  readonly agentVersion: string;
  readonly totalRecords: number;
  readonly knownSummary: OutcomeSummary;
  readonly unknownContext: OutcomeSummary;
  readonly distinctTasks: number;
  readonly repeatedTasks: number;
  readonly comparableTasks: number;
  readonly allSuccessTasks: number;
  readonly allFailureTasks: number;
  readonly noKnownContextTasks: number;
  readonly all: PairOrderCounts;
  readonly withinLevel: PairOrderCounts;
  readonly crossLevel: PairOrderCounts;
  readonly withinLevelByBand: readonly LevelWithinOrderCounts[];
  readonly taskMacro: TaskMacroRates;
  readonly tasks: readonly TaskWithinLevelOrder[];
};

export type MultiplierWithinLevelOrder = {
  readonly multiplier: number;
  readonly isDefault: boolean;
  readonly totalRecords: number;
  readonly knownSummary: OutcomeSummary;
  readonly unknownContext: OutcomeSummary;
  readonly all: PairOrderCounts;
  readonly withinLevel: PairOrderCounts;
  readonly crossLevel: PairOrderCounts;
  readonly withinLevelByBand: readonly LevelWithinOrderCounts[];
  readonly agents: readonly AgentWithinLevelOrder[];
};

export type ScoreOutcomeWithinLevelOrderAnalysis = {
  readonly status: "hold-pending-99";
  readonly recommendation: "pending-genuine-measurements";
  readonly defaultMultiplier: 5;
  readonly evaluatedMultipliers: readonly number[];
  readonly totalRecords: number;
  readonly unknownContext: OutcomeSummary;
  readonly multipliers: readonly MultiplierWithinLevelOrder[];
};

type MutablePairCounts = {
  pairs: number;
  failureHigher: number;
  failureLower: number;
  tied: number;
  displayFailureHigher: number;
  displayFailureLower: number;
  displayTied: number;
  roundingOnlyTies: number;
  roundingOnlyTieFailureHigher: number;
  roundingOnlyTieFailureLower: number;
};

function emptyMutableCounts(): MutablePairCounts {
  return {
    pairs: 0,
    failureHigher: 0,
    failureLower: 0,
    tied: 0,
    displayFailureHigher: 0,
    displayFailureLower: 0,
    displayTied: 0,
    roundingOnlyTies: 0,
    roundingOnlyTieFailureHigher: 0,
    roundingOnlyTieFailureLower: 0,
  };
}

function addMutableCounts(
  target: MutablePairCounts,
  source: PairOrderCounts,
): void {
  target.pairs += source.pairs;
  target.failureHigher += source.failureHigher;
  target.failureLower += source.failureLower;
  target.tied += source.tied;
  target.displayFailureHigher += source.displayFailureHigher;
  target.displayFailureLower += source.displayFailureLower;
  target.displayTied += source.displayTied;
  target.roundingOnlyTies += source.roundingOnlyTies;
  target.roundingOnlyTieFailureHigher += source.roundingOnlyTieFailureHigher;
  target.roundingOnlyTieFailureLower += source.roundingOnlyTieFailureLower;
}

function finalizeCounts(counts: MutablePairCounts): PairOrderCounts {
  return {
    ...counts,
    failureHigherRate:
      counts.pairs === 0 ? null : counts.failureHigher / counts.pairs,
    concordanceRate:
      counts.pairs === 0
        ? null
        : (counts.failureHigher + 0.5 * counts.tied) / counts.pairs,
  };
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function compareExact(a: ExactLoadScoreRaw, b: ExactLoadScoreRaw): -1 | 0 | 1 {
  const left = a.numerator * b.denominator;
  const right = b.numerator * a.denominator;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function parseDisplayTenths(display: string): bigint {
  const [whole, fraction = ""] = display.split(".");
  if (!/^\d+$/.test(whole) || (fraction !== "" && !/^\d$/.test(fraction))) {
    throw new RangeError(`unexpected displayed score format: ${display}`);
  }
  return BigInt(whole) * 10n + BigInt(fraction === "" ? "0" : fraction);
}

function compareBigInt(a: bigint, b: bigint): -1 | 0 | 1 {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function summarizeOutcomes(
  records: readonly { readonly outcome: "success" | "failure" }[],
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

function validateRecord(record: RecordedTaskOutcome, index: number): void {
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
}

function resolveMultipliers(
  alternatives: readonly number[] | undefined,
): number[] {
  const result: number[] = [DEFAULT_MULTIPLIER];
  const seen = new Set<number>([DEFAULT_MULTIPLIER]);
  for (const value of alternatives ?? []) {
    if (!Number.isFinite(value) || value < 0) {
      throw new RangeError(
        "alternative multiplier must be a finite non-negative number",
      );
    }
    const normalized = value === 0 ? 0 : value;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      result.push(normalized);
    }
  }
  return result;
}

function scoreWithMultiplier(
  record: RecordedTaskOutcome,
  multiplier: number,
): ScoredOrderRecord {
  const input = {
    items: record.load.items,
    totalContext: record.load.totalContext,
    freeContext: record.load.freeContext,
    residentTokens: record.load.residentTokens,
    residentCount: record.load.residentCount,
    multiplier,
  };
  const score = calculateLoadScore(input);
  const exactRaw = score.level === null ? null : exactLoadScoreRaw(input);
  return {
    taskId: record.taskId,
    agentVersion: record.agentVersion,
    outcome: record.outcome,
    multiplier,
    display: score.display,
    level: score.level,
    itemCount: score.itemCount,
    tokensUsed: score.tokensUsed,
    contextCapacity: score.contextCapacity,
    percentUsed: score.percentUsed,
    rawScore: score.rawScore,
    exactRaw,
  };
}

function recordPair(
  target: MutablePairCounts,
  failure: ScoredOrderRecord,
  success: ScoredOrderRecord,
): void {
  if (failure.exactRaw === null || success.exactRaw === null) return;
  const exactCmp = compareExact(failure.exactRaw, success.exactRaw);
  const displayCmp = compareBigInt(
    parseDisplayTenths(failure.display),
    parseDisplayTenths(success.display),
  );

  target.pairs += 1;
  if (exactCmp > 0) {
    target.failureHigher += 1;
  } else if (exactCmp < 0) {
    target.failureLower += 1;
  } else {
    target.tied += 1;
  }

  if (displayCmp > 0) {
    target.displayFailureHigher += 1;
  } else if (displayCmp < 0) {
    target.displayFailureLower += 1;
  } else {
    target.displayTied += 1;
  }

  if (exactCmp !== 0 && displayCmp === 0) {
    target.roundingOnlyTies += 1;
    if (exactCmp > 0) {
      target.roundingOnlyTieFailureHigher += 1;
    } else {
      target.roundingOnlyTieFailureLower += 1;
    }
  }
}

function averageNonNull(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  if (present.length === 0) return null;
  return present.reduce((sum, value) => sum + value, 0) / present.length;
}

function finalizeBands(
  map: Map<LoadScoreLevel, MutablePairCounts>,
): LevelWithinOrderCounts[] {
  return LEVEL_ORDER.flatMap((level) => {
    const bucket = map.get(level);
    return bucket && bucket.pairs > 0
      ? [{ level, counts: finalizeCounts(bucket) }]
      : [];
  });
}

function evaluateTaskGroup(
  records: readonly ScoredOrderRecord[],
): TaskWithinLevelOrder {
  const { agentVersion, taskId } = records[0];
  const known = records.filter(
    (record) => record.level !== null && record.exactRaw !== null,
  );
  const unknown = records.filter(
    (record) => record.level === null || record.exactRaw === null,
  );
  const knownSummary = summarizeOutcomes(known);
  const unknownContext = summarizeOutcomes(unknown);

  const successes = known.filter((record) => record.outcome === "success");
  const failures = known.filter((record) => record.outcome === "failure");

  const status: PairGroupStatus =
    known.length === 0
      ? "no-known-context"
      : failures.length === 0
        ? "all-success"
        : successes.length === 0
          ? "all-failure"
          : "comparable";

  const allCounts = emptyMutableCounts();
  const withinCounts = emptyMutableCounts();
  const crossCounts = emptyMutableCounts();
  const bandCounts = new Map<LoadScoreLevel, MutablePairCounts>();

  for (const failure of failures) {
    for (const success of successes) {
      recordPair(allCounts, failure, success);
      if (failure.level === success.level && failure.level !== null) {
        recordPair(withinCounts, failure, success);
        let band = bandCounts.get(failure.level);
        if (!band) {
          band = emptyMutableCounts();
          bandCounts.set(failure.level, band);
        }
        recordPair(band, failure, success);
      } else {
        recordPair(crossCounts, failure, success);
      }
    }
  }

  return {
    agentVersion,
    taskId,
    totalRecords: records.length,
    knownSummary,
    unknownContext,
    repeated: records.length >= 2,
    status,
    comparable: status === "comparable",
    all: finalizeCounts(allCounts),
    withinLevel: finalizeCounts(withinCounts),
    crossLevel: finalizeCounts(crossCounts),
    withinLevelByBand: finalizeBands(bandCounts),
  };
}

function evaluateMultiplier(
  records: readonly RecordedTaskOutcome[],
  multiplier: number,
): MultiplierWithinLevelOrder {
  const scored = records.map((record) =>
    scoreWithMultiplier(record, multiplier),
  );
  const knownAll = scored.filter(
    (record) => record.level !== null && record.exactRaw !== null,
  );
  const unknownAll = scored.filter(
    (record) => record.level === null || record.exactRaw === null,
  );

  const byAgent = new Map<string, ScoredOrderRecord[]>();
  for (const record of scored) {
    let bucket = byAgent.get(record.agentVersion);
    if (!bucket) {
      bucket = [];
      byAgent.set(record.agentVersion, bucket);
    }
    bucket.push(record);
  }

  const multiplierAll = emptyMutableCounts();
  const multiplierWithin = emptyMutableCounts();
  const multiplierCross = emptyMutableCounts();
  const multiplierBands = new Map<LoadScoreLevel, MutablePairCounts>();

  const agents: AgentWithinLevelOrder[] = Array.from(byAgent.entries())
    .sort(([a], [b]) => compareText(a, b))
    .map(([agentVersion, agentRecords]) => {
      const byTask = new Map<string, ScoredOrderRecord[]>();
      for (const record of agentRecords) {
        let bucket = byTask.get(record.taskId);
        if (!bucket) {
          bucket = [];
          byTask.set(record.taskId, bucket);
        }
        bucket.push(record);
      }

      const tasks = Array.from(byTask.entries())
        .sort(([a], [b]) => compareText(a, b))
        .map(([, taskRecords]) => evaluateTaskGroup(taskRecords));

      const agentAll = emptyMutableCounts();
      const agentWithin = emptyMutableCounts();
      const agentCross = emptyMutableCounts();
      const agentBands = new Map<LoadScoreLevel, MutablePairCounts>();

      for (const task of tasks) {
        addMutableCounts(agentAll, task.all);
        addMutableCounts(agentWithin, task.withinLevel);
        addMutableCounts(agentCross, task.crossLevel);
        for (const band of task.withinLevelByBand) {
          let target = agentBands.get(band.level);
          if (!target) {
            target = emptyMutableCounts();
            agentBands.set(band.level, target);
          }
          addMutableCounts(target, band.counts);
        }
      }

      addMutableCounts(multiplierAll, finalizeCounts(agentAll));
      addMutableCounts(multiplierWithin, finalizeCounts(agentWithin));
      addMutableCounts(multiplierCross, finalizeCounts(agentCross));
      for (const [level, bucket] of agentBands.entries()) {
        let target = multiplierBands.get(level);
        if (!target) {
          target = emptyMutableCounts();
          multiplierBands.set(level, target);
        }
        addMutableCounts(target, finalizeCounts(bucket));
      }

      const comparableTasks = tasks.filter((task) => task.comparable);
      const agentKnown = agentRecords.filter(
        (record) => record.level !== null && record.exactRaw !== null,
      );
      const agentUnknown = agentRecords.filter(
        (record) => record.level === null || record.exactRaw === null,
      );

      return {
        agentVersion,
        totalRecords: agentRecords.length,
        knownSummary: summarizeOutcomes(agentKnown),
        unknownContext: summarizeOutcomes(agentUnknown),
        distinctTasks: tasks.length,
        repeatedTasks: tasks.filter((task) => task.repeated).length,
        comparableTasks: comparableTasks.length,
        allSuccessTasks: tasks.filter((task) => task.status === "all-success")
          .length,
        allFailureTasks: tasks.filter((task) => task.status === "all-failure")
          .length,
        noKnownContextTasks: tasks.filter(
          (task) => task.status === "no-known-context",
        ).length,
        all: finalizeCounts(agentAll),
        withinLevel: finalizeCounts(agentWithin),
        crossLevel: finalizeCounts(agentCross),
        withinLevelByBand: finalizeBands(agentBands),
        taskMacro: {
          comparableTasks: comparableTasks.length,
          allFailureHigherRate: averageNonNull(
            comparableTasks.map((task) => task.all.failureHigherRate),
          ),
          allConcordanceRate: averageNonNull(
            comparableTasks.map((task) => task.all.concordanceRate),
          ),
          withinLevelFailureHigherRate: averageNonNull(
            comparableTasks.map((task) => task.withinLevel.failureHigherRate),
          ),
          withinLevelConcordanceRate: averageNonNull(
            comparableTasks.map((task) => task.withinLevel.concordanceRate),
          ),
          crossLevelFailureHigherRate: averageNonNull(
            comparableTasks.map((task) => task.crossLevel.failureHigherRate),
          ),
          crossLevelConcordanceRate: averageNonNull(
            comparableTasks.map((task) => task.crossLevel.concordanceRate),
          ),
        },
        tasks,
      };
    });

  return {
    multiplier,
    isDefault: multiplier === DEFAULT_MULTIPLIER,
    totalRecords: scored.length,
    knownSummary: summarizeOutcomes(knownAll),
    unknownContext: summarizeOutcomes(unknownAll),
    all: finalizeCounts(multiplierAll),
    withinLevel: finalizeCounts(multiplierWithin),
    crossLevel: finalizeCounts(multiplierCross),
    withinLevelByBand: finalizeBands(multiplierBands),
    agents,
  };
}

export function analyzeScoreOutcomeWithinLevelOrder(
  records: readonly RecordedTaskOutcome[],
  options: WithinLevelOrderOptions = {},
): ScoreOutcomeWithinLevelOrderAnalysis {
  for (let index = 0; index < records.length; index += 1) {
    validateRecord(records[index], index);
  }
  const evaluatedMultipliers = resolveMultipliers(
    options.alternativeMultipliers,
  );
  const multipliers = evaluatedMultipliers.map((multiplier) =>
    evaluateMultiplier(records, multiplier),
  );
  const unknownContext = multipliers[0].unknownContext;

  return {
    status: "hold-pending-99",
    recommendation: "pending-genuine-measurements",
    defaultMultiplier: DEFAULT_MULTIPLIER,
    evaluatedMultipliers,
    totalRecords: records.length,
    unknownContext,
    multipliers,
  };
}

function formatRate(rate: number | null): string {
  return rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;
}

function formatCountsRow(label: string, counts: PairOrderCounts): string {
  return `| ${label} | ${counts.pairs} | ${counts.failureHigher} | ${counts.failureLower} | ${counts.tied} | ${counts.roundingOnlyTies} | ${formatRate(counts.concordanceRate)} |`;
}

export function formatScoreOutcomeWithinLevelOrderMarkdown(
  analysis: ScoreOutcomeWithinLevelOrderAnalysis,
): string {
  const lines: string[] = [
    "# Score outcome within-level ordering",
    "",
    "Status: HOLD pending #99.",
    "Real recommendations are pending genuine measurements; defaults are unchanged.",
    `Recorded outcomes: ${analysis.totalRecords}`,
    `Evaluated multipliers: ${analysis.evaluatedMultipliers.join(", ")}`,
    `Unknown context (separate): ${analysis.unknownContext.total} (${analysis.unknownContext.successes} succeeded, ${analysis.unknownContext.failures} failed)`,
  ];

  for (const entry of analysis.multipliers) {
    const label = entry.isDefault
      ? `${entry.multiplier} (default)`
      : `${entry.multiplier}`;
    lines.push(
      "",
      `## Multiplier ${label}`,
      "",
      "| Scope | Pairs | Failure higher | Failure lower | Ties (exact) | Rounding-only ties | Concordance |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
      formatCountsRow("All pairs", entry.all),
      formatCountsRow("Within level", entry.withinLevel),
      formatCountsRow("Cross level", entry.crossLevel),
    );

    if (entry.agents.length === 0) {
      lines.push("", "No recorded runs.");
      continue;
    }

    for (const agent of entry.agents) {
      lines.push(
        "",
        `### Agent: ${escapeCell(agent.agentVersion)}`,
        "",
        `Tasks: ${agent.distinctTasks} (${agent.repeatedTasks} repeated, ${agent.comparableTasks} comparable, ${agent.allSuccessTasks} all-success, ${agent.allFailureTasks} all-failure, ${agent.noKnownContextTasks} no known context).`,
        `Unknown context (separate): ${agent.unknownContext.total}.`,
        "",
        "| Scope | Pairs | Failure higher | Failure lower | Ties (exact) | Rounding-only ties | Concordance |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
        formatCountsRow("All pairs", agent.all),
        formatCountsRow("Within level", agent.withinLevel),
        formatCountsRow("Cross level", agent.crossLevel),
      );
      for (const band of agent.withinLevelByBand) {
        lines.push(formatCountsRow(`Within ${band.level}`, band.counts));
      }
      lines.push(
        "",
        `Task-equal concordance: all ${formatRate(agent.taskMacro.allConcordanceRate)}, within level ${formatRate(agent.taskMacro.withinLevelConcordanceRate)}, cross level ${formatRate(agent.taskMacro.crossLevelConcordanceRate)}.`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
