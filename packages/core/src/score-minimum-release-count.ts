import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type MinimumReleaseResult =
  | { status: "target-met"; count: 0; projectedScore: string }
  | { status: "possible"; count: number; projectedScore: string }
  | { status: "impossible"; count: null; projectedScore: string }
  | { status: "unknown"; count: null; projectedScore: "unknown" };

type DecimalFraction = { num: bigint; den: bigint };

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

  const seen = new Set<number>();
  const eligible = eligibleItemIndexes
    .filter((index) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= input.items.length ||
        seen.has(index)
      ) {
        return false;
      }
      seen.add(index);
      const item = input.items[index];
      return (
        item.loaded &&
        !item.resident &&
        item.inContext === undefined &&
        item.residentTokens === undefined &&
        !(item.kind === "tool" && item.definitionInContext === false)
      );
    })
    .sort((a, b) => input.items[b].tokens - input.items[a].tokens || a - b);

  const scoreAtPrefix = (count: number): string => {
    const removed = new Set(eligible.slice(0, count));
    return calculateLoadScore({
      ...input,
      items: input.items.map((item, itemIndex) =>
        removed.has(itemIndex) ? { ...item, loaded: false } : item,
      ),
    }).display;
  };

  if (eligible.length === 0) {
    return {
      status: "impossible",
      count: null,
      projectedScore: baseline.display,
    };
  }

  let low = 1;
  let high = eligible.length;
  let firstBelow: number | null = null;
  let fullProjectedScore: string | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const projectedScore = scoreAtPrefix(middle);
    if (isDisplayBelowBoundary(projectedScore, boundary)) {
      firstBelow = middle;
      high = middle - 1;
    } else {
      low = middle + 1;
      if (middle === eligible.length) fullProjectedScore = projectedScore;
    }
  }

  if (firstBelow === null) {
    return {
      status: "impossible",
      count: null,
      projectedScore: fullProjectedScore ?? scoreAtPrefix(eligible.length),
    };
  }
  return {
    status: "possible",
    count: firstBelow,
    projectedScore: scoreAtPrefix(firstBelow),
  };
}
