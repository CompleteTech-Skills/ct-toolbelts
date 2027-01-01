import {
  changeContext,
  toLoadScoreInput,
  type ContextChange,
  type ContextItem,
  type ContextState,
} from "./available-context.ts";
import { calculateLoadScore, type LoadScore } from "./load-score.ts";

export type ContextFreeReportRangeInput = {
  /** Current context state immediately before applying the proposed change. */
  state: ContextState;
  /** Change to project at both ends of the free-space estimate. */
  change: ContextChange;
  /** Inclusive, whole-token estimates of free space at the measurement. */
  lowerFreeSpace: number;
  upperFreeSpace: number;
  /** One unchanged snapshot of items resident at the measurement. */
  residentSnapshot: readonly ContextItem[];
};

export type ContextFreeReportEstimate = {
  label: "lower estimate" | "upper estimate";
  freeSpaceEstimate: number;
  availableCapacity: number | null;
  score: LoadScore;
};

export type ContextFreeReportRange = {
  lower: ContextFreeReportEstimate;
  upper: ContextFreeReportEstimate;
  /** Null when either endpoint has an unknown score. */
  levelStable: boolean | null;
};

function validateEstimate(name: string, tokens: number): void {
  if (!Number.isSafeInteger(tokens) || tokens < 0) {
    throw new RangeError(`${name} must be a non-negative whole-token estimate`);
  }
}

/** Project explicit mid-session free-space bounds through context and scoring. */
export function projectContextFreeReportRange(
  input: ContextFreeReportRangeInput,
): ContextFreeReportRange {
  validateEstimate("lowerFreeSpace", input.lowerFreeSpace);
  validateEstimate("upperFreeSpace", input.upperFreeSpace);
  if (input.lowerFreeSpace > input.upperFreeSpace) {
    throw new RangeError("lowerFreeSpace must not exceed upperFreeSpace");
  }

  const project = (
    label: ContextFreeReportEstimate["label"],
    freeSpaceEstimate: number,
  ): ContextFreeReportEstimate => {
    const context = changeContext(
      input.state,
      input.change,
      {
        phase: "mid-session",
        report: { totalWindow: null, freeSpace: freeSpaceEstimate },
        userSetting: null,
      },
      input.residentSnapshot,
    );
    const score = calculateLoadScore(toLoadScoreInput(context));
    return {
      label,
      freeSpaceEstimate,
      availableCapacity: score.contextCapacity,
      score,
    };
  };

  const lower = project("lower estimate", input.lowerFreeSpace);
  const upper = project("upper estimate", input.upperFreeSpace);
  return {
    lower,
    upper,
    levelStable:
      lower.score.level === null || upper.score.level === null
        ? null
        : lower.score.level === upper.score.level,
  };
}
