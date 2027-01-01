import {
  calculateLoadScore,
  type LoadItem,
  type LoadScoreInput,
} from "./load-score.ts";

export const DISPLAYED_SCORE_THRESHOLDS = [25, 50, 75] as const;

export type ScoreGroup = {
  id: string;
  items: readonly LoadItem[];
};

export type ScoreGroupOrderBound = {
  threshold: (typeof DISPLAYED_SCORE_THRESHOLDS)[number];
  status: "possible" | "impossible" | "unknown";
  earliest: { prefixLength: number; order: string[] } | null;
  latest: { prefixLength: number; order: string[] } | null;
};

type Fraction = { num: bigint; den: bigint };

type GroupContribution = {
  id: string;
  contribution: Fraction;
};

type ScaledGroupContribution = {
  id: string;
  value: bigint;
};

function nonNegativeFinite(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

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
  if (a.den === b.den) return { num: a.num + b.num, den: a.den };
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function multiply(a: Fraction, b: Fraction): Fraction {
  return { num: a.num * b.num, den: a.den * b.den };
}

function scaleTo(value: Fraction, targetDen: bigint): bigint {
  return value.den === targetDen
    ? value.num
    : value.num * (targetDen / value.den);
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

function groupTerms(group: ScoreGroup): { count: bigint; tokens: Fraction } {
  let count = 0n;
  let tokens: Fraction = { num: 0n, den: 1n };
  for (const item of group.items) {
    const itemTokens = nonNegativeFinite("item tokens", item.tokens);
    const present =
      item.inContext !== false &&
      (item.loaded || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1n;
      tokens = add(tokens, decimalFraction(itemTokens));
    }
  }
  return { count, tokens };
}

function findCrossings(
  ordered: readonly ScaledGroupContribution[],
  baseValue: bigint,
  targets: readonly bigint[],
  stopAt: number = targets.length,
): (number | null)[] {
  const crossings: (number | null)[] = Array(targets.length).fill(null);
  let next = 0;
  while (next < stopAt && baseValue >= targets[next]) {
    crossings[next] = 0;
    next += 1;
  }
  let total = baseValue;
  for (let index = 0; index < ordered.length && next < stopAt; index += 1) {
    total += ordered[index].value;
    while (next < stopAt && total >= targets[next]) {
      crossings[next] = index + 1;
      next += 1;
    }
  }
  return crossings;
}

/** Bound the first displayed warning prefix while keeping the measurement fixed. */
export function calculateScoreGroupOrderBounds(
  initial: LoadScoreInput,
  groups: readonly ScoreGroup[],
): ScoreGroupOrderBound[] {
  const initialScore = calculateLoadScore(initial);
  const ids = new Set<string>();
  const groupIds: string[] = [];
  for (const group of groups) {
    const id = group.id;
    if (!id || ids.has(id)) {
      throw new RangeError("group ids must be non-empty and unique");
    }
    ids.add(id);
    groupIds.push(id);
  }

  if (
    initialScore.contextCapacity === null ||
    initialScore.contextCapacity === 0
  ) {
    return DISPLAYED_SCORE_THRESHOLDS.map((threshold) => ({
      threshold,
      status: "unknown",
      earliest: null,
      latest: null,
    }));
  }

  const baseDisplay = Number(initialScore.display);
  const unresolvedIndices: number[] = [];
  for (let index = 0; index < DISPLAYED_SCORE_THRESHOLDS.length; index += 1) {
    if (baseDisplay < DISPLAYED_SCORE_THRESHOLDS[index]) {
      unresolvedIndices.push(index);
    }
  }

  if (unresolvedIndices.length === 0) {
    return DISPLAYED_SCORE_THRESHOLDS.map((threshold) => ({
      threshold,
      status: "possible",
      earliest: { prefixLength: 0, order: [] },
      latest: { prefixLength: 0, order: [] },
    }));
  }

  // All groups share the same capacity and multiplier, so this exact
  // numerator preserves the scorer's decimal ordering without division.
  const unlistedTokens = decimalFraction(initial.residentTokens ?? 0);
  let baseCount = BigInt(initial.residentCount ?? 0);
  let baseTokens = unlistedTokens;
  let residentTokens = unlistedTokens;
  for (const item of initial.items) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      baseCount += 1n;
      baseTokens = add(baseTokens, decimalFraction(item.tokens));
    }
    if (item.resident && (present || item.residentTokens !== undefined)) {
      residentTokens = add(
        residentTokens,
        decimalFraction(item.residentTokens ?? item.tokens),
      );
    }
  }
  const capacity =
    initial.freeContext !== undefined
      ? add(decimalFraction(initial.freeContext), residentTokens)
      : decimalFraction(initial.totalContext!);
  const multiplier = decimalFraction(initial.multiplier ?? 5);
  const hundredMultiplier = multiply({ num: 100n, den: 1n }, multiplier);

  const contributionOf = (count: bigint, tokens: Fraction): Fraction =>
    add(
      multiply({ num: count, den: 1n }, capacity),
      multiply(hundredMultiplier, tokens),
    );

  const baseContribution = contributionOf(baseCount, baseTokens);
  let commonDen = baseContribution.den;
  const rawContributions: GroupContribution[] = new Array(groups.length);
  for (let index = 0; index < groups.length; index += 1) {
    const { count, tokens } = groupTerms(groups[index]);
    const contribution = contributionOf(count, tokens);
    if (contribution.den > commonDen) commonDen = contribution.den;
    rawContributions[index] = { id: groupIds[index], contribution };
  }

  const baseValue = scaleTo(baseContribution, commonDen);
  const ascending: ScaledGroupContribution[] = rawContributions.map(
    ({ id, contribution }) => ({ id, value: scaleTo(contribution, commonDen) }),
  );
  ascending.sort((a, b) =>
    a.value < b.value
      ? -1
      : a.value > b.value
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
  const descending = [...ascending].reverse();

  // Displayed half-up rounding reaches integer threshold T when
  // score = totalContribution / (2 * capacity) >= (10*T - 0.5) / 10,
  // i.e. 10 * capacity.den * totalScaled >= (20*T - 1) * commonDen * capacity.num.
  const targetDenominator = 10n * capacity.den;
  const targets = DISPLAYED_SCORE_THRESHOLDS.map((threshold) =>
    ceilDiv(
      (20n * BigInt(threshold) - 1n) * commonDen * capacity.num,
      targetDenominator,
    ),
  );

  const earliestCrossings = findCrossings(descending, baseValue, targets);
  let reachableCount = 0;
  for (let index = 0; index < DISPLAYED_SCORE_THRESHOLDS.length; index += 1) {
    if (earliestCrossings[index] !== null) reachableCount = index + 1;
  }
  const latestCrossings =
    reachableCount === 0
      ? []
      : findCrossings(ascending, baseValue, targets, reachableCount);

  const descendingIds =
    reachableCount === 0 ? [] : descending.map(({ id }) => id);
  const ascendingIds =
    reachableCount === 0 ? [] : ascending.map(({ id }) => id);

  return DISPLAYED_SCORE_THRESHOLDS.map((threshold, index) => {
    if (baseDisplay >= threshold) {
      return {
        threshold,
        status: "possible",
        earliest: { prefixLength: 0, order: [] },
        latest: { prefixLength: 0, order: [] },
      };
    }
    const minCount = earliestCrossings[index];
    if (minCount === null) {
      return { threshold, status: "impossible", earliest: null, latest: null };
    }
    const maxCount = latestCrossings[index]!;
    return {
      threshold,
      status: "possible",
      earliest: {
        prefixLength: minCount,
        order: descendingIds.slice(),
      },
      latest: { prefixLength: maxCount, order: ascendingIds.slice() },
    };
  });
}
