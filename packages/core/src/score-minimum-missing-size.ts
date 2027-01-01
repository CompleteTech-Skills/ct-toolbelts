import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";
import {
  calculateScoreItemExpansionBudget,
  type ScoreWarningLevel,
} from "./score-item-expansion-budget.ts";

export type MissingSizeRange = Readonly<{
  itemIndex: number;
  minTokens: number;
  maxTokens: number;
}>;

export type ScoreMinimumMissingSizeInput = Readonly<{
  /** Missing items appear in `score.items` as counted zero-token placeholders. */
  score: LoadScoreInput;
  missingItems: readonly MissingSizeRange[];
}>;

export type ScoreMinimumMissingSizeLevel = Readonly<{
  targetLevel: ScoreWarningLevel;
  status: "already-reached" | "reachable" | "unreachable" | "unknown-capacity";
  minimumCombinedTokens: number | null;
  minimumAdditionalTokens: number | null;
}>;

export type ScoreMinimumMissingSize = Readonly<{
  scoreAtMinimumSizes: LoadScore;
  possibleLevels: readonly LoadScoreLevel[] | null;
  levels: readonly ScoreMinimumMissingSizeLevel[];
}>;

const TARGETS: readonly ScoreWarningLevel[] = [
  "warning",
  "slow-down",
  "strong-warning",
];
const LEVELS: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];
const RANK: Readonly<Record<LoadScoreLevel, number>> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

function counted(input: LoadScoreInput, index: number): boolean {
  const item = input.items[index];
  return (
    item !== undefined &&
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function withMinimums(
  input: LoadScoreInput,
  missing: readonly MissingSizeRange[],
): LoadScoreInput {
  const items = input.items.map((item) => ({ ...item }));
  for (const range of missing) {
    const item = items[range.itemIndex];
    if (item === undefined) throw new RangeError("itemIndex must be valid");
    items[range.itemIndex] = {
      ...item,
      tokens: range.minTokens,
    };
  }
  return { ...input, items };
}

/**
 * Finds the smallest combined whole-token size of withheld counted items that
 * reaches each displayed warning level. Missing item entries in `score` must
 * be counted placeholders with `tokens: 0`; their ranges are inclusive.
 */
export function calculateScoreMinimumMissingSize(
  input: ScoreMinimumMissingSizeInput,
): ScoreMinimumMissingSize {
  const seen = new Set<number>();
  let minSum = 0;
  let maxSum = 0;
  for (const range of input.missingItems) {
    if (
      !Number.isInteger(range.itemIndex) ||
      range.itemIndex < 0 ||
      range.itemIndex >= input.score.items.length ||
      seen.has(range.itemIndex)
    ) {
      throw new RangeError("missing item indexes must be valid and unique");
    }
    if (!counted(input.score, range.itemIndex)) {
      throw new RangeError(
        "missing items must be counted zero-token placeholders",
      );
    }
    if (
      !Number.isSafeInteger(range.minTokens) ||
      !Number.isSafeInteger(range.maxTokens) ||
      range.minTokens < 0 ||
      range.maxTokens < range.minTokens
    ) {
      throw new RangeError(
        "token ranges must be inclusive safe whole-token bounds",
      );
    }
    const placeholder = input.score.items[range.itemIndex];
    if (placeholder.tokens !== 0) {
      throw new RangeError("missing items must use zero-token placeholders");
    }
    seen.add(range.itemIndex);
    minSum += range.minTokens;
    maxSum += range.maxTokens;
    if (!Number.isSafeInteger(minSum) || !Number.isSafeInteger(maxSum)) {
      throw new RangeError("combined token range exceeds safe integer range");
    }
  }

  const minimumInput = withMinimums(input.score, input.missingItems);
  if (
    input.score.freeContext !== undefined &&
    input.missingItems.some(({ itemIndex }) => {
      const item = input.score.items[itemIndex];
      return item.resident && item.residentTokens === undefined;
    })
  ) {
    const unresolvedScore: LoadScore = {
      ...calculateLoadScore({ ...minimumInput, freeContext: undefined }),
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    };
    return {
      scoreAtMinimumSizes: unresolvedScore,
      possibleLevels: null,
      levels: TARGETS.map((targetLevel) => ({
        targetLevel,
        status: "unknown-capacity",
        minimumCombinedTokens: null,
        minimumAdditionalTokens: null,
      })),
    };
  }
  const currentScore = calculateLoadScore(minimumInput);
  if (currentScore.level === null || currentScore.contextCapacity === null) {
    return {
      scoreAtMinimumSizes: currentScore,
      possibleLevels: null,
      levels: TARGETS.map((targetLevel) => ({
        targetLevel,
        status: "unknown-capacity",
        minimumCombinedTokens: null,
        minimumAdditionalTokens: null,
      })),
    };
  }

  const maximumInput = {
    ...minimumInput,
    items: minimumInput.items.map((item, index) => {
      const range = input.missingItems.find(
        (candidate) => candidate.itemIndex === index,
      );
      return range ? { ...item, tokens: range.maxTokens } : item;
    }),
  };
  const maximumScore = calculateLoadScore(maximumInput);
  const lowRank = RANK[currentScore.level];
  const highRank = RANK[maximumScore.level!];
  const firstTokenTotalAt = (targetLevel: ScoreWarningLevel): number => {
    if (lowRank >= RANK[targetLevel]) return minSum;
    const firstIndex = input.missingItems[0]?.itemIndex;
    if (firstIndex === undefined) return Number.POSITIVE_INFINITY;
    const budget = calculateScoreItemExpansionBudget(
      minimumInput,
      firstIndex,
      targetLevel,
    );
    return budget.status === "limited"
      ? minSum + budget.additionalTokens + 1
      : Number.POSITIVE_INFINITY;
  };
  const entries = {
    warning: firstTokenTotalAt("warning"),
    "slow-down": firstTokenTotalAt("slow-down"),
    "strong-warning": firstTokenTotalAt("strong-warning"),
  };
  const possibleLevels = LEVELS.filter((level) => {
    const rank = RANK[level];
    const start = rank === 0 ? minSum : entries[TARGETS[rank - 1]];
    const end =
      rank === 3 ? maxSum : Math.min(maxSum, entries[TARGETS[rank]] - 1);
    return start <= end;
  });

  const levels = TARGETS.map((targetLevel): ScoreMinimumMissingSizeLevel => {
    if (lowRank >= RANK[targetLevel]) {
      return {
        targetLevel,
        status: "already-reached",
        minimumCombinedTokens: minSum,
        minimumAdditionalTokens: 0,
      };
    }
    if (highRank < RANK[targetLevel]) {
      return {
        targetLevel,
        status: "unreachable",
        minimumCombinedTokens: null,
        minimumAdditionalTokens: null,
      };
    }
    const firstIndex = input.missingItems[0]?.itemIndex;
    if (firstIndex === undefined) {
      return {
        targetLevel,
        status: "unreachable",
        minimumCombinedTokens: null,
        minimumAdditionalTokens: null,
      };
    }
    const budget = calculateScoreItemExpansionBudget(
      minimumInput,
      firstIndex,
      targetLevel,
    );
    if (budget.status !== "limited") {
      return {
        targetLevel,
        status: "unknown-capacity",
        minimumCombinedTokens: null,
        minimumAdditionalTokens: null,
      };
    }
    const minimumCombinedTokens = minSum + budget.additionalTokens + 1;
    if (minimumCombinedTokens > maxSum) {
      return {
        targetLevel,
        status: "unreachable",
        minimumCombinedTokens: null,
        minimumAdditionalTokens: null,
      };
    }
    return {
      targetLevel,
      status: "reachable",
      minimumCombinedTokens,
      minimumAdditionalTokens: minimumCombinedTokens - minSum,
    };
  });

  return { scoreAtMinimumSizes: currentScore, possibleLevels, levels };
}
