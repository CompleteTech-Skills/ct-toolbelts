import {
  calculateKnownRetainedCountBounds,
  type KnownRetainedCountInput,
  type KnownRetainedCountBounds,
} from "./score-known-retained-count.ts";
import {
  addDecimalNumbers,
  type LoadScore,
  type LoadScoreLevel,
} from "./load-score.ts";
import {
  calculateScoreJointExpansion,
  type ScoreJointExpansion,
} from "./score-joint-expansion.ts";

export type RetainedCountGrowthCrossing = {
  step: number;
  itemIndex: number;
  from: LoadScoreLevel;
  to: LoadScoreLevel;
  minimumScore: LoadScore;
  maximumScore: LoadScore;
};

export type RetainedCountGrowthCrossingsResult = {
  baseline: KnownRetainedCountBounds;
  steps: readonly {
    step: number;
    itemIndex: number;
    additionalTokens: number;
    minimum: KnownRetainedCountBounds["minimum"];
    maximum: KnownRetainedCountBounds["maximum"];
  }[];
  /** First step where the maximum score changes its baseline warning level. */
  firstPossibleCrossing: RetainedCountGrowthCrossing | null;
  /** First step where both score endpoints have changed their baseline levels. */
  firstCertainCrossing: RetainedCountGrowthCrossing | null;
};

/**
 * Scores each ordered growth prefix across all identities consistent with a
 * known retained count. Capacity stays tied to the original measurement.
 */
export function calculateScoreRetainedCountGrowthCrossings(
  input: KnownRetainedCountInput,
  expansions: readonly ScoreJointExpansion[],
): RetainedCountGrowthCrossingsResult {
  // Reuse joint-expansion validation, including the requirement that targets
  // are distinct active items, before calculating retained-count endpoints.
  calculateScoreJointExpansion(input, expansions);
  const baseline = calculateKnownRetainedCountBounds(input);
  const steps: RetainedCountGrowthCrossingsResult["steps"][number][] = [];
  let firstPossibleCrossing: RetainedCountGrowthCrossing | null = null;
  let firstCertainCrossing: RetainedCountGrowthCrossing | null = null;
  let items = [...input.items];

  for (let index = 0; index < expansions.length; index += 1) {
    const expansion = expansions[index];
    items = items.map((item, itemIndex) =>
      itemIndex === expansion.itemIndex
        ? {
            ...item,
            tokens: addDecimalNumbers(item.tokens, expansion.additionalTokens),
            ...(item.resident && item.residentTokens === undefined
              ? { residentTokens: item.tokens }
              : {}),
          }
        : item,
    );
    const bounds = calculateKnownRetainedCountBounds({ ...input, items });
    const step = index + 1;
    steps.push({
      step,
      itemIndex: expansion.itemIndex,
      additionalTokens: expansion.additionalTokens,
      minimum: bounds.minimum,
      maximum: bounds.maximum,
    });

    const baselineMinimumLevel = baseline.minimum.score.level;
    const baselineMaximumLevel = baseline.maximum.score.level;
    const minimumChanged =
      baselineMinimumLevel !== null &&
      bounds.minimum.score.level !== null &&
      bounds.minimum.score.level !== baselineMinimumLevel;
    const maximumChanged =
      baselineMaximumLevel !== null &&
      bounds.maximum.score.level !== null &&
      bounds.maximum.score.level !== baselineMaximumLevel;
    const crossing = (from: LoadScoreLevel): RetainedCountGrowthCrossing => ({
      step,
      itemIndex: expansion.itemIndex,
      from,
      to: bounds.maximum.score.level ?? bounds.minimum.score.level!,
      minimumScore: bounds.minimum.score,
      maximumScore: bounds.maximum.score,
    });

    if (firstPossibleCrossing === null && maximumChanged) {
      firstPossibleCrossing = crossing(baselineMaximumLevel!);
    }
    if (firstCertainCrossing === null && minimumChanged && maximumChanged) {
      firstCertainCrossing = crossing(baselineMinimumLevel!);
    }
  }

  return { baseline, steps, firstPossibleCrossing, firstCertainCrossing };
}
