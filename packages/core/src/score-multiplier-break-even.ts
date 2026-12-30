import {
  calculateLoadScore,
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

function decimalFraction(value: number): Fraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function multiply(a: Fraction, b: Fraction): Fraction {
  return { num: a.num * b.num, den: a.den * b.den };
}

function add(a: Fraction, b: Fraction): Fraction {
  return {
    num: a.num * b.den + b.num * a.den,
    den: a.den * b.den,
  };
}

function exactRawScore(
  itemCount: number,
  tokensUsed: number,
  contextCapacity: number,
  multiplier: number,
): Fraction {
  const count = decimalFraction(itemCount);
  const tokens = decimalFraction(tokensUsed);
  const capacity = decimalFraction(contextCapacity);
  const factor = decimalFraction(multiplier);
  const weightedTokens = multiply(
    multiply(factor, decimalFraction(100)),
    tokens,
  );
  const numerator = add(multiply(count, capacity), weightedTokens);
  return {
    num: numerator.num * capacity.den,
    den: numerator.den * 2n * capacity.num,
  };
}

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
    const order = compareFractions(
      exactRawScore(
        aScore.itemCount,
        aScore.tokensUsed,
        aScore.contextCapacity!,
        multiplier,
      ),
      exactRawScore(
        bScore.itemCount,
        bScore.tokensUsed,
        bScore.contextCapacity!,
        multiplier,
      ),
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
