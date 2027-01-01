import type { LoadItem, LoadScoreInput } from "./load-score.ts";

export type WholeGroupDeferral = {
  id: string;
  /** Indexes into input.items. A group is deferred as one indivisible unit. */
  itemIndexes: readonly number[];
};

export type WholeGroupDeferralResult =
  | { status: "unknown"; count: null; groupIds: []; projectedScore: "unknown" }
  | { status: "target-met"; count: 0; groupIds: []; projectedScore: string }
  | {
      status: "possible";
      count: number;
      groupIds: string[];
      projectedScore: string;
    }
  | { status: "impossible"; count: null; groupIds: []; projectedScore: string };

type Fraction = { num: bigint; den: bigint };

type EligibleGroup = {
  id: string;
  weight: bigint;
};

function nonNegativeFinite(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

function safeResidentCount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("residentCount must be a non-negative safe integer");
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
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function itemIsPresent(item: LoadItem): boolean {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function formatTenths(tenths: bigint): string {
  const fractional = tenths % 10n;
  return `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
}

function isBelowBoundary(tenths: bigint, boundary: Fraction): boolean {
  return tenths * boundary.den < 10n * boundary.num;
}

/** Find the fewest whole explicitly removable groups that put the displayed score below a boundary. */
export function calculateWholeGroupDeferrals(
  input: LoadScoreInput,
  displayedBoundary: number,
  groups: readonly WholeGroupDeferral[],
): WholeGroupDeferralResult {
  if (!Number.isFinite(displayedBoundary) || displayedBoundary < 0) {
    throw new RangeError("displayedBoundary must be finite and non-negative");
  }

  const multiplier = nonNegativeFinite("multiplier", input.multiplier ?? 5);
  if (
    (input.residentTokens === undefined) !==
    (input.residentCount === undefined)
  ) {
    throw new RangeError(
      "residentTokens and residentCount must be given together",
    );
  }
  const unlistedTokens =
    input.residentTokens === undefined
      ? 0
      : nonNegativeFinite("residentTokens", input.residentTokens);
  const unlistedCount = safeResidentCount(input.residentCount ?? 0);
  if (unlistedCount === 0 && unlistedTokens > 0) {
    throw new RangeError(
      "residentTokens must be zero when residentCount is zero",
    );
  }

  const itemCount = input.items.length;
  const removable = new Uint8Array(itemCount);
  const removableTokenFractions: Array<Fraction | undefined> = new Array(
    itemCount,
  );

  let baselineCount = BigInt(unlistedCount);
  let baselineTokens = decimalFraction(unlistedTokens);
  let residentTokens = baselineTokens;
  let tokensScale = baselineTokens.den;

  for (let index = 0; index < itemCount; index += 1) {
    const item = input.items[index];
    const tokenFrac = decimalFraction(
      nonNegativeFinite("item tokens", item.tokens),
    );
    const hasExplicitState =
      item.inContext !== undefined || item.residentTokens !== undefined;
    if (hasExplicitState) {
      const present = itemIsPresent(item);
      if (present) {
        baselineCount += 1n;
        baselineTokens = add(baselineTokens, tokenFrac);
        if (tokenFrac.den > tokensScale) tokensScale = tokenFrac.den;
      }
      if (item.resident && (present || item.residentTokens !== undefined)) {
        const resFrac =
          item.residentTokens === undefined
            ? tokenFrac
            : decimalFraction(
                nonNegativeFinite("resident tokens", item.residentTokens),
              );
        residentTokens = add(residentTokens, resFrac);
      }
      continue;
    }

    if (
      (!item.loaded && !item.resident) ||
      (item.kind === "tool" && item.definitionInContext === false)
    ) {
      continue;
    }
    baselineCount += 1n;
    baselineTokens = add(baselineTokens, tokenFrac);
    if (tokenFrac.den > tokensScale) tokensScale = tokenFrac.den;
    if (item.resident) {
      residentTokens = add(residentTokens, tokenFrac);
    } else if (item.loaded) {
      removable[index] = 1;
      removableTokenFractions[index] = tokenFrac;
    }
  }

  if (baselineCount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("item count must be a safe integer");
  }

  let capacity: Fraction | null = null;
  if (input.freeContext !== undefined) {
    capacity = add(
      decimalFraction(nonNegativeFinite("freeContext", input.freeContext)),
      residentTokens,
    );
  } else if (input.totalContext !== undefined) {
    capacity = decimalFraction(
      nonNegativeFinite("totalContext", input.totalContext),
    );
  }
  if (capacity === null || capacity.num === 0n) {
    return {
      status: "unknown",
      count: null,
      groupIds: [],
      projectedScore: "unknown",
    };
  }

  const factor = decimalFraction(multiplier);
  const scale = factor.den * tokensScale * capacity.num;
  const twoScale = 2n * scale;
  const tokenFactor = 100n * factor.num * capacity.den;
  const scaledBaselineTokens =
    baselineTokens.num * (tokensScale / baselineTokens.den);
  const baselineWeight =
    baselineCount * scale + tokenFactor * scaledBaselineTokens;
  const boundary = decimalFraction(displayedBoundary);

  const tenthsForRemaining = (remainingWeight: bigint): bigint =>
    (10n * remainingWeight + scale) / twoScale;

  const baselineTenths = tenthsForRemaining(baselineWeight);
  if (isBelowBoundary(baselineTenths, boundary)) {
    return {
      status: "target-met",
      count: 0,
      groupIds: [],
      projectedScore: formatTenths(baselineTenths),
    };
  }

  const ids = new Set<string>();
  const assignedIndexes = new Set<number>();
  const eligible: EligibleGroup[] = [];

  for (const group of groups) {
    const id = group.id;
    if (!id || ids.has(id)) {
      throw new RangeError("group ids must be non-empty and unique");
    }
    ids.add(id);
    const indexes = group.itemIndexes;
    let groupTokens = 0n;
    let isEligible = indexes.length > 0;
    for (let i = 0; i < indexes.length; i += 1) {
      const index = indexes[i];
      if (!Number.isInteger(index) || index < 0 || index >= itemCount) {
        throw new RangeError(
          "group item indexes must be valid indexes into input.items",
        );
      }
      if (assignedIndexes.has(index)) {
        throw new RangeError("groups must contain disjoint item indexes");
      }
      assignedIndexes.add(index);
      if (isEligible) {
        if (removable[index] === 0) {
          isEligible = false;
        } else {
          const frac = removableTokenFractions[index]!;
          groupTokens += frac.num * (tokensScale / frac.den);
        }
      }
    }
    if (isEligible) {
      eligible.push({
        id,
        weight: BigInt(indexes.length) * scale + tokenFactor * groupTokens,
      });
    }
  }

  if (eligible.length === 0) {
    return {
      status: "impossible",
      count: null,
      groupIds: [],
      projectedScore: formatTenths(baselineTenths),
    };
  }

  eligible.sort((a, b) =>
    a.weight > b.weight
      ? -1
      : a.weight < b.weight
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );

  const prefixWeights: bigint[] = new Array(eligible.length);
  let running = 0n;
  for (let i = 0; i < eligible.length; i += 1) {
    running += eligible[i].weight;
    prefixWeights[i] = running;
  }

  const totalTenths = tenthsForRemaining(
    baselineWeight - prefixWeights[eligible.length - 1],
  );
  if (!isBelowBoundary(totalTenths, boundary)) {
    return {
      status: "impossible",
      count: null,
      groupIds: [],
      projectedScore: formatTenths(totalTenths),
    };
  }

  let low = 1;
  let high = eligible.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const midTenths = tenthsForRemaining(
      baselineWeight - prefixWeights[mid - 1],
    );
    if (isBelowBoundary(midTenths, boundary)) {
      high = mid;
    } else {
      low = mid + 1;
    }
  }

  return {
    status: "possible",
    count: low,
    groupIds: eligible.slice(0, low).map(({ id }) => id),
    projectedScore: formatTenths(
      tenthsForRemaining(baselineWeight - prefixWeights[low - 1]),
    ),
  };
}
