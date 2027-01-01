import {
  breakdownLoadScore,
  type MarginalItemScoreBreakdown,
} from "./score-marginal-item-cost.ts";
import type { LoadScoreInput } from "./load-score.ts";

export type ScoreRoundingResiduals = {
  /** Rounded independently displayed row costs, summed in tenths. */
  roundedRowsTenths: number | null;
  /** Authoritative displayed score in tenths, or null when capacity is unknown. */
  authoritativeTotalTenths: number | null;
  /** Row sum minus authoritative total; positive means the rows sum higher. */
  differenceTenths: number | null;
};

type Fraction = { numerator: bigint; denominator: bigint };

function decimalFraction(value: number): Fraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const numerator = BigInt(whole + decimal);
  return exponent >= 0
    ? { numerator: numerator * 10n ** BigInt(exponent), denominator: 1n }
    : { numerator, denominator: 10n ** BigInt(-exponent) };
}

function add(a: Fraction, b: Fraction): Fraction {
  const denominator =
    a.denominator > b.denominator ? a.denominator : b.denominator;
  return {
    numerator:
      a.numerator * (denominator / a.denominator) +
      b.numerator * (denominator / b.denominator),
    denominator,
  };
}

function rowTenths(
  count: number,
  tokens: number,
  multiplier: number,
  capacity: Fraction,
): bigint {
  const tokenFraction = decimalFraction(tokens);
  const multiplierFraction = decimalFraction(multiplier);
  const denominator =
    2n *
    multiplierFraction.denominator *
    tokenFraction.denominator *
    capacity.numerator;
  const numerator =
    BigInt(count) *
      multiplierFraction.denominator *
      tokenFraction.denominator *
      capacity.numerator +
    100n *
      multiplierFraction.numerator *
      tokenFraction.numerator *
      capacity.denominator;
  return (20n * numerator + denominator) / (2n * denominator);
}

function exactCapacity(input: LoadScoreInput): Fraction {
  if (input.freeContext !== undefined) {
    let residentTokens = decimalFraction(input.residentTokens ?? 0);
    for (const item of input.items) {
      const present =
        item.inContext !== false &&
        (item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false);
      if (item.resident && (present || item.residentTokens !== undefined)) {
        residentTokens = add(
          residentTokens,
          decimalFraction(item.residentTokens ?? item.tokens),
        );
      }
    }
    return add(decimalFraction(input.freeContext), residentTokens);
  }
  return decimalFraction(input.totalContext ?? 0);
}

function displayedTenths(display: string): bigint {
  const [whole, fractional = "0"] = display.split(".");
  return BigInt(whole) * 10n + BigInt(fractional);
}

function safeNumber(value: bigint): number {
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("rounded score total exceeds safe integer range");
  }
  return Number(value);
}

/** Compare independently rounded breakdown rows with the authoritative score. */
export function calculateScoreRoundingResiduals(
  input: LoadScoreInput,
): ScoreRoundingResiduals {
  const breakdown: MarginalItemScoreBreakdown = breakdownLoadScore(input);
  if (breakdown.score.display === "unknown") {
    return {
      roundedRowsTenths: null,
      authoritativeTotalTenths: null,
      differenceTenths: null,
    };
  }

  const capacity = exactCapacity(input);
  const multiplier = input.multiplier ?? 5;
  const residentCount = input.residentCount ?? 0;
  const roundedRows = breakdown.rows.reduce(
    (sum, row) =>
      sum +
      rowTenths(
        row.position === null ? residentCount : 1,
        row.tokens,
        multiplier,
        capacity,
      ),
    0n,
  );
  const authoritativeTotal = displayedTenths(breakdown.score.display);
  return {
    roundedRowsTenths: safeNumber(roundedRows),
    authoritativeTotalTenths: safeNumber(authoritativeTotal),
    differenceTenths: safeNumber(roundedRows - authoritativeTotal),
  };
}
