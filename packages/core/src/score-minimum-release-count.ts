import {
  calculateLoadScore,
  type LoadItem,
  type LoadScoreInput,
} from "./load-score.ts";

export type MinimumReleaseResult =
  | { status: "target-met"; count: 0; projectedScore: string }
  | { status: "possible"; count: number; projectedScore: string }
  | { status: "impossible"; count: null; projectedScore: string }
  | { status: "unknown"; count: null; projectedScore: "unknown" };

type DecimalFraction = { num: bigint; den: bigint };

type EligibleCandidate = {
  index: number;
  tokens: number;
  fraction: DecimalFraction;
};

// Interpret a finite non-negative number using its decimal string, including exponents.
function decimalFraction(value: number): DecimalFraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function addDecimal(a: DecimalFraction, b: DecimalFraction): DecimalFraction {
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function scaleDecimal(fraction: DecimalFraction, targetDen: bigint): bigint {
  return fraction.num * (targetDen / fraction.den);
}

function itemIsPresent(item: LoadItem): boolean {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function isEligibleForRelease(item: LoadItem): boolean {
  return (
    item.loaded &&
    !item.resident &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function isDisplayBelowBoundary(
  display: string,
  boundary: DecimalFraction,
): boolean {
  const [whole, fractional = ""] = display.split(".");
  const tenths = BigInt(whole) * 10n + (fractional ? BigInt(fractional) : 0n);
  return tenths * boundary.den < boundary.num * 10n;
}

/**
 * Find the fewest explicitly eligible items whose removal puts the displayed
 * score strictly below the boundary. The caller supplies indexes into input.items.
 * Items retained in context, resident at measurement, or without a tool
 * definition in context cannot be fully removed by this calculation.
 */
export function calculateMinimumReleaseCount(
  input: LoadScoreInput,
  displayedBoundary: number,
  eligibleItemIndexes: readonly number[],
): MinimumReleaseResult {
  if (!Number.isFinite(displayedBoundary) || displayedBoundary < 0) {
    throw new RangeError("displayedBoundary must be finite and non-negative");
  }
  const boundary = decimalFraction(displayedBoundary);

  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (isDisplayBelowBoundary(baseline.display, boundary)) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
    };
  }

  const itemCount = input.items.length;
  const eligibleIndexSet = new Set<number>();
  for (const index of eligibleItemIndexes) {
    if (Number.isInteger(index) && index >= 0 && index < itemCount) {
      eligibleIndexSet.add(index);
    }
  }

  const unlistedTokens = decimalFraction(input.residentTokens ?? 0);
  let baseCount = BigInt(input.residentCount ?? 0);
  let baseTokens = unlistedTokens;
  let residentTokens = unlistedTokens;
  const eligible: EligibleCandidate[] = [];

  for (let index = 0; index < itemCount; index += 1) {
    const item = input.items[index];
    const tokenFraction = decimalFraction(item.tokens);
    const present = itemIsPresent(item);
    if (present) {
      baseCount += 1n;
      baseTokens = addDecimal(baseTokens, tokenFraction);
    }
    if (item.resident && (present || item.residentTokens !== undefined)) {
      const measured =
        item.residentTokens === undefined
          ? tokenFraction
          : decimalFraction(item.residentTokens);
      residentTokens = addDecimal(residentTokens, measured);
    }
    if (eligibleIndexSet.has(index) && isEligibleForRelease(item)) {
      eligible.push({ index, tokens: item.tokens, fraction: tokenFraction });
    }
  }

  if (eligible.length === 0) {
    return {
      status: "impossible",
      count: null,
      projectedScore: baseline.display,
    };
  }

  eligible.sort((a, b) => b.tokens - a.tokens || a.index - b.index);

  let commonDen = baseTokens.den;
  for (const candidate of eligible) {
    if (candidate.fraction.den > commonDen) commonDen = candidate.fraction.den;
  }
  const baseTokensScaled = scaleDecimal(baseTokens, commonDen);
  const prefixScaled: bigint[] = new Array(eligible.length + 1);
  prefixScaled[0] = 0n;
  for (let i = 0; i < eligible.length; i += 1) {
    prefixScaled[i + 1] =
      prefixScaled[i] + scaleDecimal(eligible[i].fraction, commonDen);
  }

  const capacity =
    input.freeContext !== undefined
      ? addDecimal(decimalFraction(input.freeContext), residentTokens)
      : decimalFraction(input.totalContext ?? 0);
  const factor = decimalFraction(input.multiplier ?? 5);
  const scale = factor.den * commonDen * capacity.num;
  const den = 2n * scale;
  const twoDen = 2n * den;
  const tokenCoeff = 100n * factor.num * capacity.den;
  const boundaryTarget = boundary.num * 10n;

  const isPrefixBelowBoundary = (count: number): boolean => {
    const remainingCount = baseCount - BigInt(count);
    const remainingTokens = baseTokensScaled - prefixScaled[count];
    const rawNum = remainingCount * scale + remainingTokens * tokenCoeff;
    const tenths = (20n * rawNum + den) / twoDen;
    return tenths * boundary.den < boundaryTarget;
  };

  const scoreAtPrefix = (count: number): string => {
    const removed = new Set<number>();
    for (let i = 0; i < count; i += 1) {
      removed.add(eligible[i].index);
    }
    return calculateLoadScore({
      ...input,
      items: input.items.map((item, itemIndex) =>
        removed.has(itemIndex) ? { ...item, loaded: false } : item,
      ),
    }).display;
  };

  let low = 1;
  let high = eligible.length;
  let firstBelow: number | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (isPrefixBelowBoundary(middle)) {
      firstBelow = middle;
      high = middle - 1;
    } else {
      low = middle + 1;
    }
  }

  if (firstBelow === null) {
    return {
      status: "impossible",
      count: null,
      projectedScore: scoreAtPrefix(eligible.length),
    };
  }
  return {
    status: "possible",
    count: firstBelow,
    projectedScore: scoreAtPrefix(firstBelow),
  };
}
