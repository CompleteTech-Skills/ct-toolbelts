import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type UnavoidableRemovalsResult =
  | {
      status: "target-met";
      count: 0;
      projectedScore: string;
      requiredIndexes: [];
      interchangeableIndexes: [];
      excludedIndexes: [];
    }
  | {
      status: "possible";
      count: number;
      projectedScore: string;
      requiredIndexes: number[];
      interchangeableIndexes: number[];
      excludedIndexes: number[];
    }
  | {
      status: "impossible";
      count: null;
      projectedScore: string;
      requiredIndexes: [];
      interchangeableIndexes: [];
      excludedIndexes: [];
    }
  | {
      status: "unknown";
      count: null;
      projectedScore: "unknown";
      requiredIndexes: [];
      interchangeableIndexes: [];
      excludedIndexes: [];
    };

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

function parseDisplayTenths(display: string): bigint {
  const [whole, fractional = ""] = display.split(".");
  return BigInt(whole) * 10n + (fractional ? BigInt(fractional) : 0n);
}

function isDisplayBelowBoundary(
  display: string,
  boundary: DecimalFraction,
): boolean {
  return parseDisplayTenths(display) * boundary.den < boundary.num * 10n;
}

function scoreWithRemoved(
  input: LoadScoreInput,
  removed: ReadonlySet<number>,
): string {
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, itemIndex) =>
      removed.has(itemIndex) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function isBelowBoundary(
  input: LoadScoreInput,
  boundary: DecimalFraction,
  removed: ReadonlySet<number>,
): boolean {
  return isDisplayBelowBoundary(scoreWithRemoved(input, removed), boundary);
}

/**
 * Partition explicitly eligible items by whether they appear in every, some,
 * or no minimum-size removal set that puts the displayed score strictly below
 * `displayedBoundary`. Follows the exact eligibility rules and measured
 * capacity semantics of `calculateMinimumReleaseCount`, reuses
 * `calculateLoadScore` for half-up comparisons, and preserves the first-seen
 * order of eligible indexes from `eligibleItemIndexes`.
 */
export function calculateUnavoidableRemovals(
  input: LoadScoreInput,
  displayedBoundary: number,
  eligibleItemIndexes: readonly number[],
): UnavoidableRemovalsResult {
  if (!Number.isFinite(displayedBoundary) || displayedBoundary < 0) {
    throw new RangeError("displayedBoundary must be finite and non-negative");
  }
  const boundary = decimalFraction(displayedBoundary);

  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }
  if (isDisplayBelowBoundary(baseline.display, boundary)) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }

  const seen = new Set<number>();
  const eligible = eligibleItemIndexes.filter((index) => {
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
  });

  if (eligible.length === 0) {
    return {
      status: "impossible",
      count: null,
      projectedScore: baseline.display,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }

  const byTokensDesc = eligible
    .slice()
    .sort((a, b) => input.items[b].tokens - input.items[a].tokens || a - b);

  const allRemovedScore = scoreWithRemoved(input, new Set(byTokensDesc));
  if (!isDisplayBelowBoundary(allRemovedScore, boundary)) {
    return {
      status: "impossible",
      count: null,
      projectedScore: allRemovedScore,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }

  // Binary search for the smallest k in [1, byTokensDesc.length] where
  // removing the k largest eligible items drops the displayed score strictly
  // below displayedBoundary.
  let lo = 1;
  let hi = byTokensDesc.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = new Set(byTokensDesc.slice(0, mid));
    if (isBelowBoundary(input, boundary, candidate)) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const count = lo;
  const baseSet = new Set(byTokensDesc.slice(0, count));
  const projectedScore = scoreWithRemoved(input, baseSet);

  const requiredSet = new Set<number>();
  const excludedSet = new Set<number>();

  if (count === byTokensDesc.length) {
    for (const index of byTokensDesc) {
      requiredSet.add(index);
    }
  } else {
    const nextBest = byTokensDesc[count];
    // For j in [0, count - 1], replacing byTokensDesc[j] with nextBest yields
    // a token sum that is non-decreasing with j. Binary search for the first j
    // where excluding byTokensDesc[j] still stays below the boundary.
    let rLo = 0;
    let rHi = count;
    while (rLo < rHi) {
      const mid = Math.floor((rLo + rHi) / 2);
      const swapped = new Set(baseSet);
      swapped.delete(byTokensDesc[mid]);
      swapped.add(nextBest);
      if (isBelowBoundary(input, boundary, swapped)) {
        rHi = mid;
      } else {
        rLo = mid + 1;
      }
    }
    for (let j = 0; j < rLo; j += 1) {
      requiredSet.add(byTokensDesc[j]);
    }

    const weakestInBase = byTokensDesc[count - 1];
    // For j in [count, byTokensDesc.length - 1], replacing weakestInBase with
    // byTokensDesc[j] yields a token sum that is non-increasing with j. Binary
    // search for the first j that can no longer stay below the boundary.
    let eLo = count;
    let eHi = byTokensDesc.length;
    while (eLo < eHi) {
      const mid = Math.floor((eLo + eHi) / 2);
      const swapped = new Set(baseSet);
      swapped.delete(weakestInBase);
      swapped.add(byTokensDesc[mid]);
      if (isBelowBoundary(input, boundary, swapped)) {
        eLo = mid + 1;
      } else {
        eHi = mid;
      }
    }
    for (let j = eLo; j < byTokensDesc.length; j += 1) {
      excludedSet.add(byTokensDesc[j]);
    }
  }

  const requiredIndexes: number[] = [];
  const interchangeableIndexes: number[] = [];
  const excludedIndexes: number[] = [];
  for (const index of eligible) {
    if (requiredSet.has(index)) {
      requiredIndexes.push(index);
    } else if (excludedSet.has(index)) {
      excludedIndexes.push(index);
    } else {
      interchangeableIndexes.push(index);
    }
  }

  return {
    status: "possible",
    count,
    projectedScore,
    requiredIndexes,
    interchangeableIndexes,
    excludedIndexes,
  };
}
