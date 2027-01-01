import {
  calculateLoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";

export type LoadScoreMultiplierLevelSamples = {
  level: LoadScoreLevel;
  multipliers: readonly number[];
};

export type LoadScoreMultiplierDisplayIntervals = {
  levels: readonly LoadScoreMultiplierLevelSamples[];
  unknownMultipliers: readonly number[];
};

const LEVELS: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];
const LEVEL_RANK = new Map(LEVELS.map((level, index) => [level, index]));

/**
 * Compare one unchanged load at a finite set of multiplier values. Samples are
 * sorted into their displayed warning levels; skipped levels remain explicit.
 * Unknown-capacity samples are returned separately from known `good` scores.
 */
export function compareLoadScoreMultiplierDisplayIntervals(
  input: LoadScoreInput,
  multipliers: readonly number[],
): LoadScoreMultiplierDisplayIntervals {
  const sorted = [...multipliers].sort((a, b) => a - b);
  for (let index = 0; index < sorted.length; index += 1) {
    const multiplier = sorted[index];
    if (!Number.isFinite(multiplier) || multiplier < 0) {
      throw new RangeError("multipliers must be finite non-negative numbers");
    }
    if (index > 0 && multiplier === sorted[index - 1]) {
      throw new RangeError("multipliers must be unique");
    }
  }

  const samples = new Map<LoadScoreLevel, number[]>(
    LEVELS.map((level) => [level, []]),
  );
  const unknownMultipliers: number[] = [];
  if (sorted.length === 0) {
    return {
      levels: LEVELS.map((level) => ({ level, multipliers: [] })),
      unknownMultipliers,
    };
  }

  const scoredLevels = new Map<number, LoadScoreLevel | null>();
  const scoreAt = (index: number): LoadScoreLevel | null => {
    if (!scoredLevels.has(index)) {
      scoredLevels.set(
        index,
        calculateLoadScore({ ...input, multiplier: sorted[index] }).level,
      );
    }
    return scoredLevels.get(index) ?? null;
  };

  if (scoreAt(0) === null) {
    unknownMultipliers.push(...sorted);
  } else {
    // With fixed load and capacity, displayed scores can only rise as the
    // non-negative multiplier rises. Locate each displayed-level boundary.
    const boundaries: number[] = [];
    for (let targetRank = 1; targetRank < LEVELS.length; targetRank += 1) {
      let low = 0;
      let high = sorted.length;
      while (low < high) {
        const middle = low + Math.floor((high - low) / 2);
        const level = scoreAt(middle);
        const rank = level === null ? -1 : LEVEL_RANK.get(level)!;
        if (rank >= targetRank) high = middle;
        else low = middle + 1;
      }
      boundaries.push(low);
    }

    for (let index = 0; index < sorted.length; index += 1) {
      let rank = 0;
      while (rank < boundaries.length && index >= boundaries[rank]) rank += 1;
      samples.get(LEVELS[rank])?.push(sorted[index]);
    }
  }

  return {
    levels: LEVELS.map((level) => ({
      level,
      multipliers: samples.get(level) ?? [],
    })),
    unknownMultipliers,
  };
}
