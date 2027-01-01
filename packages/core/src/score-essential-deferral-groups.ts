import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";
import type { WholeGroupDeferral } from "./score-whole-group-deferrals.ts";

export type { WholeGroupDeferral };

export type EssentialDeferralGroupsResult =
  | {
      status: "unknown";
      count: null;
      projectedScore: "unknown";
      requiredGroupIds: [];
      interchangeableGroupIds: [];
      excludedGroupIds: [];
    }
  | {
      status: "target-met";
      count: 0;
      projectedScore: string;
      requiredGroupIds: [];
      interchangeableGroupIds: [];
      excludedGroupIds: [];
    }
  | {
      status: "possible";
      count: number;
      projectedScore: string;
      requiredGroupIds: string[];
      interchangeableGroupIds: string[];
      excludedGroupIds: string[];
    }
  | {
      status: "impossible";
      count: null;
      projectedScore: string;
      requiredGroupIds: [];
      interchangeableGroupIds: [];
      excludedGroupIds: [];
    };

type Fraction = { num: bigint; den: bigint };

// Interpret each finite non-negative number using its decimal string, including exponents.
function decimalFraction(value: number): Fraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function add(a: Fraction, b: Fraction): Fraction {
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function multiply(a: Fraction, b: Fraction): Fraction {
  return { num: a.num * b.num, den: a.den * b.den };
}

function compare(a: Fraction, b: Fraction): number {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

function parseDisplayTenths(display: string): bigint {
  const [whole, fractional = ""] = display.split(".");
  return BigInt(whole) * 10n + (fractional ? BigInt(fractional) : 0n);
}

function isDisplayBelowBoundary(display: string, boundary: Fraction): boolean {
  return parseDisplayTenths(display) * boundary.den < boundary.num * 10n;
}

function exactCapacityFraction(input: LoadScoreInput): Fraction {
  if (input.freeContext === undefined) {
    return decimalFraction(input.totalContext!);
  }
  let residentTokens =
    input.residentTokens === undefined
      ? { num: 0n, den: 1n }
      : decimalFraction(input.residentTokens);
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

function isRemovable(input: LoadScoreInput, index: number): boolean {
  const item = input.items[index];
  return (
    item.loaded &&
    !item.resident &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function scoreWithoutGroups(
  input: LoadScoreInput,
  groups: readonly WholeGroupDeferral[],
): string {
  const removed = new Set<number>();
  for (const group of groups) {
    for (const index of group.itemIndexes) {
      removed.add(index);
    }
  }
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function isBelowBoundaryWithoutGroups(
  input: LoadScoreInput,
  boundary: Fraction,
  groups: readonly WholeGroupDeferral[],
): boolean {
  return isDisplayBelowBoundary(scoreWithoutGroups(input, groups), boundary);
}

/**
 * Classify disjoint whole groups by whether they appear in every (required),
 * some (interchangeable), or no (excluded) minimum-count deferral set that
 * puts the displayed score strictly below `displayedBoundary`.
 *
 * Reuses the eligibility, validation, and measured-capacity rules of
 * `calculateWholeGroupDeferrals` and the half-up displayed-boundary semantics
 * of `calculateUnavoidableRemovals`. Uses exact rational contributions
 * including item count and avoids subset enumeration. Preserves caller order
 * from `groups` in the returned id lists.
 */
export function calculateEssentialDeferralGroups(
  input: LoadScoreInput,
  displayedBoundary: number,
  groups: readonly WholeGroupDeferral[],
): EssentialDeferralGroupsResult {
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
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    };
  }
  if (isDisplayBelowBoundary(baseline.display, boundary)) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    };
  }

  const ids = new Set<string>();
  const assignedIndexes = new Set<number>();
  for (const group of groups) {
    if (!group.id || ids.has(group.id)) {
      throw new RangeError("group ids must be non-empty and unique");
    }
    ids.add(group.id);
    const withinGroup = new Set<number>();
    for (const index of group.itemIndexes) {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= input.items.length
      ) {
        throw new RangeError(
          "group item indexes must be valid indexes into input.items",
        );
      }
      if (withinGroup.has(index) || assignedIndexes.has(index)) {
        throw new RangeError("groups must contain disjoint item indexes");
      }
      withinGroup.add(index);
      assignedIndexes.add(index);
    }
  }

  const eligible = groups.filter(
    (group) =>
      group.itemIndexes.length > 0 &&
      group.itemIndexes.every((index) => isRemovable(input, index)),
  );

  if (eligible.length === 0) {
    return {
      status: "impossible",
      count: null,
      projectedScore: baseline.display,
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    };
  }

  const capacity = exactCapacityFraction(input);
  const multiplier = decimalFraction(input.multiplier ?? 5);
  const hundredMultiplier = multiply({ num: 100n, den: 1n }, multiplier);

  const contributionById = new Map<string, Fraction>();
  for (const group of eligible) {
    let tokens: Fraction = { num: 0n, den: 1n };
    for (const index of group.itemIndexes) {
      tokens = add(tokens, decimalFraction(input.items[index].tokens));
    }
    contributionById.set(
      group.id,
      add(
        multiply({ num: BigInt(group.itemIndexes.length), den: 1n }, capacity),
        multiply(hundredMultiplier, tokens),
      ),
    );
  }

  const sorted = eligible
    .slice()
    .sort(
      (a, b) =>
        compare(contributionById.get(b.id)!, contributionById.get(a.id)!) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

  const allRemovedScore = scoreWithoutGroups(input, sorted);
  if (!isDisplayBelowBoundary(allRemovedScore, boundary)) {
    return {
      status: "impossible",
      count: null,
      projectedScore: allRemovedScore,
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    };
  }

  // Binary search for the smallest k in [1, sorted.length] where deferring
  // the k highest-contribution eligible groups drops the displayed score
  // strictly below displayedBoundary.
  let lo = 1;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (isBelowBoundaryWithoutGroups(input, boundary, sorted.slice(0, mid))) {
      hi = mid;
    } else {
      lo = mid + 1;
    }
  }
  const count = lo;
  const base = sorted.slice(0, count);
  const projectedScore = scoreWithoutGroups(input, base);

  const requiredSet = new Set<string>();
  const excludedSet = new Set<string>();

  if (count === sorted.length) {
    for (const group of sorted) {
      requiredSet.add(group.id);
    }
  } else {
    const nextBest = sorted[count];
    // For j in [0, count - 1], replacing base[j] with nextBest produces a
    // total removed contribution that is non-decreasing with j. Binary search
    // for the first j where dropping base[j] still stays below the boundary.
    let rLo = 0;
    let rHi = count;
    while (rLo < rHi) {
      const mid = Math.floor((rLo + rHi) / 2);
      const swapped = base.slice(0, mid).concat(base.slice(mid + 1), nextBest);
      if (isBelowBoundaryWithoutGroups(input, boundary, swapped)) {
        rHi = mid;
      } else {
        rLo = mid + 1;
      }
    }
    for (let j = 0; j < rLo; j += 1) {
      requiredSet.add(sorted[j].id);
    }

    const prefix = sorted.slice(0, count - 1);
    // For j in [count, sorted.length - 1], replacing base[count - 1] with
    // sorted[j] produces a total removed contribution that is non-increasing
    // with j. Binary search for the first j that fails to stay below boundary.
    let eLo = count;
    let eHi = sorted.length;
    while (eLo < eHi) {
      const mid = Math.floor((eLo + eHi) / 2);
      const swapped = prefix.concat(sorted[mid]);
      if (isBelowBoundaryWithoutGroups(input, boundary, swapped)) {
        eLo = mid + 1;
      } else {
        eHi = mid;
      }
    }
    for (let j = eLo; j < sorted.length; j += 1) {
      excludedSet.add(sorted[j].id);
    }
  }

  const requiredGroupIds: string[] = [];
  const interchangeableGroupIds: string[] = [];
  const excludedGroupIds: string[] = [];
  for (const group of eligible) {
    if (requiredSet.has(group.id)) {
      requiredGroupIds.push(group.id);
    } else if (excludedSet.has(group.id)) {
      excludedGroupIds.push(group.id);
    } else {
      interchangeableGroupIds.push(group.id);
    }
  }

  return {
    status: "possible",
    count,
    projectedScore,
    requiredGroupIds,
    interchangeableGroupIds,
    excludedGroupIds,
  };
}
