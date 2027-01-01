import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type LoadScoreInput,
} from "./load-score.ts";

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

function fractionToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;

  let exponent = numerator.toString(2).length - denominator.toString(2).length;
  const isBelowPower =
    exponent >= 0
      ? numerator < denominator << BigInt(exponent)
      : numerator << BigInt(-exponent) < denominator;
  if (isBelowPower) exponent -= 1;
  if (exponent > 1023) return Infinity;
  if (exponent < -1075) return 0;

  const shift = exponent >= -1022 ? exponent - 52 : -1074;
  const dividend = shift >= 0 ? numerator : numerator << BigInt(-shift);
  const divisor = shift >= 0 ? denominator << BigInt(shift) : denominator;
  let mantissa = dividend / divisor;
  const remainder = (dividend % divisor) << 1n;
  if (
    remainder > divisor ||
    (remainder === divisor && (mantissa & 1n) === 1n)
  ) {
    mantissa += 1n;
  }

  if (exponent >= -1022 && mantissa === 1n << 53n) {
    mantissa >>= 1n;
    exponent += 1;
    if (exponent > 1023) return Infinity;
    return Number(mantissa) * 2 ** (exponent - 52);
  }
  return mantissa === 0n ? 0 : Number(mantissa) * 2 ** shift;
}

/** Explain the two score terms without recalculating its display or warning level. */
export function explainLoadScore(input: LoadScoreInput): LoadScoreExplanation {
  const score = calculateLoadScore(input);
  const exactRawScore = exactLoadScoreRaw(input);
  const contextContribution =
    exactRawScore === null
      ? null
      : fractionToNumber(
          2n * exactRawScore.numerator -
            BigInt(score.itemCount) * exactRawScore.denominator,
          2n * exactRawScore.denominator,
        );
  return {
    score,
    itemCountContribution: score.itemCount / 2,
    contextContribution,
    tokensUsed: score.tokensUsed,
    contextCapacity: score.contextCapacity,
    percentUsed: score.percentUsed,
  };
}
