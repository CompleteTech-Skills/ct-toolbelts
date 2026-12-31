import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type LoadScoreSequenceInput = {
  /** The existing score input and the single measurement used for every step. */
  initial: LoadScoreInput;
  /** Ordered additions. Each group is scored together as one step. */
  groups: readonly (readonly LoadItem[])[];
};

export type LoadScoreSequence = {
  initial: LoadScore;
  steps: readonly {
    /** One-based group index. */
    step: number;
    score: LoadScore;
  }[];
  /** First step at or above each displayed warning threshold; 0 means initial. */
  firstReached: {
    warning: number | null;
    slowDown: number | null;
    strongWarning: number | null;
  };
};

const LEVEL_RANK: Record<NonNullable<LoadScore["level"]>, number> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

/**
 * Scores ordered additions against one fixed context measurement. New groups
 * never become measured residents, even when the measurement uses free space.
 */
export function calculateLoadScoreSequence(
  input: LoadScoreSequenceInput,
): LoadScoreSequence {
  const initial = calculateLoadScore(input.initial);
  const firstReached = {
    warning: null as number | null,
    slowDown: null as number | null,
    strongWarning: null as number | null,
  };
  const recordReached = (level: LoadScore["level"], step: number) => {
    if (level === null) return;
    const rank = LEVEL_RANK[level];
    if (rank >= 1 && firstReached.warning === null) firstReached.warning = step;
    if (rank >= 2 && firstReached.slowDown === null)
      firstReached.slowDown = step;
    if (rank >= 3 && firstReached.strongWarning === null) {
      firstReached.strongWarning = step;
    }
  };

  recordReached(initial.level, 0);
  const items = [...input.initial.items];
  const steps: { step: number; score: LoadScore }[] = [];
  for (let index = 0; index < input.groups.length; index += 1) {
    if (!(index in input.groups) || input.groups[index] === undefined) {
      throw new TypeError(`groups[${index}] is missing`);
    }
    const group = input.groups[index];
    // These are additions after the measurement, so they cannot increase the
    // measured resident portion of freeContext.
    for (let itemIndex = 0; itemIndex < group.length; itemIndex += 1) {
      if (!(itemIndex in group) || group[itemIndex] === undefined) {
        throw new TypeError(`groups[${index}][${itemIndex}] is missing`);
      }
      items.push({ ...group[itemIndex], resident: false });
    }
    const score = calculateLoadScore({ ...input.initial, items });
    recordReached(score.level, index + 1);
    steps.push({ step: index + 1, score });
  }

  return { initial, steps, firstReached };
}
