import {
  calculateLoadScore,
  type LoadItem,
  type LoadScoreLevel,
} from "../packages/core/src/load-score.ts";
import type { RecordedTaskOutcome } from "./score-outcomes.ts";

export type RepeatOutcomeSummary = {
  readonly groups: number;
  readonly trials: number;
  readonly successes: number;
  readonly failures: number;
  readonly successRate: number | null;
};

export type RepeatVariationGroup = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly display: string;
  readonly level: LoadScoreLevel | null;
  readonly status:
    "all-success" | "all-failure" | "mixed" | "single" | "unavailable-context";
  readonly trials: number;
  readonly successes: number;
  readonly failures: number;
  readonly successRate: number;
};

export type ScoreOutcomeRepeatVariation = {
  readonly totalTrials: number;
  readonly totalGroups: number;
  readonly allSuccess: RepeatOutcomeSummary;
  readonly allFailure: RepeatOutcomeSummary;
  readonly mixed: RepeatOutcomeSummary;
  readonly singleTrials: RepeatOutcomeSummary;
  readonly unavailableContext: RepeatOutcomeSummary;
  readonly groups: readonly RepeatVariationGroup[];
};

type Aggregate = {
  groups: number;
  trials: number;
  successes: number;
  failures: number;
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalLoad(load: RecordedTaskOutcome["load"]): string {
  const items = load.items.map((item: LoadItem) => ({
    kind: item.kind,
    tokens: item.tokens,
    loaded: item.loaded,
    definitionInContext: item.definitionInContext ?? null,
    inContext: item.inContext ?? null,
    resident: item.resident ?? null,
    residentTokens: item.residentTokens ?? null,
  }));
  items.sort((a, b) => compareText(JSON.stringify(a), JSON.stringify(b)));
  return JSON.stringify({
    items,
    totalContext: load.totalContext ?? null,
    freeContext: load.freeContext ?? null,
    residentTokens: load.residentTokens ?? null,
    residentCount: load.residentCount ?? null,
  });
}

function add(aggregate: Aggregate, group: RepeatVariationGroup): void {
  aggregate.groups += 1;
  aggregate.trials += group.trials;
  aggregate.successes += group.successes;
  aggregate.failures += group.failures;
}

function summary(aggregate: Aggregate): RepeatOutcomeSummary {
  return {
    ...aggregate,
    successRate:
      aggregate.trials === 0 ? null : aggregate.successes / aggregate.trials,
  };
}

export function analyzeScoreOutcomeRepeatVariation(
  records: readonly RecordedTaskOutcome[],
): ScoreOutcomeRepeatVariation {
  const buckets = new Map<
    string,
    {
      taskId: string;
      agentVersion: string;
      load: RecordedTaskOutcome["load"];
      outcomes: Array<"success" | "failure">;
    }
  >();
  records.forEach((record, index) => {
    if (typeof record.taskId !== "string" || record.taskId.trim() === "") {
      throw new RangeError(`record ${index}: taskId must not be blank`);
    }
    if (
      typeof record.agentVersion !== "string" ||
      record.agentVersion.trim() === ""
    ) {
      throw new RangeError(`record ${index}: agentVersion must not be blank`);
    }
    if (record.outcome !== "success" && record.outcome !== "failure") {
      throw new RangeError(
        `record ${index}: outcome must be "success" or "failure"`,
      );
    }
    const key = JSON.stringify([
      record.taskId,
      record.agentVersion,
      canonicalLoad(record.load),
    ]);
    const bucket = buckets.get(key);
    if (bucket) bucket.outcomes.push(record.outcome);
    else
      buckets.set(key, {
        taskId: record.taskId,
        agentVersion: record.agentVersion,
        load: record.load,
        outcomes: [record.outcome],
      });
  });

  const groups = Array.from(
    buckets.values(),
    (bucket): RepeatVariationGroup => {
      const score = calculateLoadScore({
        items: bucket.load.items,
        totalContext: bucket.load.totalContext,
        freeContext: bucket.load.freeContext,
        residentTokens: bucket.load.residentTokens,
        residentCount: bucket.load.residentCount,
      });
      const successes = bucket.outcomes.filter(
        (outcome) => outcome === "success",
      ).length;
      const failures = bucket.outcomes.length - successes;
      const trials = bucket.outcomes.length;
      const status =
        score.level === null
          ? "unavailable-context"
          : trials === 1
            ? "single"
            : failures === 0
              ? "all-success"
              : successes === 0
                ? "all-failure"
                : "mixed";
      return {
        taskId: bucket.taskId,
        agentVersion: bucket.agentVersion,
        display: score.display,
        level: score.level,
        status,
        trials,
        successes,
        failures,
        successRate: successes / trials,
      };
    },
  ).sort(
    (a, b) =>
      compareText(a.agentVersion, b.agentVersion) ||
      compareText(a.taskId, b.taskId) ||
      compareText(a.display, b.display),
  );

  const allSuccess: Aggregate = {
    groups: 0,
    trials: 0,
    successes: 0,
    failures: 0,
  };
  const allFailure: Aggregate = {
    groups: 0,
    trials: 0,
    successes: 0,
    failures: 0,
  };
  const mixed: Aggregate = { groups: 0, trials: 0, successes: 0, failures: 0 };
  const singleTrials: Aggregate = {
    groups: 0,
    trials: 0,
    successes: 0,
    failures: 0,
  };
  const unavailableContext: Aggregate = {
    groups: 0,
    trials: 0,
    successes: 0,
    failures: 0,
  };
  for (const group of groups) {
    if (group.status === "all-success") add(allSuccess, group);
    else if (group.status === "all-failure") add(allFailure, group);
    else if (group.status === "mixed") add(mixed, group);
    else if (group.status === "single") add(singleTrials, group);
    else add(unavailableContext, group);
  }
  return {
    totalTrials: records.length,
    totalGroups: groups.length,
    allSuccess: summary(allSuccess),
    allFailure: summary(allFailure),
    mixed: summary(mixed),
    singleTrials: summary(singleTrials),
    unavailableContext: summary(unavailableContext),
    groups,
  };
}

function rate(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

export function formatScoreOutcomeRepeatVariationMarkdown(
  analysis: ScoreOutcomeRepeatVariation,
): string {
  const lines = [
    "# Score outcome repeat variation",
    "",
    `Trials: ${analysis.totalTrials}; equivalent-input groups: ${analysis.totalGroups}. Groups use task, agent version, and the complete measured load input; item order does not matter. Scores are calculated with the existing default calculator.`,
    "",
    "| Outcome group | Groups | Trials | Successes | Failures | Observed success fraction |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const [label, entry] of [
    ["All success", analysis.allSuccess],
    ["All failure", analysis.allFailure],
    ["Mixed", analysis.mixed],
    ["Single trial", analysis.singleTrials],
    ["Unavailable context", analysis.unavailableContext],
  ] as const) {
    lines.push(
      `| ${label} | ${entry.groups} | ${entry.trials} | ${entry.successes} | ${entry.failures} | ${rate(entry.successRate)} |`,
    );
  }
  lines.push(
    "",
    "| Task | Agent version | Score | Level | Group outcome | Trials | Successes | Failures | Success fraction |",
    "| --- | --- | ---: | --- | --- | ---: | ---: | ---: | ---: |",
  );
  for (const group of analysis.groups) {
    lines.push(
      `| ${group.taskId.replace(/\|/g, "\\|")} | ${group.agentVersion.replace(/\|/g, "\\|")} | ${group.display} | ${group.level ?? "unknown"} | ${group.status} | ${group.trials} | ${group.successes} | ${group.failures} | ${rate(group.successRate)} |`,
    );
  }
  if (analysis.groups.length === 0)
    lines.push("| none | — | — | — | — | 0 | 0 | 0 | n/a |");
  return `${lines.join("\n")}\n`;
}
