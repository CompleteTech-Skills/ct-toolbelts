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

function roundHalfUpTenths(value: number): bigint {
  const { numerator, denominator } = decimalFraction(value);
  return (20n * numerator + denominator) / (2n * denominator);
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

  const roundedRows = breakdown.rows.reduce(
    (sum, row) => sum + roundHalfUpTenths(row.totalContribution ?? 0),
    0n,
  );
  const authoritativeTotal = displayedTenths(breakdown.score.display);
  return {
    roundedRowsTenths: safeNumber(roundedRows),
    authoritativeTotalTenths: safeNumber(authoritativeTotal),
    differenceTenths: safeNumber(roundedRows - authoritativeTotal),
  };
}
