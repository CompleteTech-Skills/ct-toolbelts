import {
  analyzeScoreOutcomes,
  type OutcomeSummary,
  type RecordedTaskOutcome,
  type ScoredOutcomeRecord,
} from "./score-outcomes.ts";

export type CompositionPairKind =
  | "equal-count-different-percent"
  | "equal-percent-different-count"
  | "count-and-percent-moved-together";

export type CompositionPair = {
  readonly kind: CompositionPairKind;
  readonly first: ScoredOutcomeRecord;
  readonly second: ScoredOutcomeRecord;
};

export type TaskCompositionEvidence = {
  readonly taskId: string;
  readonly agentVersion: string;
  readonly records: readonly ScoredOutcomeRecord[];
  readonly pairs: readonly CompositionPair[];
  readonly repeatedMeasurements: number;
  readonly unknownCapacity: OutcomeSummary;
  readonly missingComparisons: readonly CompositionPairKind[];
};

export type MatchedCompositionAnalysis = {
  readonly multiplier: 5;
  readonly totalRecords: number;
  readonly tasks: readonly TaskCompositionEvidence[];
  readonly pairs: readonly CompositionPair[];
  readonly groupSummaries: Readonly<
    Record<CompositionPairKind, OutcomeSummary>
  >;
};

const KINDS: readonly CompositionPairKind[] = [
  "equal-count-different-percent",
  "equal-percent-different-count",
  "count-and-percent-moved-together",
];

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function summarize(records: readonly ScoredOutcomeRecord[]): OutcomeSummary {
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

function groupSummary(pairs: readonly CompositionPair[]): OutcomeSummary {
  const records = new Set<ScoredOutcomeRecord>();
  for (const pair of pairs) {
    records.add(pair.first);
    records.add(pair.second);
  }
  return summarize([...records]);
}

function pairKind(
  first: ScoredOutcomeRecord,
  second: ScoredOutcomeRecord,
): CompositionPairKind | null {
  if (first.percentUsed === null || second.percentUsed === null) return null;
  const sameCount = first.itemCount === second.itemCount;
  const samePercent = first.percentUsed === second.percentUsed;
  if (sameCount && !samePercent) return "equal-count-different-percent";
  if (samePercent && !sameCount) return "equal-percent-different-count";
  if (!sameCount && !samePercent) return "count-and-percent-moved-together";
  return null;
}

export function analyzeScoreOutcomeMatchedComposition(
  records: readonly RecordedTaskOutcome[],
): MatchedCompositionAnalysis {
  const scored = analyzeScoreOutcomes(records);
  const grouped = new Map<string, ScoredOutcomeRecord[]>();
  for (const record of scored.records) {
    const key = JSON.stringify([record.agentVersion, record.taskId]);
    const bucket = grouped.get(key) ?? [];
    bucket.push(record);
    grouped.set(key, bucket);
  }

  const tasks: TaskCompositionEvidence[] = [];
  const pairs: CompositionPair[] = [];
  for (const taskRecords of grouped.values()) {
    const taskPairs: CompositionPair[] = [];
    for (let firstIndex = 0; firstIndex < taskRecords.length; firstIndex += 1) {
      for (
        let secondIndex = firstIndex + 1;
        secondIndex < taskRecords.length;
        secondIndex += 1
      ) {
        const first = taskRecords[firstIndex];
        const second = taskRecords[secondIndex];
        const kind = pairKind(first, second);
        if (kind) taskPairs.push({ kind, first, second });
      }
    }
    const present = new Set(taskPairs.map((pair) => pair.kind));
    const unknown = taskRecords.filter((record) => record.percentUsed === null);
    tasks.push({
      taskId: taskRecords[0].taskId,
      agentVersion: taskRecords[0].agentVersion,
      records: taskRecords,
      pairs: taskPairs,
      repeatedMeasurements: taskRecords.length,
      unknownCapacity: summarize(unknown),
      missingComparisons: KINDS.filter((kind) => !present.has(kind)),
    });
    for (const pair of taskPairs) pairs.push(pair);
  }
  tasks.sort(
    (a, b) =>
      compareText(a.agentVersion, b.agentVersion) ||
      compareText(a.taskId, b.taskId),
  );

  return {
    multiplier: scored.multiplier,
    totalRecords: scored.totalRecords,
    tasks,
    pairs,
    groupSummaries: Object.fromEntries(
      KINDS.map((kind) => [
        kind,
        groupSummary(pairs.filter((pair) => pair.kind === kind)),
      ]),
    ) as Record<CompositionPairKind, OutcomeSummary>,
  };
}

function rate(summary: OutcomeSummary): string {
  return summary.successRate === null
    ? "n/a"
    : `${(summary.successRate * 100).toFixed(1)}%`;
}

function outcomePair(pair: CompositionPair): string {
  const describe = (record: ScoredOutcomeRecord): string =>
    `${record.outcome} (${record.itemCount} items, ${record.percentUsed?.toFixed(1)}%)`;
  return `${describe(pair.first)} / ${describe(pair.second)}`;
}

export function formatScoreOutcomeMatchedCompositionMarkdown(
  analysis: MatchedCompositionAnalysis,
): string {
  const lines = [
    "# Score outcome matched composition",
    "",
    `Multiplier: ${analysis.multiplier} (default; unchanged)`,
    `Recorded outcomes: ${analysis.totalRecords}`,
    "Recorded outcomes only. This analysis does not recommend changing the multiplier.",
    "",
    "| Comparison group | Pairs | Records | Successes | Failures | Success rate |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const kind of KINDS) {
    const summary = analysis.groupSummaries[kind];
    lines.push(
      `| ${kind} | ${analysis.pairs.filter((pair) => pair.kind === kind).length} | ${summary.total} | ${summary.successes} | ${summary.failures} | ${rate(summary)} |`,
    );
  }
  lines.push("", "## By task and agent version", "");
  if (analysis.tasks.length === 0) lines.push("None");
  for (const task of analysis.tasks) {
    lines.push(
      `### ${task.agentVersion}: ${task.taskId}`,
      "",
      `Measurements: ${task.repeatedMeasurements}; unknown capacity: ${task.unknownCapacity.total} (${task.unknownCapacity.successes} succeeded, ${task.unknownCapacity.failures} failed).`,
    );
    lines.push("", "| Comparison group | Paired outcomes |", "| --- | --- |");
    for (const kind of KINDS) {
      const matches = task.pairs.filter((pair) => pair.kind === kind);
      lines.push(
        `| ${kind} | ${matches.length ? matches.map(outcomePair).join(", ") : "missing comparison"} |`,
      );
    }
    lines.push(
      "",
      `Rounded score ties are retained as separate records and pairs. Missing comparisons: ${task.missingComparisons.length ? task.missingComparisons.join(", ") : "none"}.`,
    );
  }
  lines.push(
    "",
    "When count and context percentage both differ, those components moved together and the outcomes cannot isolate the multiplier.",
  );
  return `${lines.join("\n")}\n`;
}
