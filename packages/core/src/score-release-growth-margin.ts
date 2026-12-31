import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";
import { calculateMinimumReleaseCount } from "./score-minimum-release-count.ts";
import {
  calculateScoreItemExpansionBudget,
  type ScoreWarningLevel,
} from "./score-item-expansion-budget.ts";

const WARNING_BOUNDARY: Readonly<Record<ScoreWarningLevel, number>> = {
  warning: 25,
  "slow-down": 50,
  "strong-warning": 75,
};

export type ScoreReleaseGrowthMargin =
  | {
      status: "unknown-window";
      baselineScore: LoadScore;
      lostLevel: null;
      boundary: null;
      minimumReleaseCount: null;
      additionalTokens: null;
    }
  | {
      status: "no-reduction";
      reason: "already-good" | "impossible";
      baselineScore: LoadScore;
      lostLevel: ScoreWarningLevel | null;
      boundary: number | null;
      minimumReleaseCount: null;
      projectedScore: string;
      additionalTokens: null;
    }
  | {
      status: "no-token-sensitivity";
      baselineScore: LoadScore;
      lostLevel: ScoreWarningLevel;
      boundary: number;
      minimumReleaseCount: number;
      remainingScore: LoadScore;
      additionalTokens: null;
    }
  | {
      status: "bounded";
      baselineScore: LoadScore;
      lostLevel: ScoreWarningLevel;
      boundary: number;
      minimumReleaseCount: number;
      remainingScore: LoadScore;
      additionalTokens: number;
      scoreAtMargin: LoadScore;
      scoreAtNextToken: LoadScore;
    };

function assertSameMeasurementContext(
  baselineInput: LoadScoreInput,
  remainingInput: LoadScoreInput,
): void {
  const baselineMultiplier = baselineInput.multiplier ?? 5;
  const remainingMultiplier = remainingInput.multiplier ?? 5;
  if (remainingMultiplier !== baselineMultiplier) {
    throw new RangeError(
      "remainingInput must keep the original score multiplier",
    );
  }

  if (baselineInput.freeContext !== undefined) {
    if (remainingInput.freeContext !== baselineInput.freeContext) {
      throw new RangeError(
        "remainingInput must keep the original freeContext measurement",
      );
    }
    const baselineResident = calculateResidentTokenTotal(baselineInput);
    const remainingResident = calculateResidentTokenTotal(remainingInput);
    if (remainingResident !== baselineResident) {
      throw new RangeError(
        "remainingInput must keep the original resident token contribution",
      );
    }
    return;
  }

  if (remainingInput.freeContext !== undefined) {
    throw new RangeError(
      "remainingInput must keep the original context capacity mode",
    );
  }
  if (remainingInput.totalContext !== baselineInput.totalContext) {
    throw new RangeError("remainingInput must keep the original totalContext");
  }
}

/**
 * Show how many additional whole tokens a remaining item can absorb before a
 * projected reduction in warning level is lost.
 *
 * Uses `calculateMinimumReleaseCount` to find the minimum release count for
 * dropping strictly below the baseline warning level's displayed boundary, and
 * `calculateScoreItemExpansionBudget` on the explicitly supplied remaining load.
 * Pure arithmetic only; performs no unload actions.
 */
export function calculateScoreReleaseGrowthMargin(
  input: LoadScoreInput,
  eligibleItemIndexes: readonly number[],
  remainingInput: LoadScoreInput,
  remainingItemIndex: number,
): ScoreReleaseGrowthMargin {
  const baselineScore = calculateLoadScore(input);
  if (
    baselineScore.display === "unknown" ||
    baselineScore.level === null ||
    baselineScore.contextCapacity === null
  ) {
    return {
      status: "unknown-window",
      baselineScore,
      lostLevel: null,
      boundary: null,
      minimumReleaseCount: null,
      additionalTokens: null,
    };
  }

  if (baselineScore.level === "good") {
    return {
      status: "no-reduction",
      reason: "already-good",
      baselineScore,
      lostLevel: null,
      boundary: null,
      minimumReleaseCount: null,
      projectedScore: baselineScore.display,
      additionalTokens: null,
    };
  }

  const lostLevel: ScoreWarningLevel = baselineScore.level;
  const boundary = WARNING_BOUNDARY[lostLevel];
  const release = calculateMinimumReleaseCount(
    input,
    boundary,
    eligibleItemIndexes,
  );

  if (release.status === "unknown") {
    return {
      status: "unknown-window",
      baselineScore,
      lostLevel: null,
      boundary: null,
      minimumReleaseCount: null,
      additionalTokens: null,
    };
  }
  if (release.status === "impossible" || release.status === "target-met") {
    return {
      status: "no-reduction",
      reason: release.status === "impossible" ? "impossible" : "already-good",
      baselineScore,
      lostLevel,
      boundary,
      minimumReleaseCount: null,
      projectedScore: release.projectedScore,
      additionalTokens: null,
    };
  }

  assertSameMeasurementContext(input, remainingInput);

  const remainingScore = calculateLoadScore(remainingInput);
  if (
    remainingScore.display === "unknown" ||
    remainingScore.level === null ||
    remainingScore.contextCapacity === null
  ) {
    return {
      status: "unknown-window",
      baselineScore,
      lostLevel: null,
      boundary: null,
      minimumReleaseCount: null,
      additionalTokens: null,
    };
  }

  if (Number(remainingScore.display) >= boundary) {
    throw new RangeError(
      `remainingInput must score strictly below the displayed boundary ${boundary}`,
    );
  }

  const budget = calculateScoreItemExpansionBudget(
    remainingInput,
    remainingItemIndex,
    lostLevel,
  );

  if (budget.status === "unknown-capacity") {
    return {
      status: "unknown-window",
      baselineScore,
      lostLevel: null,
      boundary: null,
      minimumReleaseCount: null,
      additionalTokens: null,
    };
  }
  if (budget.status === "zero-multiplier") {
    return {
      status: "no-token-sensitivity",
      baselineScore,
      lostLevel,
      boundary,
      minimumReleaseCount: release.count,
      remainingScore,
      additionalTokens: null,
    };
  }
  if (budget.status === "already-reached") {
    return {
      status: "no-reduction",
      reason: "impossible",
      baselineScore,
      lostLevel,
      boundary,
      minimumReleaseCount: null,
      projectedScore: remainingScore.display,
      additionalTokens: null,
    };
  }

  return {
    status: "bounded",
    baselineScore,
    lostLevel,
    boundary,
    minimumReleaseCount: release.count,
    remainingScore,
    additionalTokens: budget.additionalTokens,
    scoreAtMargin: budget.scoreAtBudget,
    scoreAtNextToken: budget.scoreAtNextToken,
  };
}
