import {
  estimatePairedAgentSpread,
  type PairedAgentItemObservation,
} from "./estimate-paired-agent-spread.ts";

export type ErrorDirection = "underestimate" | "exact" | "overestimate";

export type ErrorDirectionRow = {
  underestimate: number;
  exact: number;
  overestimate: number;
};

/**
 * Three-by-three table of estimate error directions for a selected agent pair.
 * Rows correspond to `agents[0]` and columns correspond to `agents[1]`.
 */
export type ErrorDirectionTable = {
  underestimate: ErrorDirectionRow;
  exact: ErrorDirectionRow;
  overestimate: ErrorDirectionRow;
};

export type PairedErrorDirectionExclusionReason =
  | "missing-partner"
  | "conflicting-duplicate"
  | "absent-measurement"
  | "mismatched-text";

export type PairedErrorDirectionExclusionCounts = {
  missingPartner: number;
  conflictingDuplicate: number;
  absentMeasurement: number;
  mismatchedText: number;
};

export type PairedErrorDirectionExclusion = {
  id: string;
  stage: string;
  textKind: string;
  reason: PairedErrorDirectionExclusionReason;
};

export type PairedErrorDirectionCounts = {
  comparableCount: number;
  sameDirectionMissCount: number;
  oppositeDirectionCount: number;
  /** Fraction of comparable cases where the two agents miss in opposite directions, or null when none are comparable. */
  oppositeDirectionRate: number | null;
  exactAgreementCount: number;
  oneExactCount: number;
  table: ErrorDirectionTable;
  rowTotals: ErrorDirectionRow;
  columnTotals: ErrorDirectionRow;
};

export type PairedErrorDirectionStageSummary = PairedErrorDirectionCounts & {
  stage: string;
  exclusions: PairedErrorDirectionExclusionCounts;
};

export type PairedErrorDirectionSummary = PairedErrorDirectionCounts & {
  agents: [string, string];
  byStage: PairedErrorDirectionStageSummary[];
  exclusions: PairedErrorDirectionExclusionCounts;
  excludedItems: PairedErrorDirectionExclusion[];
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function emptyRow(): ErrorDirectionRow {
  return {
    underestimate: 0,
    exact: 0,
    overestimate: 0,
  };
}

function emptyTable(): ErrorDirectionTable {
  return {
    underestimate: emptyRow(),
    exact: emptyRow(),
    overestimate: emptyRow(),
  };
}

function emptyExclusionCounts(): PairedErrorDirectionExclusionCounts {
  return {
    missingPartner: 0,
    conflictingDuplicate: 0,
    absentMeasurement: 0,
    mismatchedText: 0,
  };
}

function classifyDirection(signedError: number): ErrorDirection {
  if (signedError < 0) return "underestimate";
  if (signedError > 0) return "overestimate";
  return "exact";
}

function recordExclusion(
  counts: PairedErrorDirectionExclusionCounts,
  reason: PairedErrorDirectionExclusionReason,
): void {
  switch (reason) {
    case "missing-partner":
      counts.missingPartner += 1;
      break;
    case "conflicting-duplicate":
      counts.conflictingDuplicate += 1;
      break;
    case "absent-measurement":
      counts.absentMeasurement += 1;
      break;
    case "mismatched-text":
      counts.mismatchedText += 1;
      break;
  }
}

function finalizeCounts(
  table: ErrorDirectionTable,
): PairedErrorDirectionCounts {
  const rowTotals: ErrorDirectionRow = {
    underestimate:
      table.underestimate.underestimate +
      table.underestimate.exact +
      table.underestimate.overestimate,
    exact:
      table.exact.underestimate + table.exact.exact + table.exact.overestimate,
    overestimate:
      table.overestimate.underestimate +
      table.overestimate.exact +
      table.overestimate.overestimate,
  };
  const columnTotals: ErrorDirectionRow = {
    underestimate:
      table.underestimate.underestimate +
      table.exact.underestimate +
      table.overestimate.underestimate,
    exact:
      table.underestimate.exact + table.exact.exact + table.overestimate.exact,
    overestimate:
      table.underestimate.overestimate +
      table.exact.overestimate +
      table.overestimate.overestimate,
  };
  const comparableCount =
    rowTotals.underestimate + rowTotals.exact + rowTotals.overestimate;
  const sameDirectionMissCount =
    table.underestimate.underestimate + table.overestimate.overestimate;
  const oppositeDirectionCount =
    table.underestimate.overestimate + table.overestimate.underestimate;
  const exactAgreementCount = table.exact.exact;
  const oneExactCount =
    table.exact.underestimate +
    table.exact.overestimate +
    table.underestimate.exact +
    table.overestimate.exact;

  return {
    comparableCount,
    sameDirectionMissCount,
    oppositeDirectionCount,
    oppositeDirectionRate:
      comparableCount === 0 ? null : oppositeDirectionCount / comparableCount,
    exactAgreementCount,
    oneExactCount,
    table,
    rowTotals,
    columnTotals,
  };
}

/**
 * Quantify how often the shared item estimate misses in opposite directions
 * for a selected pair of agents observing identical text.
 *
 * Reuses `estimatePairedAgentSpread` on observations belonging to the selected
 * pair so unrelated agents do not affect pairing or exclusion status.
 * Context bodies are never returned.
 */
export function estimatePairedErrorDirection(
  observations: readonly PairedAgentItemObservation[],
  agents: readonly [string, string],
): PairedErrorDirectionSummary {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }
  if (!Array.isArray(agents) || agents.length !== 2) {
    throw new TypeError("Exactly two agents must be selected");
  }

  const [firstAgent, secondAgent] = agents;
  if (typeof firstAgent !== "string" || firstAgent.trim().length === 0) {
    throw new TypeError("Selected agents must be non-empty strings");
  }
  if (typeof secondAgent !== "string" || secondAgent.trim().length === 0) {
    throw new TypeError("Selected agents must be non-empty strings");
  }
  if (firstAgent === secondAgent) {
    throw new TypeError("Selected agents must be distinct");
  }

  const selectedObservations = observations.filter(
    (observation) =>
      typeof observation === "object" &&
      observation !== null &&
      (observation.agent === firstAgent || observation.agent === secondAgent),
  );
  const spread = estimatePairedAgentSpread(selectedObservations);

  const overallTable = emptyTable();
  const overallExclusions = emptyExclusionCounts();
  const excludedItems: PairedErrorDirectionExclusion[] = [];
  const stageBuckets = new Map<
    string,
    {
      table: ErrorDirectionTable;
      exclusions: PairedErrorDirectionExclusionCounts;
    }
  >();

  const getStageBucket = (stage: string) => {
    let bucket = stageBuckets.get(stage);
    if (!bucket) {
      bucket = {
        table: emptyTable(),
        exclusions: emptyExclusionCounts(),
      };
      stageBuckets.set(stage, bucket);
    }
    return bucket;
  };

  for (const item of spread) {
    const bucket = getStageBucket(item.stage);
    const byAgent = new Map(item.agents.map((agent) => [agent.agent, agent]));
    const first = byAgent.get(firstAgent);
    const second = byAgent.get(secondAgent);

    let reason: PairedErrorDirectionExclusionReason | null = null;
    if (item.status === "ambiguous-duplicate") {
      reason = "conflicting-duplicate";
    } else if (item.status === "unmatched-text") {
      reason = "mismatched-text";
    } else if (!first || !second) {
      reason = "missing-partner";
    } else if (
      item.status === "missing-measurement" ||
      first.signedError === null ||
      second.signedError === null
    ) {
      reason = "absent-measurement";
    }

    if (reason !== null) {
      recordExclusion(overallExclusions, reason);
      recordExclusion(bucket.exclusions, reason);
      excludedItems.push({
        id: item.id,
        stage: item.stage,
        textKind: item.textKind,
        reason,
      });
      continue;
    }

    const firstDirection = classifyDirection(first!.signedError!);
    const secondDirection = classifyDirection(second!.signedError!);
    overallTable[firstDirection][secondDirection] += 1;
    bucket.table[firstDirection][secondDirection] += 1;
  }

  const byStage: PairedErrorDirectionStageSummary[] = [
    ...stageBuckets.entries(),
  ]
    .sort(([left], [right]) => compareText(left, right))
    .map(([stage, bucket]) => ({
      stage,
      ...finalizeCounts(bucket.table),
      exclusions: bucket.exclusions,
    }));

  return {
    agents: [firstAgent, secondAgent],
    ...finalizeCounts(overallTable),
    byStage,
    exclusions: overallExclusions,
    excludedItems,
  };
}
