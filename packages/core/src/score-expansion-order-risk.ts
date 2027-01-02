import {
  calculateScoreJointExpansion,
  type ScoreJointExpansion,
} from "./score-joint-expansion.ts";
import {
  addDecimalNumbers,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"] as const;
type HigherLevel = (typeof LEVELS)[number];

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

function subtractFraction(after: Fraction, before: Fraction): Fraction {
  const den = after.den > before.den ? after.den : before.den;
  return {
    num: after.num * (den / after.den) - before.num * (den / before.den),
    den,
  };
}

function compareFraction(a: Fraction, b: Fraction): number {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

function effectiveGrowth(
  input: LoadScoreInput,
  expansion: ScoreJointExpansion,
): Fraction {
  const current = input.items[expansion.itemIndex].tokens;
  const updated = addDecimalNumbers(current, expansion.additionalTokens);
  return subtractFraction(decimalFraction(updated), decimalFraction(current));
}

export type ScoreExpansionOrderRisk = {
  baseline: LoadScore;
  levels: readonly {
    level: HigherLevel;
    status: "possible" | "impossible" | "unknown";
    earliest: {
      step: number;
      order: readonly ScoreJointExpansion[];
      score: LoadScore;
    } | null;
    latest: {
      step: number;
      order: readonly ScoreJointExpansion[];
      score: LoadScore;
    } | null;
  }[];
};

/** Bounds the first higher displayed-level crossing over every expansion order. */
export function calculateScoreExpansionOrderRisk(
  input: LoadScoreInput,
  expansions: readonly ScoreJointExpansion[],
): ScoreExpansionOrderRisk {
  const ordered = calculateScoreJointExpansion(input, expansions);
  const baseline = ordered.baseline;
  if (baseline.level === null) {
    return {
      baseline,
      levels: LEVELS.slice(1).map((level) => ({
        level,
        status: "unknown",
        earliest: null,
        latest: null,
      })),
    };
  }

  const baselineRank = LEVELS.indexOf(baseline.level);
  const targets = LEVELS.slice(baselineRank + 1);
  const withGrowth = expansions.map((expansion) => ({
    expansion,
    growth: effectiveGrowth(input, expansion),
  }));
  const ascending = [...withGrowth]
    .sort(
      (a, b) =>
        compareFraction(a.growth, b.growth) ||
        a.expansion.itemIndex - b.expansion.itemIndex,
    )
    .map(({ expansion }) => expansion);
  const descending = [...withGrowth]
    .sort(
      (a, b) =>
        compareFraction(b.growth, a.growth) ||
        a.expansion.itemIndex - b.expansion.itemIndex,
    )
    .map(({ expansion }) => expansion);

  const crossingsByOrder = (order: readonly ScoreJointExpansion[]) =>
    calculateScoreJointExpansion(input, order).steps;
  const descendingSteps = crossingsByOrder(descending);
  const ascendingSteps = crossingsByOrder(ascending);
  const firstCrossing = (
    order: readonly ScoreJointExpansion[],
    steps: ReturnType<typeof crossingsByOrder>,
    target: HigherLevel,
  ): ScoreExpansionOrderRisk["levels"][number]["earliest"] => {
    const crossing = steps.find(
      ({ score }) =>
        LEVELS.indexOf(score.level ?? "good") >= LEVELS.indexOf(target),
    );
    return crossing === undefined
      ? null
      : { step: crossing.step, order, score: crossing.score };
  };

  return {
    baseline,
    levels: targets.map((level) => {
      const earliest = firstCrossing(descending, descendingSteps, level);
      const latest = firstCrossing(ascending, ascendingSteps, level);
      if (earliest === null) {
        return { level, status: "impossible", earliest: null, latest: null };
      }
      return { level, status: "possible", earliest, latest };
    }),
  };
}
