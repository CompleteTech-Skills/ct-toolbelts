import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";
import {
  calculateLoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";

export type WarningDisagreementObservation = ItemSizeObservation & {
  kind: "skill" | "tool";
};

export type WarningDisagreementSnapshotInput = {
  label: string;
  observations: readonly WarningDisagreementObservation[];
  /** Omitting capacity makes this snapshot unscorable. */
  score: Omit<LoadScoreInput, "items">;
};

export type WarningDisagreementSnapshot = {
  index: number;
  label: string;
  status: "scored" | "missing-reading" | "unknown-capacity";
  itemCount: number;
  estimatedLevel: LoadScoreLevel | null;
  measuredLevel: LoadScoreLevel | null;
};

export type WarningDisagreementRun = {
  direction: "too-high" | "too-low";
  startIndex: number;
  startLabel: string;
  endIndex: number;
  endLabel: string;
};

export type WarningDisagreementRuns = {
  snapshots: WarningDisagreementSnapshot[];
  runs: WarningDisagreementRun[];
};

type ActiveRun = WarningDisagreementRun;

const levelRank = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
} as const;

function finishRun(run: ActiveRun): WarningDisagreementRun {
  return { ...run };
}

/** Compare displayed estimated and measured levels across ordered snapshots. */
export function compareWarningDisagreementRuns(
  inputs: readonly WarningDisagreementSnapshotInput[],
): WarningDisagreementRuns {
  if (!Array.isArray(inputs)) {
    throw new TypeError("Snapshots must be an array");
  }

  const snapshots: WarningDisagreementSnapshot[] = [];
  const runs: WarningDisagreementRun[] = [];
  let active: ActiveRun | null = null;

  for (let index = 0; index < inputs.length; index += 1) {
    const input = inputs[index];
    if (typeof input !== "object" || input === null) {
      throw new TypeError("Each snapshot must be an object");
    }
    if (typeof input.label !== "string" || input.label.trim() === "") {
      throw new TypeError("Snapshot label must be a non-empty string");
    }
    if (!Array.isArray(input.observations)) {
      throw new TypeError("Snapshot observations must be an array");
    }

    for (const observation of input.observations) {
      if (observation.kind !== "skill" && observation.kind !== "tool") {
        throw new TypeError("Observation kind must be skill or tool");
      }
    }

    // Validate every supplied reading, including one superseded by a later id.
    compareItemEstimates(input.observations);
    // A repeated id describes the same current item; its last observation wins.
    const observationsById = new Map<string, WarningDisagreementObservation>();
    for (const observation of input.observations) {
      observationsById.set(observation.id, observation);
    }
    const observations = [...observationsById.values()];
    const comparison = compareItemEstimates(observations);

    let status: WarningDisagreementSnapshot["status"];
    let estimatedLevel: LoadScoreLevel | null = null;
    let measuredLevel: LoadScoreLevel | null = null;
    if (comparison.unknownCount > 0) {
      status = "missing-reading";
    } else {
      const estimatedScore = calculateLoadScore({
        ...input.score,
        items: comparison.items.map((item, itemIndex) => ({
          kind: observations[itemIndex]!.kind,
          tokens: item.estimatedTokens,
          loaded: true,
        })),
      });
      const measuredScore = calculateLoadScore({
        ...input.score,
        items: comparison.items.map((item, itemIndex) => ({
          kind: observations[itemIndex]!.kind,
          tokens: item.measuredTokens!,
          loaded: true,
        })),
      });
      if (estimatedScore.level === null || measuredScore.level === null) {
        status = "unknown-capacity";
      } else {
        status = "scored";
        estimatedLevel = estimatedScore.level;
        measuredLevel = measuredScore.level;
      }
    }

    const snapshot: WarningDisagreementSnapshot = {
      index,
      label: input.label,
      status,
      itemCount: comparison.items.length,
      estimatedLevel,
      measuredLevel,
    };
    snapshots.push(snapshot);

    let direction: WarningDisagreementRun["direction"] | null = null;
    if (
      status === "scored" &&
      estimatedLevel !== null &&
      measuredLevel !== null
    ) {
      direction =
        levelRank[estimatedLevel] > levelRank[measuredLevel]
          ? "too-high"
          : levelRank[estimatedLevel] < levelRank[measuredLevel]
            ? "too-low"
            : null;
    }

    if (
      direction === null ||
      (active !== null && active.direction !== direction)
    ) {
      if (active !== null) runs.push(finishRun(active));
      active = null;
    }
    if (direction !== null) {
      if (active === null) {
        active = {
          direction,
          startIndex: index,
          startLabel: input.label,
          endIndex: index,
          endLabel: input.label,
        };
      } else {
        active.endIndex = index;
        active.endLabel = input.label;
      }
    }
  }

  if (active !== null) runs.push(finishRun(active));
  return { snapshots, runs };
}
