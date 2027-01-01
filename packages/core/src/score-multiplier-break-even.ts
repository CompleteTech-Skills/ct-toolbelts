import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type LoadScoreMultiplierRelation =
  "a-cheaper" | "b-cheaper" | "equal" | "unknown";

export type LoadScoreMultiplierComparison = {
  multiplier: number;
  aScore: LoadScore;
  bScore: LoadScore;
  /** Raw score order; unknown when either load has unknown capacity. */
  relation: LoadScoreMultiplierRelation;
  /** Whether the rounded displayed tenths are the same. */
  sameDisplay: boolean | null;
  /** Whether the available raw score values are exactly equal. */
  rawEqual: boolean | null;
};

export type LoadScoreMultiplierBreakEven = {
  comparisons: readonly LoadScoreMultiplierComparison[];
  /** First and last sampled multipliers with the same displayed score. */
  firstMatchingMultiplier: number | null;
  lastMatchingMultiplier: number | null;
};

type Fraction = { num: bigint; den: bigint };

function compareFractions(a: Fraction, b: Fraction): number {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Compare two complete loads at caller-selected multiplier settings. */
export function compareLoadScoreMultiplierBreakEven(
  aInput: LoadScoreInput,
  bInput: LoadScoreInput,
  multipliers: readonly number[],
): LoadScoreMultiplierBreakEven {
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

  const comparisons = sorted.map((multiplier) => {
    const aScore = calculateLoadScore({ ...aInput, multiplier });
    const bScore = calculateLoadScore({ ...bInput, multiplier });
    if (aScore.rawScore === null || bScore.rawScore === null) {
      return {
        multiplier,
        aScore,
        bScore,
        relation: "unknown" as const,
        sameDisplay: null,
        rawEqual: null,
      };
    }
    const aExact = exactLoadScoreRaw({ ...aInput, multiplier });
    const bExact = exactLoadScoreRaw({ ...bInput, multiplier });
    if (aExact === null || bExact === null) {
      return {
        multiplier,
        aScore,
        bScore,
        relation: "unknown" as const,
        sameDisplay: null,
        rawEqual: null,
      };
    }
    const order = compareFractions(
      { num: aExact.numerator, den: aExact.denominator },
      { num: bExact.numerator, den: bExact.denominator },
    );
    const rawEqual = order === 0;
    return {
      multiplier,
      aScore,
      bScore,
      relation: rawEqual
        ? ("equal" as const)
        : order < 0
          ? ("a-cheaper" as const)
          : ("b-cheaper" as const),
      sameDisplay: aScore.display === bScore.display,
      rawEqual,
    };
  });
  const matchingMultipliers = comparisons
    .filter((comparison) => comparison.sameDisplay === true)
    .map(({ multiplier }) => multiplier);

  return {
    comparisons,
    firstMatchingMultiplier: matchingMultipliers[0] ?? null,
    lastMatchingMultiplier: matchingMultipliers.at(-1) ?? null,
  };
}
