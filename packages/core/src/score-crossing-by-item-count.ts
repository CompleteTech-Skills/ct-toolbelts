import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";

export type ScoreCrossingByItemCount = {
  /** Explicit capacity status: "unknown" when context capacity is missing or zero. */
  status: "known" | "unknown";
  /** Score calculated with the caller's input and multiplier. */
  actual: LoadScore;
  /** Score calculated with multiplier set to 0, keeping the measured resident allowance intact. */
  countOnly: LoadScore;
  /** Warning levels strictly above countOnly.level up to and including actual.level. */
  levelsReachedOnlyByTokens: LoadScoreLevel[];
  /**
   * True when actual is a warning level (or higher) and countOnly reaches the same level.
   * False when actual is "good" or token cost pushed the level higher.
   * Null when capacity is unknown or zero.
   */
  itemCountAloneExplainsWarning: boolean | null;
};

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

/**
 * Compare the actual load score with the same load when the token term is suppressed
 * (multiplier: 0) to explain whether visible item count alone accounts for a warning.
 */
export function explainScoreCrossingByItemCount(
  input: LoadScoreInput,
): ScoreCrossingByItemCount {
  const actual = calculateLoadScore(input);
  const countOnly = calculateLoadScore({ ...input, multiplier: 0 });

  if (actual.level === null || countOnly.level === null) {
    return {
      status: "unknown",
      actual,
      countOnly,
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: null,
    };
  }

  const countOnlyIndex = LEVEL_ORDER.indexOf(countOnly.level);
  const actualIndex = LEVEL_ORDER.indexOf(actual.level);
  const levelsReachedOnlyByTokens =
    actualIndex > countOnlyIndex
      ? LEVEL_ORDER.slice(countOnlyIndex + 1, actualIndex + 1)
      : [];

  return {
    status: "known",
    actual,
    countOnly,
    levelsReachedOnlyByTokens,
    itemCountAloneExplainsWarning:
      actual.level !== "good" && countOnly.level === actual.level,
  };
}
