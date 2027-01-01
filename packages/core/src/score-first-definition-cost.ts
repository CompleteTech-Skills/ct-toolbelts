import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type ExactLoadScoreRaw,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";

export type FirstDefinitionCostComponent = {
  name: "item-count" | "tokens";
  /** Change in counted items or counted tokens for this step. */
  delta: number;
  /** Raw score change for this step, or null when context capacity is unavailable. */
  scoreDelta: number | null;
  fromScore: number | null;
  toScore: number | null;
};

export type FirstDefinitionCost = {
  before: LoadScore;
  after: LoadScore;
  /** True when the tool was not yet counted before this disclosure. */
  firstDisclosure: boolean;
  itemCountDelta: number;
  tokenDelta: number;
  rawScoreDelta: number | null;
  /** Score impact of adding the item count before applying the token change. */
  countChange: FirstDefinitionCostComponent;
  /** Score impact of applying the visible token change after the count change. */
  tokenChange: FirstDefinitionCostComponent;
  /** Warning levels crossed between the before and after displayed scores. */
  crossedLevels: LoadScoreLevel[];
};

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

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

function subtractFraction(a: Fraction, b: Fraction): Fraction {
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) - b.num * (den / b.den), den };
}

function fractionToNumber(fraction: Fraction): number {
  const negative = fraction.num < 0n;
  const absNum = negative ? -fraction.num : fraction.num;
  const whole = absNum / fraction.den;
  const remainder = absNum % fraction.den;
  if (remainder === 0n) return negative ? -Number(whole) : Number(whole);
  const scale = fraction.den.toString().length - 1;
  const value = Number(`${whole}.${remainder.toString().padStart(scale, "0")}`);
  return negative ? -value : value;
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

function crossedLevels(before: LoadScore, after: LoadScore): LoadScoreLevel[] {
  if (before.level === null || after.level === null) return [];
  const start = LEVEL_ORDER.indexOf(before.level);
  const end = LEVEL_ORDER.indexOf(after.level);
  if (start === end) return [];
  return start < end
    ? LEVEL_ORDER.slice(start + 1, end + 1)
    : LEVEL_ORDER.slice(end, start).reverse();
}

function exactRatioToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;

  const negative = numerator < 0n !== denominator < 0n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;

  let exp = absNum.toString(2).length - absDen.toString(2).length;
  const scaledLess =
    exp >= 0 ? absNum < absDen << BigInt(exp) : absNum << BigInt(-exp) < absDen;
  if (scaledLess) exp -= 1;

  if (exp > 1023) return negative ? -Infinity : Infinity;
  if (exp < -1075) return 0;

  const shift = exp >= -1022 ? exp - 52 : -1074;
  const dividend = shift >= 0 ? absNum : absNum << BigInt(-shift);
  const divisor = shift >= 0 ? absDen << BigInt(shift) : absDen;

  let mantissa = dividend / divisor;
  const twiceRemainder = (dividend % divisor) << 1n;
  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && (mantissa & 1n) === 1n)
  ) {
    mantissa += 1n;
  }

  let value: number;
  if (exp >= -1022 && mantissa === 1n << 53n) {
    mantissa >>= 1n;
    exp += 1;
    if (exp > 1023) return negative ? -Infinity : Infinity;
    value = Number(mantissa) * 2 ** (exp - 52);
  } else if (mantissa === 0n) {
    return 0;
  } else {
    value = Number(mantissa) * 2 ** shift;
  }

  return negative ? -value : value;
}

function scoreDiff(
  fromScore: ExactLoadScoreRaw | null,
  toScore: ExactLoadScoreRaw | null,
): number | null {
  if (fromScore === null || toScore === null) return null;
  if (fromScore.denominator === toScore.denominator) {
    return exactRatioToNumber(
      toScore.numerator - fromScore.numerator,
      toScore.denominator,
    );
  }
  return exactRatioToNumber(
    toScore.numerator * fromScore.denominator -
      fromScore.numerator * toScore.denominator,
    toScore.denominator * fromScore.denominator,
  );
}

/**
 * Calculate the load score cost of showing a code-mode tool definition for the
 * first time (or re-showing/replacing an already visible definition).
 *
 * Uses `calculateLoadScore` for the before, count-only, and after snapshots
 * while keeping the original `freeContext` measurement and resident token
 * contributions fixed.
 */
export function calculateFirstDefinitionCost(
  input: LoadScoreInput,
  itemIndex: number,
  visibleTokens: number,
): FirstDefinitionCost {
  if (
    !Number.isInteger(itemIndex) ||
    itemIndex < 0 ||
    itemIndex >= input.items.length
  ) {
    throw new RangeError("itemIndex must be a valid index into input.items");
  }
  if (!Number.isFinite(visibleTokens) || visibleTokens < 0) {
    throw new RangeError("visibleTokens must be a finite non-negative number");
  }

  const target = input.items[itemIndex];
  if (target.kind !== "tool") {
    throw new RangeError("Target item must be a tool");
  }
  if (target.inContext === false) {
    throw new RangeError("Target tool must not be excluded from context");
  }
  if (!target.loaded && !target.resident && !target.inContext) {
    throw new RangeError(
      "Target tool must be loaded, resident, or retained in context",
    );
  }

  const before = calculateLoadScore(input);
  const wasPresent = isItemCounted(target);

  // Pin residentTokens so disclosing or resizing a resident tool never changes
  // the capacity measured when freeContext was taken.
  const residentPin =
    target.resident && target.residentTokens === undefined
      ? { residentTokens: wasPresent ? target.tokens : 0 }
      : {};

  const afterCountOnlyItem: LoadItem = {
    ...target,
    tokens: wasPresent ? target.tokens : 0,
    definitionInContext: true,
    ...residentPin,
  };
  const afterItem: LoadItem = {
    ...target,
    tokens: visibleTokens,
    definitionInContext: true,
    ...residentPin,
  };

  const afterCountOnlyInput: LoadScoreInput = {
    ...input,
    items: input.items.map((item, index) =>
      index === itemIndex ? afterCountOnlyItem : item,
    ),
  };
  const afterInput: LoadScoreInput = {
    ...input,
    items: input.items.map((item, index) =>
      index === itemIndex ? afterItem : item,
    ),
  };

  const afterCountOnly = calculateLoadScore(afterCountOnlyInput);
  const after = calculateLoadScore(afterInput);

  const beforeExact = exactLoadScoreRaw(input);
  const afterCountOnlyExact = exactLoadScoreRaw(afterCountOnlyInput);
  const afterExact = exactLoadScoreRaw(afterInput);

  const itemCountDelta = after.itemCount - before.itemCount;
  const tokenDelta = fractionToNumber(
    subtractFraction(
      decimalFraction(visibleTokens),
      decimalFraction(wasPresent ? target.tokens : 0),
    ),
  );

  return {
    before,
    after,
    firstDisclosure: !wasPresent,
    itemCountDelta,
    tokenDelta,
    rawScoreDelta: scoreDiff(beforeExact, afterExact),
    countChange: {
      name: "item-count",
      delta: itemCountDelta,
      scoreDelta: scoreDiff(beforeExact, afterCountOnlyExact),
      fromScore: before.rawScore,
      toScore: afterCountOnly.rawScore,
    },
    tokenChange: {
      name: "tokens",
      delta: tokenDelta,
      scoreDelta: scoreDiff(afterCountOnlyExact, afterExact),
      fromScore: afterCountOnly.rawScore,
      toScore: after.rawScore,
    },
    crossedLevels: crossedLevels(before, after),
  };
}
