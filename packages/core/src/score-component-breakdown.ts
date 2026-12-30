import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type LoadScoreExplanation = {
  /** The authoritative calculated score, including its displayed value and level. */
  score: ReturnType<typeof calculateLoadScore>;
  /** The item-count term in score points. */
  itemCountContribution: number;
  /** The occupied-context term in score points, or null when capacity is unknown or zero. */
  contextContribution: number | null;
  /** Counted Tool Belts item tokens used by the score. */
  tokensUsed: number;
  /** Capacity used by the score, including resident context when free space was supplied. */
  contextCapacity: number | null;
  /** Percentage of context capacity used, or null when unavailable. */
  percentUsed: number | null;
};

/** Explain the two score terms without recalculating its display or warning level. */
export function explainLoadScore(input: LoadScoreInput): LoadScoreExplanation {
  const score = calculateLoadScore(input);
  return {
    score,
    itemCountContribution: score.itemCount / 2,
    contextContribution:
      score.percentUsed === null
        ? null
        : ((input.multiplier ?? 5) * score.percentUsed) / 2,
    tokensUsed: score.tokensUsed,
    contextCapacity: score.contextCapacity,
    percentUsed: score.percentUsed,
  };
}
