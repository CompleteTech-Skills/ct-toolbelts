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
  for (const multiplier of sorted) {
    const { level } = calculateLoadScore({ ...input, multiplier });
    if (level === null) {
      unknownMultipliers.push(multiplier);
    } else {
      samples.get(level)?.push(multiplier);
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
