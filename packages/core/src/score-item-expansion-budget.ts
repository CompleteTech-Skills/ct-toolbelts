import {
  addDecimalNumbers,
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";

export type ScoreWarningLevel = "warning" | "slow-down" | "strong-warning";

export type ScoreItemExpansionBudget =
  | {
      status: "unknown-capacity";
      targetLevel: ScoreWarningLevel;
      currentScore: LoadScore;
      additionalTokens: null;
    }
  | {
      status: "already-reached";
      targetLevel: ScoreWarningLevel;
      currentScore: LoadScore;
      additionalTokens: 0;
    }
  | {
      status: "zero-multiplier";
      targetLevel: ScoreWarningLevel;
      currentScore: LoadScore;
      additionalTokens: null;
    }
  | {
      status: "limited";
      targetLevel: ScoreWarningLevel;
      currentScore: LoadScore;
      additionalTokens: number;
      scoreAtBudget: LoadScore;
      scoreAtNextToken: LoadScore;
    };

const LEVEL_RANK: Readonly<Record<LoadScoreLevel, number>> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const THRESHOLD_TENTHS: Readonly<Record<ScoreWarningLevel, bigint>> = {
  warning: 250n,
  "slow-down": 500n,
  "strong-warning": 750n,
};

type Fraction = { num: bigint; den: bigint };

const MAX_SAFE_BUDGET = BigInt(Number.MAX_SAFE_INTEGER - 1);
const MAX_REPRESENTABLE_NEXT_TOKENS = Number.MAX_SAFE_INTEGER + 1;
const MAX_CORRECTION_STEPS = 64;

function decimalFraction(value: number): Fraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function addFraction(a: Fraction, b: Fraction): Fraction {
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function exactScoreFractions(input: LoadScoreInput): {
  exactTokens: Fraction;
  capacityFraction: Fraction;
} {
  let exactTokens = decimalFraction(input.residentTokens ?? 0);
  let residentTokens = decimalFraction(input.residentTokens ?? 0);

  for (const item of input.items) {
    const present = isItemCounted(item);
    if (present) {
      exactTokens = addFraction(exactTokens, decimalFraction(item.tokens));
    }
    if (item.resident && (present || item.residentTokens !== undefined)) {
      residentTokens = addFraction(
        residentTokens,
        decimalFraction(item.residentTokens ?? item.tokens),
      );
    }
  }

  const capacityFraction =
    input.freeContext !== undefined
      ? addFraction(decimalFraction(input.freeContext), residentTokens)
      : decimalFraction(input.totalContext ?? 0);

  return { exactTokens, capacityFraction };
}

function assertRepresentableWholeTokenStep(
  baseTokens: number,
  budget: number,
): void {
  if (
    !Number.isSafeInteger(budget) ||
    budget < 0 ||
    !Number.isSafeInteger(budget + 1)
  ) {
    throw new RangeError(
      "Expansion budget exceeds safe integer range for distinct whole-token endpoints",
    );
  }
  const tokensAtBudget = addDecimalNumbers(baseTokens, budget);
  const tokensAtNextToken = addDecimalNumbers(baseTokens, budget + 1);
  if (
    !Number.isFinite(tokensAtBudget) ||
    !Number.isFinite(tokensAtNextToken) ||
    tokensAtNextToken <= tokensAtBudget ||
    tokensAtBudget > Number.MAX_SAFE_INTEGER ||
    tokensAtNextToken > MAX_REPRESENTABLE_NEXT_TOKENS
  ) {
    throw new RangeError(
      "Expanded item token count cannot represent distinct whole-token endpoints",
    );
  }
}

function isWarningLevel(value: string): value is ScoreWarningLevel {
  return (
    value === "warning" || value === "slow-down" || value === "strong-warning"
  );
}

function isItemCounted(item: LoadItem): boolean {
  if (item.inContext !== undefined || item.residentTokens !== undefined) {
    return (
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  }
  return (
    Boolean(item.loaded || item.resident) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function hasReachedLevel(
  score: LoadScore,
  targetLevel: ScoreWarningLevel,
): boolean {
  return (
    score.level !== null && LEVEL_RANK[score.level] >= LEVEL_RANK[targetLevel]
  );
}

function withExpandedItem(
  input: LoadScoreInput,
  itemIndex: number,
  additionalTokens: number,
): LoadScoreInput {
  const items = input.items.map((item, index) => {
    if (index !== itemIndex) return item;
    return {
      ...item,
      tokens: addDecimalNumbers(item.tokens, additionalTokens),
      ...(item.resident && item.residentTokens === undefined
        ? { residentTokens: item.tokens }
        : {}),
    };
  });
  return { ...input, items };
}

function estimateBudget(
  count: number,
  tokens: Fraction,
  capacity: Fraction,
  multiplier: number,
  targetLevel: ScoreWarningLevel,
): number {
  const factor = decimalFraction(multiplier);
  const thresholdTenths = THRESHOLD_TENTHS[targetLevel];

  // Mirror displayScore() in load-score.ts:
  //   den = 2 * factor.den * tokens.den * capacity.num
  //   num = count * factor.den * tokens.den * capacity.num + 100 * factor.num * tokens.num * capacity.den
  //   tenths = floor((20 * num + den) / (2 * den)) >= thresholdTenths
  //   iff 20 * num >= (2 * thresholdTenths - 1) * den
  const den = 2n * factor.den * tokens.den * capacity.num;
  const baseNum =
    BigInt(count) * factor.den * tokens.den * capacity.num +
    100n * factor.num * tokens.num * capacity.den;
  const stepPerToken = 20n * 100n * factor.num * tokens.den * capacity.den;
  const rhs = (2n * thresholdTenths - 1n) * den;
  const gap = rhs - 20n * baseNum;

  if (gap <= 0n) {
    return 0;
  }

  const crossing = (gap + stepPerToken - 1n) / stepPerToken;
  const budget = crossing - 1n;
  if (budget > MAX_SAFE_BUDGET) {
    throw new RangeError(
      "Expansion budget exceeds safe integer range for distinct whole-token endpoints",
    );
  }
  return Number(budget);
}

/**
 * Calculate how many additional whole tokens a currently counted item can absorb
 * before the displayed load score reaches the specified warning level.
 *
 * Reuses `calculateLoadScore` as the authority and preserves measurement-time
 * residency when expanding a resident item whose `residentTokens` was omitted.
 */
export function calculateScoreItemExpansionBudget(
  input: LoadScoreInput,
  itemIndex: number,
  targetLevel: ScoreWarningLevel,
): ScoreItemExpansionBudget {
  if (!isWarningLevel(targetLevel)) {
    throw new RangeError(
      "targetLevel must be 'warning', 'slow-down', or 'strong-warning'",
    );
  }
  if (
    !Number.isInteger(itemIndex) ||
    itemIndex < 0 ||
    itemIndex >= input.items.length
  ) {
    throw new RangeError("itemIndex must be a valid index into input.items");
  }

  const currentScore = calculateLoadScore(input);
  const targetItem = input.items[itemIndex];
  if (!isItemCounted(targetItem)) {
    throw new RangeError("Target item must be currently counted");
  }

  if (currentScore.level === null || currentScore.contextCapacity === null) {
    return {
      status: "unknown-capacity",
      targetLevel,
      currentScore,
      additionalTokens: null,
    };
  }

  if (hasReachedLevel(currentScore, targetLevel)) {
    return {
      status: "already-reached",
      targetLevel,
      currentScore,
      additionalTokens: 0,
    };
  }

  const multiplier = input.multiplier ?? 5;
  if (multiplier === 0) {
    return {
      status: "zero-multiplier",
      targetLevel,
      currentScore,
      additionalTokens: null,
    };
  }

  const { exactTokens, capacityFraction } = exactScoreFractions(input);
  let budget = estimateBudget(
    currentScore.itemCount,
    exactTokens,
    capacityFraction,
    multiplier,
    targetLevel,
  );
  assertRepresentableWholeTokenStep(targetItem.tokens, budget);

  // Confirm both sides of the boundary directly with calculateLoadScore.
  let steps = 0;
  let scoreAtBudget = calculateLoadScore(
    withExpandedItem(input, itemIndex, budget),
  );
  while (budget > 0 && hasReachedLevel(scoreAtBudget, targetLevel)) {
    if (steps >= MAX_CORRECTION_STEPS) {
      throw new RangeError(
        "Expansion budget correction exceeded safe iteration limit",
      );
    }
    budget -= 1;
    steps += 1;
    assertRepresentableWholeTokenStep(targetItem.tokens, budget);
    scoreAtBudget = calculateLoadScore(
      withExpandedItem(input, itemIndex, budget),
    );
  }

  let scoreAtNextToken = calculateLoadScore(
    withExpandedItem(input, itemIndex, budget + 1),
  );
  while (!hasReachedLevel(scoreAtNextToken, targetLevel)) {
    if (steps >= MAX_CORRECTION_STEPS) {
      throw new RangeError(
        "Expansion budget correction exceeded safe iteration limit",
      );
    }
    budget += 1;
    steps += 1;
    assertRepresentableWholeTokenStep(targetItem.tokens, budget);
    scoreAtBudget = scoreAtNextToken;
    scoreAtNextToken = calculateLoadScore(
      withExpandedItem(input, itemIndex, budget + 1),
    );
  }

  return {
    status: "limited",
    targetLevel,
    currentScore,
    additionalTokens: budget,
    scoreAtBudget,
    scoreAtNextToken,
  };
}
