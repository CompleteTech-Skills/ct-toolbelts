import type { LoadScoreLevel } from "../packages/core/src/load-score.ts";
import {
  analyzeScoreOutcomes,
  type AnalyzeOptions,
  type OutcomeAnalysis,
  type OutcomeSummary,
  type RecordedTaskOutcome,
  type ScoredOutcomeRecord,
} from "./score-outcomes.ts";

export type DefaultWarningLimit = 25 | 50 | 75;

export type DefaultWarningBoundary = {
  readonly limit: DefaultWarningLimit;
  readonly belowLevel: LoadScoreLevel;
  readonly atOrAboveLevel: LoadScoreLevel;
};

export const DEFAULT_WARNING_BOUNDARIES: readonly DefaultWarningBoundary[] = [
  { limit: 25, belowLevel: "good", atOrAboveLevel: "warning" },
  { limit: 50, belowLevel: "warning", atOrAboveLevel: "slow-down" },
  { limit: 75, belowLevel: "slow-down", atOrAboveLevel: "strong-warning" },
];

export type BoundarySideStatus =
  "two-sided" | "below-only" | "above-only" | "none";

export type BoundarySideEvidence = {
  readonly display: string;
  readonly level: LoadScoreLevel;
  readonly attempts: number;
  readonly successes: number;
  readonly failures: number;
  readonly successRate: number;
  readonly conflictingOutcomes: boolean;
  readonly gapToLimit: number;
  readonly records: readonly ScoredOutcomeRecord[];
};

export type TaskBoundaryEvidence = {
  readonly limit: DefaultWarningLimit;
  readonly belowLevel: LoadScoreLevel;
  readonly atOrAboveLevel: LoadScoreLevel;
  readonly status: BoundarySideStatus;
  readonly hasDirectEvidence: boolean;
  readonly oneSided: boolean;
  readonly below: BoundarySideEvidence | null;
  readonly atOrAbove: BoundarySideEvidence | null;
  readonly gapBetweenObservations: number | null;
  readonly adjacentLevels: boolean;
  readonly missingAdjacentLevels: readonly LoadScoreLevel[];
  readonly hasConflictingOutcomes: boolean;
};

export type AgentTaskThresholdEvidence = {
  readonly agentVersion: string;
  readonly taskId: string;
  readonly totalRecords: number;
  readonly knownContextCount: number;
  readonly unknownContext: OutcomeSummary;
  readonly hasUnknownContext: boolean;
  readonly distinctKnownDisplays: readonly string[];
  readonly boundaries: readonly TaskBoundaryEvidence[];
};

export type BoundaryEvidenceSummary = {
  readonly limit: DefaultWarningLimit;
  readonly belowLevel: LoadScoreLevel;
  readonly atOrAboveLevel: LoadScoreLevel;
  readonly totalPairs: number;
  readonly twoSidedPairs: number;
  readonly adjacentTwoSidedPairs: number;
  readonly oneSidedBelowPairs: number;
  readonly oneSidedAbovePairs: number;
  readonly noObservationPairs: number;
  readonly hasDirectEvidence: boolean;
  readonly conflictingPairs: number;
  readonly smallestGap: number | null;
};

export type ScoreOutcomeThresholdEvidence = {
  readonly multiplier: 5;
  readonly totalRecords: number;
  readonly unknownContext: OutcomeSummary;
  readonly analysis: OutcomeAnalysis;
  readonly boundaries: readonly BoundaryEvidenceSummary[];
  readonly pairs: readonly AgentTaskThresholdEvidence[];
};

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n|\r/g, " ");
}

function parseDisplayTenths(display: string): bigint {
  const [whole, fraction = ""] = display.split(".");
  if (!/^\d+$/.test(whole) || (fraction !== "" && !/^\d$/.test(fraction))) {
    throw new RangeError(`unexpected displayed score format: ${display}`);
  }
  return BigInt(whole) * 10n + BigInt(fraction === "" ? "0" : fraction);
}

function tenthsToNumber(tenths: bigint): number {
  return Number(tenths) / 10;
}

function summarizeRecords(
  records: readonly ScoredOutcomeRecord[],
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

type DisplayBucket = {
  readonly display: string;
  readonly tenths: bigint;
  readonly level: LoadScoreLevel;
  readonly records: ScoredOutcomeRecord[];
};

function buildSide(
  bucket: DisplayBucket,
  limitTenths: bigint,
): BoundarySideEvidence {
  const summary = summarizeRecords(bucket.records);
  const gapTenths =
    limitTenths >= bucket.tenths
      ? limitTenths - bucket.tenths
      : bucket.tenths - limitTenths;
  return {
    display: bucket.display,
    level: bucket.level,
    attempts: summary.total,
    successes: summary.successes,
    failures: summary.failures,
    successRate: summary.successRate ?? 0,
    conflictingOutcomes: summary.successes > 0 && summary.failures > 0,
    gapToLimit: tenthsToNumber(gapTenths),
    records: bucket.records,
  };
}

function evaluateBoundary(
  boundary: DefaultWarningBoundary,
  buckets: readonly DisplayBucket[],
): TaskBoundaryEvidence {
  const limitTenths = BigInt(boundary.limit) * 10n;
  let closestBelow: DisplayBucket | null = null;
  let closestAtOrAbove: DisplayBucket | null = null;

  for (const bucket of buckets) {
    if (bucket.tenths < limitTenths) {
      if (closestBelow === null || bucket.tenths > closestBelow.tenths) {
        closestBelow = bucket;
      }
    } else if (
      closestAtOrAbove === null ||
      bucket.tenths < closestAtOrAbove.tenths
    ) {
      closestAtOrAbove = bucket;
    }
  }

  const below = closestBelow ? buildSide(closestBelow, limitTenths) : null;
  const atOrAbove = closestAtOrAbove
    ? buildSide(closestAtOrAbove, limitTenths)
    : null;

  const status: BoundarySideStatus =
    below && atOrAbove
      ? "two-sided"
      : below
        ? "below-only"
        : atOrAbove
          ? "above-only"
          : "none";

  const missingAdjacentLevels: LoadScoreLevel[] = [];
  if (below?.level !== boundary.belowLevel) {
    missingAdjacentLevels.push(boundary.belowLevel);
  }
  if (atOrAbove?.level !== boundary.atOrAboveLevel) {
    missingAdjacentLevels.push(boundary.atOrAboveLevel);
  }

  const gapBetweenObservations =
    closestBelow && closestAtOrAbove
      ? tenthsToNumber(closestAtOrAbove.tenths - closestBelow.tenths)
      : null;

  return {
    limit: boundary.limit,
    belowLevel: boundary.belowLevel,
    atOrAboveLevel: boundary.atOrAboveLevel,
    status,
    hasDirectEvidence: status === "two-sided",
    oneSided: status === "below-only" || status === "above-only",
    below,
    atOrAbove,
    gapBetweenObservations,
    adjacentLevels:
      status === "two-sided" && missingAdjacentLevels.length === 0,
    missingAdjacentLevels,
    hasConflictingOutcomes:
      (below?.conflictingOutcomes ?? false) ||
      (atOrAbove?.conflictingOutcomes ?? false),
  };
}

export function analyzeScoreOutcomeThresholdEvidence(
  records: readonly RecordedTaskOutcome[],
  options: AnalyzeOptions = {},
): ScoreOutcomeThresholdEvidence {
  const analysis = analyzeScoreOutcomes(records, options);

  const groupedByPair = new Map<string, ScoredOutcomeRecord[]>();
  for (const record of analysis.records) {
    const key = JSON.stringify([record.agentVersion, record.taskId]);
    let bucket = groupedByPair.get(key);
    if (!bucket) {
      bucket = [];
      groupedByPair.set(key, bucket);
    }
    bucket.push(record);
  }

  const pairs: AgentTaskThresholdEvidence[] = Array.from(groupedByPair.values())
    .map((pairRecords) => {
      const { agentVersion, taskId } = pairRecords[0];
      const knownRecords = pairRecords.filter(
        (record) => record.level !== null,
      );
      const unknownRecords = pairRecords.filter(
        (record) => record.level === null,
      );

      const displayMap = new Map<string, DisplayBucket>();
      for (const record of knownRecords) {
        if (record.level === null) continue;
        let bucket = displayMap.get(record.display);
        if (!bucket) {
          bucket = {
            display: record.display,
            tenths: parseDisplayTenths(record.display),
            level: record.level,
            records: [],
          };
          displayMap.set(record.display, bucket);
        }
        bucket.records.push(record);
      }

      const sortedBuckets = Array.from(displayMap.values()).sort((a, b) =>
        a.tenths < b.tenths ? -1 : a.tenths > b.tenths ? 1 : 0,
      );

      return {
        agentVersion,
        taskId,
        totalRecords: pairRecords.length,
        knownContextCount: knownRecords.length,
        unknownContext: summarizeRecords(unknownRecords),
        hasUnknownContext: unknownRecords.length > 0,
        distinctKnownDisplays: sortedBuckets.map((bucket) => bucket.display),
        boundaries: DEFAULT_WARNING_BOUNDARIES.map((boundary) =>
          evaluateBoundary(boundary, sortedBuckets),
        ),
      };
    })
    .sort(
      (a, b) =>
        compareText(a.agentVersion, b.agentVersion) ||
        compareText(a.taskId, b.taskId),
    );

  const boundaries: BoundaryEvidenceSummary[] = DEFAULT_WARNING_BOUNDARIES.map(
    (boundary) => {
      let twoSidedPairs = 0;
      let adjacentTwoSidedPairs = 0;
      let oneSidedBelowPairs = 0;
      let oneSidedAbovePairs = 0;
      let noObservationPairs = 0;
      let conflictingPairs = 0;
      let smallestGap: number | null = null;

      for (const pair of pairs) {
        const entry = pair.boundaries.find((b) => b.limit === boundary.limit);
        if (!entry) continue;
        if (entry.status === "two-sided") {
          twoSidedPairs += 1;
          if (entry.adjacentLevels) adjacentTwoSidedPairs += 1;
          if (
            entry.gapBetweenObservations !== null &&
            (smallestGap === null || entry.gapBetweenObservations < smallestGap)
          ) {
            smallestGap = entry.gapBetweenObservations;
          }
        } else if (entry.status === "below-only") {
          oneSidedBelowPairs += 1;
        } else if (entry.status === "above-only") {
          oneSidedAbovePairs += 1;
        } else {
          noObservationPairs += 1;
        }
        if (entry.hasConflictingOutcomes) conflictingPairs += 1;
      }

      return {
        limit: boundary.limit,
        belowLevel: boundary.belowLevel,
        atOrAboveLevel: boundary.atOrAboveLevel,
        totalPairs: pairs.length,
        twoSidedPairs,
        adjacentTwoSidedPairs,
        oneSidedBelowPairs,
        oneSidedAbovePairs,
        noObservationPairs,
        hasDirectEvidence: twoSidedPairs > 0,
        conflictingPairs,
        smallestGap,
      };
    },
  );

  return {
    multiplier: analysis.multiplier,
    totalRecords: analysis.totalRecords,
    unknownContext: analysis.unknownContext.summary,
    analysis,
    boundaries,
    pairs,
  };
}

function formatSide(side: BoundarySideEvidence | null): string {
  if (side === null) return "none (one-sided)";
  const conflict = side.conflictingOutcomes ? " [conflict]" : "";
  return `${side.display} (${side.level}): ${side.successes}/${side.attempts}${conflict}`;
}

function formatGap(gap: number | null): string {
  return gap === null ? "n/a" : String(gap);
}

export function formatScoreOutcomeThresholdEvidenceMarkdown(
  report: ScoreOutcomeThresholdEvidence,
): string {
  const lines: string[] = [
    "# Score outcome threshold evidence",
    "",
    `Multiplier: ${report.multiplier} (default)`,
    `Recorded outcomes: ${report.totalRecords}`,
    `Unknown context outcomes: ${report.unknownContext.total} (${report.unknownContext.successes} succeeded, ${report.unknownContext.failures} failed)`,
    "Recorded outcomes only; this summary does not recommend changing defaults.",
    "",
    "## Default warning boundaries",
    "",
    "| Limit | Transition | Two-sided | Adjacent | Below-only | Above-only | None | Conflicts | Smallest gap |",
    "| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];

  for (const boundary of report.boundaries) {
    lines.push(
      `| ${boundary.limit} | ${boundary.belowLevel} -> ${boundary.atOrAboveLevel} | ${boundary.twoSidedPairs} | ${boundary.adjacentTwoSidedPairs} | ${boundary.oneSidedBelowPairs} | ${boundary.oneSidedAbovePairs} | ${boundary.noObservationPairs} | ${boundary.conflictingPairs} | ${formatGap(boundary.smallestGap)} |`,
    );
  }

  lines.push("", "## Per agent and task", "");
  if (report.pairs.length === 0) {
    lines.push("None");
  } else {
    lines.push(
      "| Agent | Task | Limit | Status | Below | At or above | Gap | Missing adjacent levels | Unknown context |",
      "| --- | --- | ---: | --- | --- | --- | ---: | --- | --- |",
    );
    for (const pair of report.pairs) {
      const unknownText = pair.hasUnknownContext
        ? `${pair.unknownContext.successes}/${pair.unknownContext.total}`
        : "0";
      for (const boundary of pair.boundaries) {
        const belowText =
          boundary.status === "none" ? "none" : formatSide(boundary.below);
        const aboveText =
          boundary.status === "none" ? "none" : formatSide(boundary.atOrAbove);
        const missing =
          boundary.missingAdjacentLevels.length === 0
            ? "none"
            : boundary.missingAdjacentLevels.join(", ");
        lines.push(
          `| ${escapeCell(pair.agentVersion)} | ${escapeCell(pair.taskId)} | ${boundary.limit} | ${boundary.status} | ${belowText} | ${aboveText} | ${formatGap(boundary.gapBetweenObservations)} | ${missing} | ${unknownText} |`,
        );
      }
    }
  }

  return `${lines.join("\n")}\n`;
}
