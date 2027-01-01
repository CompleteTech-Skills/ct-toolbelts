import {
  calculateLoadScore,
  type LoadScoreInput,
  type LoadScore,
} from "./load-score.ts";

export type MarginalItemScoreRow = {
  /** Input array position, or null for the aggregate of omitted resident items. */
  position: number | null;
  /** Tokens contributing to the score at this measurement. */
  tokens: number;
  /** The half point contributed by each counted item. */
  itemCountContribution: number;
  /** This row's share of the context term, or null when capacity is unknown. */
  contextContribution: number | null;
  /** Sum of this row's terms, or null when capacity is unknown. */
  totalContribution: number | null;
  /** The unchanged capacity used for every row. */
  contextCapacity: number | null;
};

export type MarginalItemScoreBreakdown = {
  /** Authoritative total, display, and level from calculateLoadScore. */
  score: LoadScore;
  rows: MarginalItemScoreRow[];
};

type Fraction = { num: bigint; den: bigint };

// Interpret each finite input using its decimal representation, including exponents.
function decimalFraction(value: number): Fraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function fractionToNumber(fraction: Fraction): number {
  if (fraction.num === 0n) return 0;

  let exp = fraction.num.toString(2).length - fraction.den.toString(2).length;
  const scaledLess =
    exp >= 0
      ? fraction.num < fraction.den << BigInt(exp)
      : fraction.num << BigInt(-exp) < fraction.den;
  if (scaledLess) exp -= 1;

  if (exp > 1023) return Infinity;
  if (exp < -1075) return 0;

  const shift = exp >= -1022 ? exp - 52 : -1074;
  const dividend = shift >= 0 ? fraction.num : fraction.num << BigInt(-shift);
  const divisor = shift >= 0 ? fraction.den << BigInt(shift) : fraction.den;

  let mantissa = dividend / divisor;
  const twiceRemainder = (dividend % divisor) << 1n;
  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && (mantissa & 1n) === 1n)
  ) {
    mantissa += 1n;
  }

  if (exp >= -1022 && mantissa === 1n << 53n) {
    mantissa >>= 1n;
    exp += 1;
    if (exp > 1023) return Infinity;
    return Number(mantissa) * 2 ** (exp - 52);
  }

  if (mantissa === 0n) return 0;
  return Number(mantissa) * 2 ** shift;
}

function contextShare(tokens: number, capacity: number, multiplier: number) {
  if (tokens === 0 || multiplier === 0) return 0;
  const tokensFraction = decimalFraction(tokens);
  const capacityFraction = decimalFraction(capacity);
  const multiplierFraction = decimalFraction(multiplier);
  return fractionToNumber({
    num:
      50n * multiplierFraction.num * tokensFraction.num * capacityFraction.den,
    den: multiplierFraction.den * tokensFraction.den * capacityFraction.num,
  });
}

/** Explain the measured score as per-item contributions without simulating loads. */
export function breakdownLoadScore(
  input: LoadScoreInput,
): MarginalItemScoreBreakdown {
  const score = calculateLoadScore(input);
  const rows: MarginalItemScoreRow[] = [];
  const multiplier = input.multiplier ?? 5;

  for (const [position, item] of input.items.entries()) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (!present) continue;

    const contextContribution =
      score.contextCapacity === null || score.contextCapacity === 0
        ? null
        : contextShare(item.tokens, score.contextCapacity, multiplier);
    rows.push({
      position,
      tokens: item.tokens,
      itemCountContribution: 0.5,
      contextContribution,
      totalContribution:
        contextContribution === null ? null : 0.5 + contextContribution,
      contextCapacity: score.contextCapacity,
    });
  }

  const residentCount = input.residentCount ?? 0;
  if (residentCount > 0) {
    const tokens = input.residentTokens ?? 0;
    const contextContribution =
      score.contextCapacity === null || score.contextCapacity === 0
        ? null
        : contextShare(tokens, score.contextCapacity, multiplier);
    rows.push({
      position: null,
      tokens,
      itemCountContribution: residentCount / 2,
      contextContribution,
      totalContribution:
        contextContribution === null
          ? null
          : residentCount / 2 + contextContribution,
      contextCapacity: score.contextCapacity,
    });
  }

  return { score, rows };
}
